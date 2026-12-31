"""Shared parts of the backups: errors, commands, stored state, free space."""
import contextlib, fcntl, json, os, re, secrets, shutil, socket, stat, subprocess, syslog, tempfile, time

APP = '/opt/ftpadmin'
STORE = '/var/lib/ftpadmin-backup'  # readable by root only: settings, passwords, keys and the log
STATE, LOG, JOB = STORE + '/state.json', STORE + '/log.json', STORE + '/job.json'
WORK, FILES, BEFORE = STORE + '/work', STORE + '/files', STORE + '/before-restore'
JOB_LOCK, STATE_LOCK = '/run/ftpadmin-backup.lock', '/run/ftpadmin-backup-state.lock'
DEFAULT_FOLDER = '/var/backups/FTPAdmin'
DB_LOGIN = '/etc/ftpadmin/update.cnf'
SPARE = 512 << 20  # free space that always stays
SCRATCH = '.ftpadmin-backup'  # work folder on another disk, never backed up
ASIDE = '.ftpadmin-before-restore'  # files replaced by a restore, never backed up
ENV = {'PATH': '/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C.UTF-8', 'HOME': '/root'}


class Problem(Exception):
    """key is translated by the interface, detail is shown behind it."""
    def __init__(self, key, detail='', status=422, field=None):
        super().__init__(f'{key} {detail}'.strip())
        self.key, self.detail, self.status, self.field = key, str(detail).strip()[:600], status, field


def note(text, level=syslog.LOG_INFO):
    syslog.syslog(level, str(text).replace('\n', ' ')[:900])


def split(error):
    """Key and detail of any exception. Unexpected ones go to the system log too."""
    if isinstance(error, Problem):
        return error.key, error.detail
    note(f'{type(error).__name__}: {error}', syslog.LOG_ERR)
    if isinstance(error, OSError) and error.errno == 28:
        return 'bak_space', ''
    return 'bak_failed', f'{type(error).__name__}: {error}'[:300]


def run(*cmd, data=None, timeout=120, env=None, cwd='/', pass_fds=()):
    return subprocess.run(cmd, input=data if data is not None else '', capture_output=True, text=True, errors='replace',
                          env={**ENV, **(env or {})}, timeout=timeout, cwd=cwd, pass_fds=pass_fds)


def must(*cmd, **more):
    r = run(*cmd, **more)
    if r.returncode != 0:
        raise RuntimeError(f'{cmd[0]}: {(r.stderr or r.stdout).strip()[-300:]}')
    return r.stdout


def have(program):
    return shutil.which(program, path=ENV['PATH'])


def private(path, data):
    """A file for root only."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data if isinstance(data, bytes) else data.encode('utf-8', 'surrogateescape'))
    return path


def write_json(path, value):
    new = f'{path}.{os.getpid()}.new'
    private(new, json.dumps(value, ensure_ascii=False, indent=1))
    os.replace(new, path)


def read_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return default


@contextlib.contextmanager
def locked(path, wait=True):
    with open(path, 'w') as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            raise Problem('bak_busy', status=409)
        yield


# ---------- settings, places and the log ----------

def fill(s):
    d = {'plan': {'every': 'off', 'day': 0, 'time': '04:15', 'since': 0}, 'keep': 14, 'keepDays': 0, 'verify': 'week', 'files': True,
         'passwords': [], 'keys': [], 'targets': [], 'tries': {}}
    return {**d, **s, 'plan': {**d['plan'], **s.get('plan', {})}}


def state():
    return fill(read_json(STATE, {}))


@contextlib.contextmanager
def edit_state():
    with locked(STATE_LOCK):
        s = state()
        yield s
        write_json(STATE, s)


def log():
    return {'seq': 0, 'runs': [], 'trials': [], 'last': {}, **read_json(LOG, {})}


@contextlib.contextmanager
def edit_log():
    with locked(STATE_LOCK):
        entries = log()
        yield entries
        write_json(LOG, entries)


def add_log(kind, entry):
    with edit_log() as entries:
        entries['seq'] += 1
        entry['id'] = entries['seq']
        entries[kind] = [entry] + entries[kind][:99]


def signing_keys():
    """Keys that prove that a backup was made by this server. The first one signs."""
    s = state()
    if not s['keys']:
        with edit_state() as s:
            s['keys'] = s['keys'] or [secrets.token_hex(32)]
    return s['keys']


def host_name():
    return re.sub(r'[^A-Za-z0-9.-]+', '-', socket.gethostname()).strip('-.')[:80] or 'server'


NAME = re.compile(r'FTPAdmin-backup-([A-Za-z0-9.-]{1,80})-(\d{8}-\d{6})\.tar\.gz\.enc')


def backup_time(name):
    """Host and time of a backup, or (None, 0) for any other file."""
    m = NAME.fullmatch(name)
    if m:
        try:
            return m[1], int(time.mktime(time.strptime(m[2], '%Y%m%d-%H%M%S')))
        except (ValueError, OverflowError):
            pass
    return None, 0


def guide_name(file):
    return file[:-len('.tar.gz.enc')] + '-RESTORE.md'


def companions(file):
    """Open files beside a backup."""
    return [file + '.sha256', guide_name(file)]


# ---------- space ----------

def free(path):
    s = os.statvfs(path)
    return s.f_bavail * s.f_frsize


def samba_settings():
    return read_json('/etc/ftpadmin/samba.json', {'conf': '/etc/samba/smb.conf', 'roots': []})


def base_folder():
    try:
        with open('/etc/ftpadmin/config.php', encoding='utf-8') as f:
            m = re.search(r"'base_dir'\s*=>\s*'([^']+)'", f.read())
            return m[1] if m else None
    except FileNotFoundError:
        return None


def size_text(n):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024:
            return f'{n:.0f} {unit}'
        n /= 1024
    return f'{n:.1f} TB'


def area(need):
    """A folder for a big file. When the system disk is too small, a disk with shared folders is
    used, but only where nobody except root can replace what is there."""
    best = free(STORE) - SPARE
    if best >= need:
        return STORE
    base = base_folder()
    for root in samba_settings()['roots'] + ([base, os.path.dirname(base)] if base else []):
        try:
            st = os.lstat(root)
            if root == '/' or not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022:
                continue
            room = free(root) - SPARE
            if room >= need:
                place = root + '/' + SCRATCH
                try:
                    os.mkdir(place, 0o700)
                except FileExistsError:
                    pass
                st = os.lstat(place)
                if stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o077:
                    return place
            best = max(best, room)
        except OSError:
            continue
    raise Problem('bak_space', f'{size_text(need)} / {size_text(max(0, best))}')


@contextlib.contextmanager
def workdir(base=None):
    parent = WORK if base in (None, STORE) else base
    os.makedirs(parent, mode=0o700, exist_ok=True)
    path = tempfile.mkdtemp(prefix='w-', dir=parent)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)
        if parent != WORK:
            with contextlib.suppress(OSError):
                os.rmdir(parent)


# ---------- history ----------

def sql(text, *more):
    return must('mariadb', '--defaults-file=' + DB_LOGIN, '-N', '-B', '--default-character-set=utf8mb4', *more, data=text, timeout=3600)


def audit(by, action, target=''):
    values = ', '.join("CONVERT(UNHEX('%s') USING utf8mb4)" % v.encode('utf-8', 'replace').hex() for v in (by[:32], '', action, target[:64], '[]'))
    try:
        sql(f'INSERT INTO ftpadmin.audit (admin, ip, action, target, detail) VALUES ({values});')
    except RuntimeError as e:
        note(f'history: {e}', syslog.LOG_ERR)
