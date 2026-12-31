"""Puts a backup back. What is here now is saved first and returned when something fails."""
import contextlib, glob, grp, hashlib, json, os, pwd, re, shutil, subprocess, syslog, time
from . import common, content
from .common import APP, BEFORE, Problem, must, note, run

KEEP_BEFORE = 3
STEPS = 6
PARTS = ('app', 'samba', 'files')


def number(version):
    return tuple(int(x) for x in re.findall(r'\d+', version)[:3])


def value(folder, key, pattern):
    """A setting of the saved config.php. It is read as text, never run."""
    with open(folder + '/etc/ftpadmin/config.php', encoding='utf-8') as f:
        m = re.search(rf"'{key}'\s*=>\s*'?({pattern})'?\s*,", f.read())
    if not m:
        raise Problem('bak_damaged', 'config.php ' + key)
    return m[1]


def restore(path, passwords, by, parts, step, trusted=False, ask_root=None):
    """trusted: the command line as root. The web interface may restore only backups made by this
    server, otherwise a prepared file could take over the system."""
    notes = []
    with common.workdir() as work:
        step(1, 'open')
        m = content.read(path, passwords, work + '/in')
        with open(APP + '/VERSION') as f:
            if number(m['version']) > number(f.read()):
                raise Problem('bak_newer', m['version'])
        if not m['signed'] and not trusted:
            raise Problem('bak_foreign')
        if 'app' in parts and not m['counts'].get('ftpadmin.admins'):
            raise Problem('bak_no_admin')
        if 'samba' in parts and m['samba'] is None:
            if parts == ['samba']:
                raise Problem('bak_no_samba')
            parts = [p for p in parts if p != 'samba']
        if 'files' in parts and m['files'] is None:
            if parts == ['files']:
                raise Problem('bak_no_files')
            parts = [p for p in parts if p != 'files']
        if 'samba' in parts and not common.have('pdbedit'):
            raise Problem('bak_tool', 'samba samba-common-tools samba-client')
        if 'files' in parts:
            room = {}
            for root in m['roots']:
                at = root
                while not os.path.isdir(at):
                    at = os.path.dirname(at)
                room[os.stat(at).st_dev] = common.free(at)
            if sum(room.values()) < m['bytes'] // 2 and sum(room.values()) < common.SPARE:
                raise Problem('bak_space', common.size_text(m['bytes']))

        step(2, 'before')
        os.makedirs(BEFORE, mode=0o700, exist_ok=True)
        s = common.state()
        lock = (s['passwords'] or [p for p in passwords if p])[0]
        _, before = content.build(lock, False, base=BEFORE)
        note(f'the state before the restore is in {before}')
        for old in sorted(glob.glob(BEFORE + '/*.tar.gz.enc'), key=os.path.getmtime, reverse=True)[KEEP_BEFORE:]:
            os.unlink(old)

        done = []
        try:
            people(work + '/in', notes)
            for part, n, name, act in (('app', 3, 'app_back', app), ('samba', 4, 'samba_back', samba)):
                if part in parts:
                    step(n, name)
                    done.append((part, act))
                    act(work + '/in', work, notes, ask_root)
        except Exception as e:
            key, detail = common.split(e)
            why = f'{key} {detail}'.strip()
            note(f'restore failed, returning to the previous state: {why}', syslog.LOG_ERR)
            try:
                content.read(before, [lock], work + '/back')
                for part, act in done:
                    act(work + '/back', work, [], None)
            except Exception as e2:
                raise Problem('bak_restore_broken', f'{why}. {" ".join(common.split(e2))}')
            raise Problem('bak_restore_back', why)
        if 'files' in parts:
            step(5, 'files_back')
            files(path, passwords, m, notes)
        step(6, 'done')
        if common.have('restorecon'):
            run('restorecon', '-RF', '/etc/pure-ftpd', '/etc/samba', '/etc/httpd/conf.d', '/etc/ftpadmin', *(m['roots'] if 'files' in parts else []), timeout=3600)
        common.audit(by, 'backup_restore', m['file'])
        if 'app' in parts:  # everybody signs in again, the administrators may be different ones
            for f in glob.glob('/var/lib/ftpadmin/sessions/sess_*'):
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(f)
    return m, notes


# ---------- users and groups ----------

