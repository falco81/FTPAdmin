"""What is in a backup, how it is packed and locked, and how it is opened again.

The file is a tar.gz locked in the format of `openssl enc`, so it can be opened without
FTPAdmin. Nothing unlocked is written except the copies of the databases in a folder of root.

  RESTORE.md      instructions, always the first
  database/       ftpadmin and pureftpd: structure and rows
  etc/            the whole /etc
  ftpadmin/       the application with its installer
  samba/          Samba users with their passwords, SID of the server, list of groups
  state/          settings, places, passwords and keys of the backups
  system/         users and groups, packages, services, disks, network
  cron/           schedules of cron
  files/          FTP accounts and shared folders, when switched on
  manifest.json   the sum of everything above, manifest.sig its proof of origin
"""
import base64, contextlib, fcntl, gzip, grp, hashlib, hmac, io, json, os, pwd, re, secrets, stat, subprocess, tarfile, time, zlib
from . import common
from .common import APP, ASIDE, NAME, Problem, SCRATCH, must, run

TOP = 'FTPAdmin-backup/'
ITER = 600000
LOCK = ('enc', '-aes-256-cbc', '-pbkdf2', '-iter', str(ITER), '-md', 'sha256')
MIN_ID, MAX_ID = 1000, 60000
NEVER = ('/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/opt', '/proc', '/root', '/run', '/sbin', '/sys', '/tmp', '/usr', '/var/lib', '/var/log', '/var/run')
XATTR = 'LIBARCHIVE.xattr.'  # values in base64, bsdtar understands it


# ---------- what belongs to it ----------

def shared_folders():
    """Folders with files of people: the FTP folder and every share, none inside another."""
    found = [common.base_folder()]
    conf = common.samba_settings()['conf']
    if common.have('testparm') and os.path.exists(conf):
        for line in run('testparm', '-s', '--suppress-prompt', conf).stdout.splitlines():
            key, _, value = line.strip().partition(' = ')
            if key == 'path' and '%' not in value:
                found.append(value)
    good = []
    for path in sorted({os.path.realpath(p) for p in found if p and os.path.isdir(p)}):
        if path != '/' and path != '/var' and not any((path + '/').startswith(n + '/') for n in NEVER) and not any((path + '/').startswith(g + '/') for g in good):
            good.append(path)
    return good


def people():
    """Users and groups of people and of the FTP server. System ones come with their packages."""
    hashes = {}
    with contextlib.suppress(OSError), open('/etc/shadow', encoding='utf-8', errors='replace') as f:
        hashes = {p[0]: p[1] for p in (l.split(':') for l in f) if len(p) > 1}
    users = [{'name': u.pw_name, 'uid': u.pw_uid, 'gid': u.pw_gid, 'note': u.pw_gecos, 'home': u.pw_dir, 'shell': u.pw_shell, 'hash': hashes.get(u.pw_name, '')}
             for u in pwd.getpwall() if MIN_ID <= u.pw_uid <= MAX_ID]
    groups = [{'name': g.gr_name, 'gid': g.gr_gid, 'members': g.gr_mem} for g in grp.getgrall() if MIN_ID <= g.gr_gid <= MAX_ID]
    return {'users': users, 'groups': groups}


INFO = {'packages.txt': ('rpm', '-qa', '--qf', '%{NAME} %{VERSION}-%{RELEASE} %{ARCH} %{VENDOR}\\n'), 'modules.txt': ('dnf', '-C', 'module', 'list', '--enabled'),
        'services.txt': ('systemctl', 'list-unit-files', '--state=enabled', '--no-pager'), 'disks.txt': ('lsblk', '-f'), 'space.txt': ('df', '-hT'), 'mounts.txt': ('findmnt',),
        'network.txt': ('ip', 'address'), 'routes.txt': ('ip', 'route'), 'firewall.txt': ('firewall-cmd', '--list-all-zones')}