def people(folder, notes):
    """Adds users and groups that are missing. Existing ones stay as they are."""
    with open(folder + '/system/people.json', encoding='utf-8') as f:
        who = json.load(f)

    def known(table, key):
        try:
            return table(key)
        except KeyError:
            return None
    form = re.compile(r'[a-z_][a-z0-9_.-]{0,31}\$?', re.I)
    for g in who['groups']:
        have = known(grp.getgrnam, g['name'])
        if have:
            if have.gr_gid != g['gid']:
                notes.append(f"group {g['name']} has the number {have.gr_gid} here and {g['gid']} in the backup")
        elif not form.fullmatch(g['name']) or run('groupadd', '-g', str(int(g['gid'])), g['name']).returncode != 0:
            notes.append(f"group {g['name']} ({g['gid']}) could not be added")
    for u in who['users']:
        have = known(pwd.getpwnam, u['name'])
        if have:
            if have.pw_uid != u['uid']:
                notes.append(f"user {u['name']} has the number {have.pw_uid} here and {u['uid']} in the backup, check the owner of the files")
            continue
        text = [str(u[k]) for k in ('note', 'home', 'shell')]
        if not form.fullmatch(u['name']) or any(re.search(r'[:\n]', x) for x in text) \
                or run('useradd', '-M', '-N', '-u', str(int(u['uid'])), '-g', str(int(u['gid'])), '-c', text[0], '-d', text[1], '-s', text[2], u['name']).returncode != 0:
            notes.append(f"user {u['name']} ({u['uid']}) could not be added")
        elif re.fullmatch(r'\$[^:\n]+', u['hash']):
            run('chpasswd', '-e', data=f"{u['name']}:{u['hash']}\n")


# ---------- FTPAdmin and FTP accounts ----------

def digest(root):
    total = hashlib.sha256()
    for where, dirs, names in os.walk(root):
        dirs.sort()
        for n in sorted(names):
            p = where + '/' + n
            total.update(p.encode('utf-8', 'surrogateescape'))
            if os.path.isfile(p):
                with open(p, 'rb') as f:
                    total.update(f.read())
    return total.hexdigest()


def put(source, target):
    """Copies a file or the contents of a folder with its rights."""
    if os.path.isdir(source):
        os.makedirs(target, exist_ok=True)
        must('cp', '-a', '--remove-destination', '--', source + '/.', target + '/')
    elif os.path.exists(source):
        os.makedirs(os.path.dirname(target), exist_ok=True)
        must('cp', '-a', '--', source, target + '.ftpadmin-new')
        os.replace(target + '.ftpadmin-new', target)


def app(folder, work, notes, ask_root):
    old = digest('/etc/pure-ftpd')
    put(folder + '/etc/pure-ftpd', '/etc/pure-ftpd')
    certs = {'/etc/ssl/private/pure-ftpd.pem', '/etc/pki/pure-ftpd/pure-ftpd.pem'}
    with contextlib.suppress(OSError), open('/etc/pure-ftpd/pure-ftpd.conf', encoding='utf-8', errors='replace') as f:
        for a, b in re.findall(r'^\s*CertFile(?:AndKey)?\s+"?([^"\s]+)"?(?:\s+"?([^"\s]+)"?)?', f.read(), re.M):
            certs |= {os.path.normpath(p) for p in (a, b) if p.startswith('/etc/')}
    changed = digest('/etc/pure-ftpd') != old
    for c in certs:
        if os.path.isfile(folder + c) and (not os.path.isfile(c) or open(folder + c, 'rb').read() != open(c, 'rb').read()):
            put(folder + c, c)
            changed = True
    for name in ('samba.json', 'update.json'):
        put(f'{folder}/etc/ftpadmin/{name}', '/etc/ftpadmin/' + name)
        if not os.path.exists(f'{folder}/etc/ftpadmin/{name}'):
            with contextlib.suppress(FileNotFoundError):
                os.unlink('/etc/ftpadmin/' + name)
    put(folder + '/etc/httpd/conf.d/ftpadmin.conf', '/etc/httpd/conf.d/ftpadmin.conf')

    # The installer of the running version puts these settings everywhere they belong.
    base = value(folder, 'base_dir', r'/[A-Za-z0-9._/-]+')
    uid, gid = value(folder, 'uid', r'\d+'), value(folder, 'gid', r'\d+')
    if not os.path.isdir(base):
        os.makedirs(base, mode=0o755)
        os.chown(base, int(uid), int(gid))
    installer = work + '/installer'
    shutil.rmtree(installer, ignore_errors=True)
    shutil.copytree(APP, installer)
    r = run('bash', installer + '/install.sh', '--upgrade', env={'FTP_BASE': base, 'FTP_UID': uid, 'FTP_GID': gid}, timeout=900)
    if r.returncode != 0:
        raise RuntimeError('installer: ' + (r.stdout + r.stderr).strip()[-400:])

    databases(folder)
    database_user(notes, ask_root)
    with open(folder + '/state/backup.json', encoding='utf-8') as f:
        saved = common.fill(json.load(f))
    with common.edit_state() as s:
        join = lambda a, b, n: list(dict.fromkeys(a + b))[:n]
        saved['passwords'] = join(saved['passwords'], s['passwords'], 10)
        saved['keys'] = join(s['keys'], saved['keys'], 20)
        saved['plan']['since'], saved['tries'] = int(time.time()), {}
        s.clear()
        s.update(saved)
    if changed:
        run('systemctl', 'restart', 'pure-ftpd')