def dump_databases(to):
    """Structure and rows of both databases as they are at one moment. Returns rows by table."""
    tool = next((t for t in ('mariadb-dump', 'mysqldump') if common.have(t)), None)
    if not tool:
        raise Problem('bak_tool', 'mariadb')
    counts = {}
    for db in ('ftpadmin', 'pureftpd'):
        base = [tool, '--defaults-file=' + common.DB_LOGIN, '--single-transaction', '--skip-triggers', '--skip-lock-tables', '--default-character-set=utf8mb4', '--no-tablespaces']
        skip = ['--ignore-table=ftpadmin.login_attempts'] if db == 'ftpadmin' else []
        for kind, more in (('structure', ['--no-data', '--skip-add-drop-table']), ('data', ['--no-create-info', '--complete-insert', '--skip-extended-insert', '--skip-add-locks', '--skip-disable-keys', '--hex-blob'])):
            path = f'{to}/{db}.{kind}.sql'
            with open(path, 'wb') as out:
                r = subprocess.run([*base, *more, *skip, db], stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.PIPE, env=common.ENV)
            if r.returncode != 0:
                raise Problem('bak_database', r.stderr.decode('utf-8', 'replace').strip()[-300:])
        for table in tables(f'{to}/{db}.structure.sql'):
            counts[f'{db}.{table}'] = 0
        for table, n in rows(f'{to}/{db}.data.sql').items():
            counts[f'{db}.{table}'] = n
    return counts


def tables(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        return re.findall(r'^CREATE TABLE (?:IF NOT EXISTS )?`([^`]+)`', f.read(), re.M)


def rows(path):
    """Rows by table. A dump that does not reach its end is refused."""
    out, last = {}, b''
    with open(path, 'rb') as f:
        for line in f:
            if line.startswith(b'INSERT INTO `'):
                table = line.split(b'`', 2)[1].decode('utf-8', 'replace')
                out[table] = out.get(table, 0) + 1
            if line.strip():
                last = line
    if not last.startswith(b'-- Dump completed'):
        raise Problem('bak_damaged', os.path.basename(path))
    return out


def password_database():
    """File with the passwords of Samba users, None for a server that keeps them elsewhere."""
    conf = common.samba_settings()['conf']
    option = lambda name: run('testparm', '-s', '--suppress-prompt', f'--parameter-name={name}', conf).stdout.strip()
    kind, _, path = option('passdb backend').partition(':')
    if kind not in ('tdbsam', 'smbpasswd'):
        return None
    return kind, path or option('private dir') + ('/passdb.tdb' if kind == 'tdbsam' else '/smbpasswd')


def copy_samba(to):
    """Users with their passwords in a consistent copy, and the identity of the server."""
    if not common.have('pdbedit') or not os.path.exists(common.samba_settings()['conf']):
        return None
    where = password_database()
    if where and os.path.exists(where[1]):
        with open(where[1], 'rb') as f:
            for i in range(100):  # Samba locks parts of the file while it writes, so this waits for a quiet moment
                try:
                    fcntl.lockf(f, fcntl.LOCK_SH | fcntl.LOCK_NB)
                    break
                except OSError:
                    time.sleep(.1)
            else:
                raise Problem('bak_samba', 'lock')
            common.private(to + '/passdb', f.read())
        common.private(to + '/kind', where[0])
        users = samba_users(to)
        if len(users) != len(samba_users()):
            raise Problem('bak_samba')
    else:
        users = samba_users()
        if users:
            raise Problem('bak_samba', 'passdb backend')
    if common.have('net'):
        m = re.search(r'S-1-5-21-[\d-]+', run('net', 'getlocalsid').stdout)
        if m:
            common.private(to + '/sid.txt', m[0] + '\n')
    return len(users)


def samba_users(folder=None):
    """Names in the running Samba, or in the copy in a folder."""
    where = []
    if folder:
        if not os.path.exists(folder + '/kind'):
            return []
        with open(folder + '/kind') as f:
            kind = f.read().strip()
        where = ['-b', f"{'smbpasswd' if kind == 'smbpasswd' else 'tdbsam'}:{folder}/passdb"]
    out = must('pdbedit', '-L', *where)
    return [l.split(':')[0] for l in out.splitlines() if re.match(r'[^:]+:\d+:', l)]


# ---------- packing ----------

class Zip:
    """gzip that does not try to compress photos, videos and archives again, which is many times quicker.
    Each change of the level starts a new member, every gunzip reads them as one file."""

    def __init__(self, out):
        self.out, self.level, self.member = out, None, None

    def write(self, data):
        sample = bytes(data[:32768])
        level = 0 if len(sample) == 32768 and len(zlib.compress(sample, 1)) > 32000 else 1
        if level != self.level:
            self.close()
            self.level, self.member = level, zlib.compressobj(level, zlib.DEFLATED, 31)
        self.out.write(self.member.compress(data))
        return len(data)

    def close(self):
        if self.member:
            self.out.write(self.member.flush())
            self.level = self.member = None


class Packer:
    """Writes a locked backup in one pass and adds up the names, rights and contents of all entries."""

    def __init__(self, path, password, progress=None):
        self.path, self.sum, self.entries, self.files, self.bytes, self.skipped, self.progress = path, hashlib.sha256(), 0, 0, 0, [], progress
        r, w = os.pipe()
        self.lock = subprocess.Popen(['openssl', *LOCK, '-salt', '-pass', f'fd:{r}', '-out', path], stdin=subprocess.PIPE, stderr=subprocess.PIPE, env=common.ENV, pass_fds=(r,))
        os.close(r)
        with os.fdopen(w, 'wb') as f:
            f.write(password.encode() + b'\n')
        self.zip = Zip(self.lock.stdin)
        self.tar = tarfile.open(mode='w|', fileobj=self.zip, format=tarfile.PAX_FORMAT, bufsize=1 << 20, errors='surrogateescape')

    def entry(self, info, content=None):
        """content gives exactly info.size bytes. A file that got shorter meanwhile is filled up."""
        info.name = TOP + info.name
        digest, left = hashlib.sha256(), info.size
        if content is not None:
            packer = self

            class Exact:
                def read(_, n):
                    nonlocal left
                    block = content.read(min(n, left)) if left else b''
                    if left and not block:
                        block = bytes(min(n, left))
                        packer.skip(info.name, 'it changed while it was read')
                    left -= len(block)
                    digest.update(block)
                    if packer.progress:
                        packer.progress(len(block))
                    return block
            self.tar.addfile(info, Exact())
        else:
            self.tar.addfile(info)
        self.sum.update(line(info, digest.hexdigest()))
        self.entries += 1

    def text(self, name, text, count=True):
        data = text if isinstance(text, bytes) else text.encode('utf-8', 'surrogateescape')
        i = tarfile.TarInfo(name)
        i.size, i.mode, i.mtime = len(data), 0o600, int(time.time())
        if count:
            return self.entry(i, io.BytesIO(data))
        i.name = TOP + name
        self.tar.addfile(i, io.BytesIO(data))

    def file(self, name, path):
        with open(path, 'rb') as f:
            self.entry(describe(name, os.fstat(f.fileno()), f.fileno()), f)

    def skip(self, name, why):
        if len(self.skipped) < 200:
            self.skipped.append(f'{name}: {why}'.encode('utf-8', 'replace').decode())

    def tree(self, prefix, root, count=False):
        """A folder with everything in it. No link is followed, not even one that somebody puts there meanwhile."""
        for where, dirs, files, fd in walk(root, lambda e: self.skip(e.filename or root, e.strerror)):
            here = prefix + where[len(root):]
            self.entry(describe(here, os.fstat(fd), fd))
            for name in dirs + files:
                try:
                    st = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if stat.S_ISLNK(st.st_mode):
                        i = describe(f'{here}/{name}', st)
                        i.type, i.linkname = tarfile.SYMTYPE, os.readlink(name, dir_fd=fd)
                        self.entry(i)
                    elif stat.S_ISREG(st.st_mode) and name not in dirs:
                        with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), 'rb') as f:
                            st = os.fstat(f.fileno())
                            if stat.S_ISREG(st.st_mode):
                                self.entry(describe(f'{here}/{name}', st, f.fileno()), f)
                                if count:
                                    self.files += 1
                                    self.bytes += st.st_size
                except FileNotFoundError:
                    continue  # removed meanwhile
                except OSError as e:
                    if self.lock.poll() is not None or e.errno == 32:
                        raise  # the target is gone, not this file
                    self.skip(f'{where}/{name}', e.strerror)

    def finish(self, manifest, key):
        manifest.update(entries=self.entries, digest=self.sum.hexdigest(), skipped=self.skipped)
        text = json.dumps(manifest, ensure_ascii=False, indent=1).encode()
        self.text('manifest.json', text, False)
        self.text('manifest.sig', hmac.new(bytes.fromhex(key), text, 'sha256').hexdigest() + '\n', False)
        self.tar.close()
        self.zip.close()
        self.close()

    def close(self):
        with contextlib.suppress(BrokenPipeError):
            self.lock.stdin.close()
        error = self.lock.stderr.read().decode('utf-8', 'replace')
        if self.lock.wait() != 0:
            raise Problem('bak_space' if 'No space left' in error or common.free(os.path.dirname(self.path)) < 1 << 20 else 'bak_failed', error.strip()[-200:])