def databases(folder):
    """Replaces the rows of both databases in one transaction."""
    text, clear = ['SET autocommit=0;', 'SET foreign_key_checks=0;', 'START TRANSACTION;'], []
    for db in ('ftpadmin', 'pureftpd'):
        path = f'{folder}/database/{db}'
        content.rows(path + '.data.sql')
        with open(path + '.structure.sql', encoding='utf-8') as f:
            structure = f.read()
        lines = [l for l in structure.splitlines() if not l.startswith('/*M!')]
        try:
            common.sql(f'USE {db};\n' + '\n'.join(lines).replace('CREATE TABLE `', 'CREATE TABLE IF NOT EXISTS `'))
        except RuntimeError as e:
            raise Problem('bak_database_back', e)
        clear += [f'DELETE FROM {db}.`{t}`;' for t in content.tables(path + '.structure.sql')]
    sql = os.path.join(folder, 'all.sql')
    with open(sql, 'wb') as out:
        out.write('\n'.join(text + clear + ['DELETE FROM ftpadmin.login_attempts;']).encode() + b'\n')
        for db in ('ftpadmin', 'pureftpd'):
            out.write(f'USE {db};\n'.encode())
            with open(f'{folder}/database/{db}.data.sql', 'rb') as f:
                out.writelines(l for l in f if not l.startswith(b'/*M!'))
        out.write(b'\nCOMMIT;\n')
    try:
        with open(sql, 'rb') as f:
            r = subprocess.run(['mariadb', '--defaults-file=' + common.DB_LOGIN, '--default-character-set=utf8mb4'], stdin=f, capture_output=True, env=common.ENV)
    finally:
        os.unlink(sql)
    if r.returncode != 0:  # the connection ended, so MariaDB returned everything
        raise Problem('bak_database_back', r.stderr.decode('utf-8', 'replace').strip()[-300:])


def database_user(notes, ask_root):
    """The user that Pure-FTPd signs in with. On a new server it has to be made."""
    with open('/etc/pure-ftpd/pureftpd-mysql.conf', encoding='utf-8', errors='replace') as f:
        conf = dict(re.findall(r'^\s*(MYSQL\w+)\s+(.*?)\s*$', f.read(), re.M))
    user, password, db = conf.get('MYSQLUser', ''), conf.get('MYSQLPassword', ''), conf.get('MYSQLDatabase', 'pureftpd')
    if not re.fullmatch(r'[A-Za-z0-9_.-]{1,80}', user) or not re.fullmatch(r'\w{1,64}', db):
        return notes.append('the database user of Pure-FTPd could not be checked')
    quoted = "'" + password.replace('\\', '\\\\').replace("'", "\\'") + "'"
    with common.workdir() as tmp:
        socket = re.search(r'^socket=(.*)$', open(common.DB_LOGIN).read(), re.M)
        login = common.private(tmp + '/login', f'[client]\nuser={user}\npassword="{quoted[1:-1]}"\n' + (f'socket={socket[1]}\n' if socket else ''))
        if run('mariadb', '--defaults-file=' + login, '-e', f'SELECT 1 FROM {db}.ftpd LIMIT 1').returncode == 0:
            return
    root = ask_root() if ask_root else None
    if root is not None:
        r = run('mariadb', '-uroot', env={'MYSQL_PWD': root}, data=f"CREATE USER IF NOT EXISTS '{user}'@'localhost' IDENTIFIED BY {quoted};\nALTER USER '{user}'@'localhost' IDENTIFIED BY {quoted};\nGRANT SELECT ON {db}.* TO '{user}'@'localhost';\n")
        if r.returncode == 0:
            return
        notes.append('MariaDB: ' + r.stderr.strip()[-200:])
    notes.append(f"Pure-FTPd cannot sign in to MariaDB as {user}. Create that user with the password from /etc/pure-ftpd/pureftpd-mysql.conf and SELECT on {db}.*")