def walk(root, onerror=lambda e: None):
    """Folders with their descriptors, without backups and without the work folders of FTPAdmin."""
    for where, dirs, files, fd in os.fwalk(root, onerror=onerror, follow_symlinks=False):
        dirs[:] = sorted(d for d in dirs if d not in (SCRATCH, ASIDE))
        yield where, dirs, sorted(f for f in files if not ours(f)), fd


def ours(name):
    """A backup, a part of it or a file beside it. Backups of backups would only grow."""
    n = name[1:-5] if name.startswith('.') and name.endswith('.part') else name
    n = n[:-7] if n.endswith('.sha256') else n[:-11] + '.tar.gz.enc' if n.endswith('-RESTORE.md') else n
    return bool(NAME.fullmatch(n))


def describe(name, st, fd=None):
    i = tarfile.TarInfo(name)
    i.uid, i.gid, i.mode, i.mtime = st.st_uid, st.st_gid, stat.S_IMODE(st.st_mode), int(st.st_mtime)
    if stat.S_ISDIR(st.st_mode):
        i.type = tarfile.DIRTYPE
    elif stat.S_ISREG(st.st_mode):
        i.size = st.st_size
    if fd is not None:
        with contextlib.suppress(OSError):
            for key in os.listxattr(fd):
                if key != 'security.selinux':  # given again by restorecon
                    i.pax_headers[XATTR + key] = base64.b64encode(os.getxattr(fd, key)).decode()
    return i


def line(info, digest):
    """One entry in the sum: everything a restore uses."""
    more = {k: v for k, v in info.pax_headers.items() if k.startswith(XATTR)}
    kind = info.type.decode() if isinstance(info.type, bytes) else info.type
    return (json.dumps([info.name.rstrip('/'), kind, info.size, info.mode, info.uid, info.gid, int(info.mtime), info.linkname, more, digest], sort_keys=True) + '\n').encode()


def measure(roots):
    files = size = 0
    for root in roots:
        for _, _, names, fd in walk(root):
            for n in names:
                with contextlib.suppress(OSError):
                    st = os.stat(n, dir_fd=fd, follow_symlinks=False)
                    if stat.S_ISREG(st.st_mode):
                        files, size = files + 1, size + st.st_size
    return files, size


def build(password, with_files, step=lambda n, name, what='': None, base=None):
    """Makes a backup. Returns its description and path; the caller removes the file."""
    if not password:
        raise Problem('bak_no_password')
    conf = common.samba_settings()['conf']
    roots = shared_folders()
    with open(APP + '/VERSION') as f:
        version = f.read().strip()
    m = {'app': 'FTPAdmin', 'version': version, 'made': int(time.time()), 'host': common.host_name(), 'iter': ITER, 'base': common.base_folder(), 'roots': roots, 'samba': None}
    m['file'] = f"FTPAdmin-backup-{m['host']}-{time.strftime('%Y%m%d-%H%M%S', time.localtime(m['made']))}.tar.gz.enc"
    with common.workdir() as work:
        for d in ('database', 'samba', 'system'):
            os.mkdir(f'{work}/{d}', 0o700)
        step(1, 'database')
        m['counts'] = dump_databases(work + '/database')
        step(2, 'system')
        m['samba'] = copy_samba(work + '/samba')
        who = people()
        m['people'] = len(who['users'])
        common.write_json(work + '/system/people.json', who)
        for name, cmd in INFO.items():
            if common.have(cmd[0]):
                with contextlib.suppress(OSError, subprocess.TimeoutExpired):
                    common.private(f'{work}/system/{name}', run(*cmd, timeout=60).stdout)
        step(3, 'pack')
        small = ['/etc', APP, work] + [p for p in ('/var/lib/ftpadmin-samba', '/var/spool/cron') if os.path.isdir(p)]
        _, need = measure(small + (roots if with_files else []))
        m['files'], m['bytes'] = measure(roots) if with_files else (None, 0)
        if base is None:
            base = common.area(need)
            if base == common.STORE:
                base = common.WORK
        elif common.free(base) - common.SPARE < need:
            raise Problem('bak_space', common.size_text(need))
        path, done, shown = f"{base}/{m['file']}", [0], [time.time()]

        def progress(n):
            done[0] += n
            if time.time() - shown[0] > 2:
                shown[0] = time.time()
                step(3, 'pack', f'{min(99, done[0] * 100 // max(1, need))} %')
        p = Packer(path, password, progress)
        try:
            p.text('RESTORE.md', guide(m))
            p.tree('database', work + '/database')
            p.tree('samba', work + '/samba')
            p.tree('system', work + '/system')
            with common.locked(common.STATE_LOCK):
                s = common.state()
            p.text('state/backup.json', json.dumps(s, ensure_ascii=False))
            p.tree('etc', '/etc')
            if not (os.path.realpath(conf) + '/').startswith('/etc/') and os.path.exists(conf):
                p.file('samba/smb.conf', conf)
            p.tree('ftpadmin', APP)
            if os.path.isdir('/var/lib/ftpadmin-samba'):
                p.tree('state/samba', '/var/lib/ftpadmin-samba')
            if os.path.isdir('/var/spool/cron'):
                p.tree('cron', '/var/spool/cron')
            if with_files:
                for root in roots:
                    p.tree('files' + root, root, count=True)
                m['files'], m['bytes'] = p.files, p.bytes
            p.finish(m, common.signing_keys()[0])
        except BaseException as e:
            with contextlib.suppress(Exception):
                p.lock.kill()
                p.lock.wait()
            with contextlib.suppress(OSError):
                os.unlink(path)
            if isinstance(e, BrokenPipeError):
                raise Problem('bak_space', common.size_text(need))
            raise
    return m, path


# ---------- opening ----------