# ---------- Samba ----------

def samba(folder, work, notes, ask_root):
    conf = common.samba_settings()['conf']
    new = folder + '/samba/smb.conf' if os.path.exists(folder + '/samba/smb.conf') else folder + os.path.realpath(conf)
    r = run('testparm', '-s', '--suppress-prompt', new)
    if r.returncode != 0:
        raise Problem('smb_rejected', r.stderr.strip()[-200:])
    put(folder + '/etc/samba', '/etc/samba')
    if new.startswith(folder + '/samba/'):
        put(new, conf)
    put(folder + '/state/samba', '/var/lib/ftpadmin-samba')
    sid = folder + '/samba/sid.txt'
    if os.path.exists(sid) and common.have('net'):
        with open(sid) as f:
            want = f.read().strip()
        if re.fullmatch(r'S-1-5-21-[\d-]+', want) and want not in run('net', 'getlocalsid').stdout:
            must('net', 'setlocalsid', want)
    wanted, where = content.samba_users(folder + '/samba'), content.password_database()
    if where and os.path.exists(folder + '/samba/passdb'):
        with open(folder + '/samba/kind') as f:
            if f.read().strip() != where[0]:
                raise Problem('bak_damaged', 'samba/kind')
        active = [u for u in ('smb', 'nmb') if run('systemctl', 'is-active', u).returncode == 0]
        run('systemctl', 'stop', 'smb', 'nmb')  # it keeps the file open
        try:
            os.makedirs(os.path.dirname(where[1]), mode=0o700, exist_ok=True)
            put(folder + '/samba/passdb', where[1])
            os.chmod(where[1], 0o600)
        finally:
            if active:
                run('systemctl', 'start', *active)
    here = content.samba_users()
    notes.extend(f'Samba user {n} could not be restored' for n in wanted if n not in here)
    with open(folder + '/system/people.json', encoding='utf-8') as f:
        for g in json.load(f)['groups']:
            with contextlib.suppress(KeyError):
                have = grp.getgrnam(g['name'])
                members = []
                for m in g['members']:
                    with contextlib.suppress(KeyError):
                        members.append(pwd.getpwnam(m).pw_name)
                if have.gr_gid == g['gid'] and sorted(have.gr_mem) != sorted(members):
                    run('gpasswd', '-M', ','.join(members), g['name'])
    run('smbcontrol', 'all', 'reload-config')


# ---------- files ----------

def files(path, passwords, m, notes):
    stamp, roots = time.strftime('%Y%m%d-%H%M%S'), m['roots']

    def root_of(p):
        return next((r for r in roots if p == r or p.startswith(r + '/')), None)
    out = content.Writer('', lambda p: (root_of(p), stamp))
    failed = 0

    def one(name, info, data):
        nonlocal failed
        if not root_of(name) or any((name + '/').startswith(n + '/') for n in content.NEVER):
            raise Problem('bak_damaged', name[:100])
        try:
            out.put(name, info, data)
        except OSError as e:
            if e.errno == 28:
                raise Problem('bak_space')
            failed += 1
            if failed <= 20:
                notes.append(f'{name}: {e.strerror}')
    try:
        content.read(path, passwords, files=one)
        out.finish()
    except Exception as e:
        raise Problem('bak_files_back', ' '.join(common.split(e)))
    finally:
        out.close()
    if failed > 20:
        notes.append(f'{failed} files could not be restored')