@contextlib.contextmanager
def unlocked(path, passwords):
    """The archive inside a backup, opened with the first password that fits."""
    try:
        with open(path, 'rb') as f:
            start = f.read(1 << 12)
    except FileNotFoundError:
        raise Problem('bak_file_gone')
    if not start.startswith(b'Salted__') or len(start) < 64:
        raise Problem('bak_not_backup')
    for password in dict.fromkeys(p for p in passwords if p):
        r, w = os.pipe()
        with os.fdopen(w, 'wb') as f:
            f.write(password.encode() + b'\n')
        head = subprocess.run(['openssl', *LOCK, '-d', '-nopad', '-pass', f'fd:{r}'], input=start[:16 + (len(start) - 16) // 16 * 16], capture_output=True, env=common.ENV, pass_fds=(r,))
        os.close(r)
        if head.stdout[:3] == b'\x1f\x8b\x08':
            break
    else:
        raise Problem('bak_wrong_password')
    r, w = os.pipe()
    with os.fdopen(w, 'wb') as f:
        f.write(password.encode() + b'\n')
    p = subprocess.Popen(['openssl', *LOCK, '-d', '-pass', f'fd:{r}', '-in', path], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=common.ENV, pass_fds=(r,))
    os.close(r)
    try:
        yield p
    finally:
        p.stdout.close()
        p.kill()
        p.wait()


def read(path, passwords, to=None, files=None):
    """Reads a backup to its end and checks everything. Small parts are unpacked into the new folder
    `to`, entries under files/ go to the function `files`. Returns the manifest with `signed`."""
    total, entries, manifest, signature = hashlib.sha256(), 0, None, b''
    out = Writer(to) if to else None
    if to:
        os.mkdir(to, 0o700)
        left = common.free(to) - common.SPARE
    try:
        with unlocked(path, passwords) as p, gzip.GzipFile(fileobj=p.stdout) as z, tarfile.open(mode='r|', fileobj=z, bufsize=1 << 20, errors='surrogateescape') as tar:
            for i in tar:
                name = i.name[len(TOP):]
                if not i.name.startswith(TOP) or name != os.path.normpath(name) or name.startswith(('/', '..')) or not (i.isreg() or i.isdir() or i.issym()):
                    raise Problem('bak_damaged', name[:100])
                if name in ('manifest.json', 'manifest.sig'):
                    if i.size > 1 << 24:
                        raise Problem('bak_damaged', name)
                    data = tar.extractfile(i).read()
                    if name == 'manifest.json' and manifest is None:
                        manifest = data
                    elif manifest is not None:
                        signature = data
                    continue
                if manifest is not None:
                    raise Problem('bak_damaged', name[:100])
                content = Summed(tar.extractfile(i)) if i.isreg() else None
                if name == 'files' or name.startswith('files/'):
                    if files:
                        files(name[5:], i, content)
                elif out:
                    left -= i.size
                    if left < 0:
                        raise Problem('bak_space')
                    out.put('/' + name, i, content)
                if content:
                    content.drain()
                total.update(line(i, content.sum.hexdigest() if content else hashlib.sha256().hexdigest()))
                entries += 1
            while z.read(1 << 20):  # to the checksum of the whole file
                pass
            if p.wait() != 0:
                raise Problem('bak_damaged', 'openssl')
    except (tarfile.TarError, EOFError, gzip.BadGzipFile, OSError) as e:
        if isinstance(e, OSError) and not isinstance(e, gzip.BadGzipFile) and e.errno:
            raise
        raise Problem('bak_damaged', e)
    finally:
        if out:
            out.close()
    try:
        m = json.loads(manifest or b'')
        good = m['app'] == 'FTPAdmin' and m['digest'] == total.hexdigest() and m['entries'] == entries
    except (ValueError, KeyError, TypeError):
        raise Problem('bak_not_backup' if manifest is None and not entries else 'bak_damaged', 'manifest.json')
    if not good:
        raise Problem('bak_damaged', 'manifest.json')
    m['signed'] = any(hmac.compare_digest(hmac.new(bytes.fromhex(k), manifest, 'sha256').hexdigest().encode(), signature.strip()) for k in common.signing_keys())
    return m


class Summed:
    def __init__(self, source):
        self.source, self.sum = source, hashlib.sha256()

    def read(self, n=-1):
        block = self.source.read(n)
        self.sum.update(block)
        return block

    def drain(self):
        while self.read(1 << 20):
            pass


class Writer:
    """Writes entries below a folder and follows no link on the way: users of the server can make
    links in shared folders, and root must not write where they point."""

    def __init__(self, base, aside=None):
        self.base, self.aside, self.last, self.fd, self.times = base, aside, None, None, []

    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.last = self.fd = None

    def finish(self):
        """Times of folders can be set only when everything is in them."""
        for path, mtime in self.times:
            with contextlib.suppress(OSError):
                os.utime(self.folder(path), (mtime, mtime))
        self.times = []
        self.close()

    def folder(self, path):
        """Descriptor of a folder, made with its parents when it is missing."""
        if path == self.last:
            return self.fd
        fd = os.open(self.base or '/', os.O_RDONLY | os.O_DIRECTORY)
        for part in [p for p in path.split('/') if p]:
            try:
                new = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except (NotADirectoryError, FileNotFoundError, OSError) as e:
                if e.errno not in (2, 20, 40):
                    os.close(fd)
                    raise
                if e.errno != 2:
                    self.move(fd, part, path)
                os.mkdir(part, 0o755 if not self.base else 0o700, dir_fd=fd)
                new = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = new
        self.close()
        self.last, self.fd = path, fd
        return fd

    def move(self, fd, name, path):
        """Puts what is in the way beside, into a hidden folder that only root can open."""
        if not self.aside:
            raise Problem('bak_damaged', path[:100])
        root, stamp = self.aside(path)
        keep = None
        try:
            keep = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            for part in [ASIDE, stamp] + [p for p in os.path.dirname(path)[len(root):].split('/') if p]:
                with contextlib.suppress(FileExistsError):
                    os.mkdir(part, 0o700, dir_fd=keep)
                new = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=keep)
                os.close(keep)
                keep = new
            os.rename(name, name, src_dir_fd=fd, dst_dir_fd=keep)
        except OSError:  # another disk
            os.rename(name, f'{name[:180]}.before-restore-{stamp}', src_dir_fd=fd, dst_dir_fd=fd)
        finally:
            if keep is not None:
                os.close(keep)

    def put(self, path, info, content):
        if info.isdir():
            fd = self.folder(path)
            self.rights(fd, info)
            self.times.append((path, info.mtime))
            return
        fd, name = self.folder(os.path.dirname(path)), os.path.basename(path)
        try:
            old = os.stat(name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            old = None
        if info.issym():
            if old and stat.S_ISLNK(old.st_mode) and os.readlink(name, dir_fd=fd) == info.linkname:
                return
            if old:
                self.move(fd, name, path)
            os.symlink(info.linkname, name, dir_fd=fd)
            os.chown(name, info.uid, info.gid, dir_fd=fd, follow_symlinks=False)
            os.utime(name, (info.mtime, info.mtime), dir_fd=fd, follow_symlinks=False)
            return
        tmp = f'.ftpadmin-{secrets.token_hex(8)}'
        out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
        try:
            with os.fdopen(out, 'wb') as f:
                while True:
                    block = content.read(1 << 20)
                    if not block:
                        break
                    f.write(block)
                f.flush()
                self.rights(f.fileno(), info)
                os.utime(f.fileno(), (info.mtime, info.mtime))
            if old and not (stat.S_ISREG(old.st_mode) and old.st_size == info.size and int(old.st_mtime) == int(info.mtime)):
                self.move(fd, name, path)
            os.replace(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp, dir_fd=fd)
            raise

    @staticmethod
    def rights(fd, info):
        os.fchown(fd, info.uid, info.gid)
        os.fchmod(fd, info.mode)
        for key, value in info.pax_headers.items():
            if key.startswith(XATTR):
                with contextlib.suppress(OSError):  # a disk without them
                    os.setxattr(fd, key[len(XATTR):], base64.b64decode(value))


# ---------- instructions ----------

GUIDE = """# Restoring the backup of @HOST@

File `@FILE@`, made @MADE@ by FTPAdmin @VERSION@.

You need the password of the backups. Nobody can open the file without it.

**In it:** the databases of FTPAdmin and Pure-FTPd (administrators, history, FTP accounts with passwords, quotas and limits), the whole `/etc` (Pure-FTPd, Samba, Apache, PHP, MariaDB, certificates with their keys, network, firewall), Samba users with their passwords, users and groups of the system, the application with its installer, settings and keys of the backups, schedules of cron, lists of packages, services and disks@FILESIN@.

**Not in it:** @FILESOUT@the system itself and its packages, other databases of MariaDB, and home folders that are not shared.

## 1. The server still works

Open the page *Backups* in FTPAdmin and use *Restore from a file*, or *Backups there* at the place where the backups are.

## 2. A new server

Install Enterprise Linux 9 (AlmaLinux, Rocky Linux, RHEL) with the host name `@HOST@`. All commands run as root.

Open the backup in an empty folder. `openssl` asks for the password. Files of people stay packed for now:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter @ITER@ -md sha256 -in @FILE@ | tar xz --exclude='FTPAdmin-backup/files'
```

Prepare disks and mount points. `FTPAdmin-backup/system/disks.txt`, `mounts.txt` and `FTPAdmin-backup/etc/fstab` show how they were. The folders with files were @ROOTS@.

Put the sources of packages back and install the programs. The exact versions are in `system/packages.txt` and `system/modules.txt`:

```bash
cp -an FTPAdmin-backup/etc/yum.repos.d/. /etc/yum.repos.d/
cp -an FTPAdmin-backup/etc/pki/rpm-gpg/. /etc/pki/rpm-gpg/
cp -a FTPAdmin-backup/etc/dnf/modules.d/. /etc/dnf/modules.d/
dnf -y install pure-ftpd httpd mod_ssl php-fpm php-cli php-mysqlnd php-mbstring php-process mariadb-server samba samba-common-tools samba-client acl openssh-clients
```

Put the configuration of the services back:

```bash
for d in httpd php-fpm.d php.d pure-ftpd my.cnf.d pki/tls letsencrypt; do [ -d FTPAdmin-backup/etc/$d ] && mkdir -p /etc/$d && cp -a FTPAdmin-backup/etc/$d/. /etc/$d/; done
for f in php.ini php-fpm.conf my.cnf ssl/private/pure-ftpd.pem; do [ -f FTPAdmin-backup/etc/$f ] && mkdir -p "$(dirname /etc/$f)" && cp -a FTPAdmin-backup/etc/$f /etc/$f; done
mkdir -p @BASE@
```

If a module of Apache is missing, `apachectl -t` names it. Start MariaDB and set the password of its root account:

```bash
systemctl enable --now mariadb
mariadb -e "ALTER USER root@localhost IDENTIFIED BY 'A-NEW-PASSWORD'"
```

Install FTPAdmin from the backup. Any administrator will do for now, the ones from the backup come back in the next step:

```bash
FTP_BASE=@BASE@ bash FTPAdmin-backup/ftpadmin/install.sh
```

Restore the backup. The first command only shows what is in it:

```bash
ftpadmin restore @FILE@
```

```bash
ftpadmin restore @FILE@ --yes
```

Turn the services on and open the firewall:

```bash
systemctl enable --now httpd php-fpm pure-ftpd smb nmb
firewall-cmd --permanent --add-service=https --add-service=http --add-service=ftp --add-service=samba && firewall-cmd --reload
```

The previous rules of the firewall are in `FTPAdmin-backup/system/firewall.txt`. Sign in with an administrator from the backup. Anything else, such as the network or other services, can be taken from `FTPAdmin-backup/etc`.

## Only one part

`--only app` restores FTPAdmin with FTP accounts, `--only samba` Samba, `--only files` files of people.

## What a restore does

The current settings, accounts and databases are saved first, locked with the same password, into `/var/lib/ftpadmin-backup/before-restore`. Files of people that differ from the backup are moved into the hidden folder `.ftpadmin-before-restore` at the top of the same shared folder, other files stay where they are. The installed version of FTPAdmin and the sign-in to its database stay.
"""


def guide(m):
    """RESTORE.md, which goes with every backup. It holds no secrets."""
    has = m['files'] is not None
    values = {'FILE': m['file'], 'HOST': m['host'], 'VERSION': m['version'], 'ITER': m['iter'], 'MADE': time.strftime('%Y-%m-%d %H:%M %Z', time.localtime(m['made'])),
              'BASE': m['base'] or '/data/ftp', 'ROOTS': ', '.join(f'`{r}`' for r in m['roots']) or 'none',
              'FILESIN': ', and all files in ' + ', '.join(m['roots']) if has else '', 'FILESOUT': '' if has else '**files of FTP accounts and shared folders** (switched off in the settings of the backups), '}
    return re.sub('@([A-Z]+)@', lambda x: str(values[x[1]]), GUIDE)
