"""Ways to the places where backups are kept: a folder, SFTP, SCP, FTPS, FTP and SMB.

All of them write under a temporary name and rename the finished file, so a half-sent backup
never looks like a backup. Passwords go through private files, never through a command line."""
import base64, contextlib, errno, ftplib, hashlib, os, re, shutil, socket, ssl, subprocess, tempfile, time
from . import common
from .common import Problem, private, run

PORTS = {'ftp': 21, 'ftps': 21, 'sftp': 22, 'scp': 22, 'smb': 445}
DIAL, IDLE = 20, 120  # seconds to connect, seconds of silence after which a connection is dead
CONTROL = re.compile(r'[\x00-\x1f\x7f]')
CERT_BEGIN, KEY_WORD = '-----BEGIN CERTIFICATE-----', 'PRIVATE KEY-----'
SYSTEM = ('/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/opt', '/proc', '/root', '/run', '/sbin', '/sys', '/tmp', '/usr', '/var')


def part_name(name):
    return '.' + name + '.part'


def folder_allowed(path):
    """Root could write anywhere, the web interface may not choose anywhere."""
    p = path + '/'
    return path == os.path.normpath(path) and path.startswith('/') and not path.startswith('//') and path != '/' \
        and (p.startswith('/var/backups/') or not any(p.startswith(s + '/') for s in SYSTEM))


def check(t):
    """Keeps values from being read as options or commands by the programs on the way."""
    def bad(field):
        return Problem('bak_field', field, field=field)
    if not 1 <= len(t['name']) <= 80 or CONTROL.search(t['name']):
        raise bad('name')
    path = t['path']
    if '..' in re.split(r'[/\\]', path) or len(path) > 400 or CONTROL.search(path):
        raise bad('path')
    if t['kind'] == 'folder':
        if not folder_allowed(path):
            raise Problem('bak_folder', field='path')
        return
    if t['kind'] not in PORTS:
        raise bad('kind')
    if re.search(r'[;"]', path) or path.startswith('-') or t['kind'] != 'smb' and '\\' in path:
        raise bad('path')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.:_-]{0,252}', t['host']):
        raise bad('host')
    if not 1 <= t['port'] <= 65535:
        raise bad('port')
    ssh = t['kind'] in ('sftp', 'scp')
    if t['user'] and not re.fullmatch(r'[^\s:@/\\-][^\s:@/\\]{0,127}', t['user']) or ssh and not t['user'] or CONTROL.search(t['user']):
        raise bad('user')
    if t['kind'] == 'scp' and not re.fullmatch(r'[A-Za-z0-9._/+@%=,-]*', path):
        raise bad('path')
    if ssh and t['sshCert'] and not re.fullmatch(r'[a-z0-9@.-]+-cert-v01@openssh\.com [A-Za-z0-9+/=]+( [^\r\n]*)?', t['sshCert']):
        raise bad('sshCert')
    if t['kind'] == 'ftps':
        if t['tlsCheck'] not in ('system', 'ca', 'pin', 'none'):
            raise bad('tlsCheck')
        if t['tlsCheck'] == 'ca' and CERT_BEGIN not in t['ca']:
            raise bad('ca')
        if t['tlsCheck'] == 'pin' and not re.fullmatch(r'[0-9a-f]{64}', t['pin']):
            raise bad('pin')
    if t['kind'] == 'smb':
        if '!' in path:
            raise bad('path')
        if not re.fullmatch(r'[^\\/:*?"<>|;\-][^\\/:*?"<>|;]{0,79}', t['share']) or CONTROL.search(t['share']):
            raise bad('share')
        if t['domain'] and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', t['domain']):
            raise bad('domain')


class Place:
    def __init__(self, target):
        check(target)  # not only when it is saved
        self.t = target
        self.tmp = None
        self.seen = None  # certificate the server has shown, in DER

    def __enter__(self):
        os.makedirs(common.WORK, mode=0o700, exist_ok=True)
        self.tmp = tempfile.mkdtemp(prefix='p-', dir=common.WORK)
        try:
            self.open()
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *_):
        with contextlib.suppress(Exception):
            self.close()
        if self.tmp:
            shutil.rmtree(self.tmp, ignore_errors=True)
            self.tmp = None

    def need(self, program, package):
        if not common.have(program):
            raise Problem('bak_tool', package)

    def close(self):
        pass


# ---------- a folder of this server ----------

def folder_problem(e):
    return Problem('bak_folder_there' if e.errno in (errno.EACCES, errno.EPERM, errno.EROFS) else 'bak_transfer', e.strerror)


class Folder(Place):
    def open(self):
        self.dir = self.t['path']
        try:
            os.makedirs(self.dir, mode=0o700, exist_ok=True)
            real = os.path.realpath(self.dir)
            if not folder_allowed(real):
                raise Problem('bak_folder', field='path')
            self.dir = real
            fd, probe = tempfile.mkstemp(prefix='.FTPAdmin-', dir=self.dir)
            os.close(fd)
            os.unlink(probe)
        except OSError as e:
            raise folder_problem(e)

    def put(self, local, name):
        part = f'{self.dir}/{part_name(name)}'
        try:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(part)
            fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                with open(local, 'rb') as f, os.fdopen(fd, 'wb') as out:
                    shutil.copyfileobj(f, out, 1 << 20)
                    out.flush()
                    os.fsync(out.fileno())
                os.replace(part, f'{self.dir}/{name}')
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(part)
                raise
        except OSError as e:
            raise folder_problem(e)

    def get(self, name, local):
        try:
            fd = os.open(f'{self.dir}/{name}', os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, 'rb') as f, open(local, 'wb') as out:
                shutil.copyfileobj(f, out, 1 << 20)
        except OSError as e:
            raise folder_problem(e)

    def list(self):
        try:
            with os.scandir(self.dir) as entries:
                return {e.name: e.stat(follow_symlinks=False).st_size for e in entries if e.is_file(follow_symlinks=False)}
        except OSError as e:
            raise folder_problem(e)

    def remove(self, name):
        try:
            os.unlink(f'{self.dir}/{name}')
        except OSError as e:
            raise folder_problem(e)


# ---------- FTP and FTPS ----------

def fingerprint(der):
    return hashlib.sha256(der).hexdigest()


class Channel(ftplib.FTP_TLS):
    """TLS from the beginning when wanted, and a data connection that resumes the session of the
    control connection, which many servers insist on."""
    implicit = False
    inspect = staticmethod(lambda sock: None)

    def connect(self, host, port, timeout):
        if not self.implicit:
            return super().connect(host, port, timeout)
        self.host, self.port, self.timeout = host, port, timeout
        raw = socket.create_connection((host, port), timeout)
        self.af = raw.family
        self.sock = self.context.wrap_socket(raw, server_hostname=host)
        self.file = self.sock.makefile('r', encoding=self.encoding)
        self.welcome = self.getresp()

    def ntransfercmd(self, cmd, rest=None):
        conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            conn = self.context.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
            self.inspect(conn)
        return conn, size


class Ftp(Place):
    ftp = None

    def context(self, verify):
        c = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        c.minimum_version = ssl.TLSVersion.TLSv1_2
        check = self.t['tlsCheck']
        if not verify or check in ('pin', 'none'):
            c.check_hostname, c.verify_mode = False, ssl.CERT_NONE
        elif check == 'ca':
            try:
                c.load_verify_locations(cadata=self.t['ca'])
            except (ssl.SSLError, ValueError) as e:
                raise Problem('bak_field', 'ca', field='ca') from e
        else:
            c.load_default_certs()
        if self.t['clientCert'] and self.t['clientKey']:
            try:
                c.load_cert_chain(private(self.tmp + '/client', self.t['clientCert'] + '\n' + self.t['clientKey']))
            except (ssl.SSLError, OSError) as e:
                raise Problem('bak_client_cert', e)
        return c

    def inspect(self, sock):
        self.seen = sock.getpeercert(True)
        if self.t['tlsCheck'] == 'pin' and fingerprint(self.seen) != self.t['pin']:
            raise Problem('bak_pin', fingerprint(self.seen))

    def sign_in(self, verify=True):
        t = self.t
        secure = t['kind'] == 'ftps'
        if secure:
            f = Channel(context=self.context(verify))
            f.implicit = t['implicit']
        else:
            f = ftplib.FTP()
        self.ftp = f
        f.set_pasv(t['passive'])
        try:
            f.connect(t['host'], t['port'], DIAL)
        except ssl.SSLError:
            raise
        except (OSError, EOFError) as e:
            raise Problem('bak_connect', e)
        f.sock.settimeout(IDLE)
        f.timeout = IDLE
        if secure:
            if not t['implicit']:
                f.auth()
            if not verify:
                self.seen = f.sock.getpeercert(True)
                return
            f.inspect = self.inspect
            self.inspect(f.sock)
        user = t['user'] or 'anonymous'
        try:
            ftplib.FTP.login(f, user, t['password'] or ('' if t['user'] else 'backup@'))
        except ftplib.error_perm as e:
            raise Problem('bak_login', e)
        if secure:
            f.prot_p()
        f.voidcmd('TYPE I')

    def open(self):
        try:
            self.sign_in()
            f = self.ftp
            if self.t['path'].startswith('/'):
                f.cwd('/')
            for p in [p for p in self.t['path'].split('/') if p]:
                try:
                    f.voidcmd('CWD ' + p)
                except ftplib.error_perm:
                    try:
                        f.voidcmd('MKD ' + p)
                        f.voidcmd('CWD ' + p)
                    except ftplib.Error as e:
                        raise Problem('bak_folder_there', e)
        except ssl.SSLCertVerificationError as e:
            with contextlib.suppress(Exception):  # only to show what the server has
                self.ftp.close()
                self.sign_in(verify=False)
            raise Problem('bak_cert', e.verify_message)
        except (ftplib.Error, OSError, EOFError) as e:
            raise Problem('bak_transfer', e)

    @contextlib.contextmanager
    def failing(self):
        try:
            yield
        except (ftplib.Error, OSError, EOFError) as e:
            raise Problem('bak_transfer', e)

    @staticmethod
    def finish(conn):
        """The server may have sent something, such as session tickets. Closing with unread data
        would reset the connection before the server has read everything."""
        if isinstance(conn, ssl.SSLSocket):
            conn.settimeout(10)
            with contextlib.suppress(OSError, ValueError):
                conn.unwrap()
        conn.close()

    def put(self, local, name):
        part = part_name(name)
        with self.failing():
            try:
                with open(local, 'rb') as f:
                    conn = self.ftp.transfercmd('STOR ' + part)
                    while True:
                        block = f.read(1 << 18)
                        if not block:
                            break
                        conn.sendall(block)
                self.finish(conn)
                self.ftp.voidresp()
            except (ftplib.Error, OSError, EOFError):
                with contextlib.suppress(Exception):
                    self.ftp.voidcmd('DELE ' + part)
                raise
            with contextlib.suppress(ftplib.error_perm):
                self.ftp.voidcmd('DELE ' + name)
            self.ftp.rename(part, name)

    def get(self, name, local):
        with self.failing():
            conn = self.ftp.transfercmd('RETR ' + name)
            with open(local, 'wb') as out:
                while True:
                    block = conn.recv(1 << 18)
                    if not block:
                        break
                    out.write(block)
            self.finish(conn)
            self.ftp.voidresp()

    def lines(self, cmd):
        conn = self.ftp.transfercmd(cmd)
        data = b''
        while len(data) < 8 << 20:
            block = conn.recv(1 << 16)
            if not block:
                break
            data += block
        self.finish(conn)
        self.ftp.voidresp()
        return data.decode('utf-8', 'replace').splitlines()

    def list(self):
        with self.failing():
            out = {}
            try:
                for line in self.lines('MLSD'):
                    facts, _, name = line.partition(' ')
                    facts = dict(x.split('=', 1) for x in facts.lower().split(';') if '=' in x)
                    if facts.get('type') == 'file':
                        out[name] = int(facts.get('size', 0))
                return out
            except ftplib.error_perm:
                pass
            try:
                names = self.lines('NLST')
            except (ftplib.error_perm, ftplib.error_temp) as e:
                if str(e)[:3] in ('550', '450'):  # nothing there
                    return out
                raise
            for name in names:
                name = name.rsplit('/', 1)[-1]
                with contextlib.suppress(ftplib.error_perm):  # a folder
                    out[name] = self.ftp.size(name) or 0
            return out

    def remove(self, name):
        with self.failing():
            self.ftp.voidcmd('DELE ' + name)

    def close(self):
        if self.ftp and self.ftp.sock:
            self.ftp.sock.settimeout(5)
            with contextlib.suppress(Exception):
                self.ftp.sendcmd('QUIT')
            self.ftp.close()


# ---------- SSH: SFTP and SCP ----------

ALGORITHMS = {'ssh-rsa': 'rsa-sha2-512,rsa-sha2-256'}


def key_print(line):
    """Fingerprint of a public key in the way of ssh-keygen -l."""
    kind, data = line.split()[:2]
    digest = base64.b64encode(hashlib.sha256(base64.b64decode(data)).digest()).decode().rstrip('=')
    name = 'ECDSA' if kind.startswith('ecdsa-') else kind.replace('ssh-', '').upper()
    return f'SHA256:{digest} ({name})'


def scan_host_key(host, port):
    """Asks a server for the key it proves itself with."""
    if not common.have('ssh-keyscan'):
        raise Problem('bak_tool', 'openssh-clients')
    r = run('ssh-keyscan', '-T', str(DIAL), '-p', str(port), '-t', 'ed25519,ecdsa,rsa', '--', host, timeout=90)
    found = {}
    for line in r.stdout.splitlines():
        p = line.split()
        if len(p) >= 3 and not line.startswith('#') and re.fullmatch(r'[A-Za-z0-9@.-]+', p[1]) and re.fullmatch(r'[A-Za-z0-9+/=]+', p[2]):
            found[p[1]] = f'{p[1]} {p[2]}'
    for kind in ('ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'):
        if kind in found:
            return found[kind]
    raise Problem('bak_connect', ' '.join(l for l in r.stderr.splitlines() if not l.startswith('#'))[:300])


def ask_env(tmp, login='', key=''):
    """OpenSSH asks for passwords through a program. It gets them from private files."""
    private(tmp + '/ask.login', login + '\n')
    private(tmp + '/ask.key', key + '\n')
    private(tmp + '/ask', '#!/bin/sh\ncase "$1" in *[Pp]assphrase*) exec cat "$0.key" ;; *) exec cat "$0.login" ;; esac\n')
    os.chmod(tmp + '/ask', 0o700)
    return {'SSH_ASKPASS': tmp + '/ask', 'SSH_ASKPASS_REQUIRE': 'force', 'DISPLAY': ':0', 'HOME': tmp}


def ssh_key_text(text):
    return text.replace('\r\n', '\n').strip() + '\n'


def public_key(text, password, tmp):
    """Public half of a private key. Refuses a key that cannot be used."""
    path = private(tmp + '/own', ssh_key_text(text))
    r = run('ssh-keygen', '-y', '-f', path, env=ask_env(tmp, key=password), timeout=30)
    if r.returncode != 0:
        locked = 'incorrect passphrase' in r.stderr or 'passphrase' in r.stderr
        raise Problem('bak_key_locked' if locked else 'bak_key', '' if locked else r.stderr.replace(path, '').strip()[-200:])
    return ' '.join(r.stdout.split()[:2]) + ' FTPAdmin-backup'


class Ssh(Place):
    program = 'ssh'

    def open(self):
        t = self.t
        for p in ('ssh', self.program):
            self.need(p, 'openssh-clients')
        if not t['hostKey']:
            raise Problem('bak_no_host_key')
        if not t['password'] and not t['key']:
            raise Problem('bak_no_login')
        self.env = ask_env(self.tmp, t['password'], t['keyPass'])
        kind = t['hostKey'].split()[0]
        private(self.tmp + '/known', 'place ' + t['hostKey'] + '\n')
        o = {'HostName': t['host'], 'Port': t['port'], 'User': t['user'], 'HostKeyAlias': 'place', 'UserKnownHostsFile': self.tmp + '/known',
             'GlobalKnownHostsFile': '/dev/null', 'StrictHostKeyChecking': 'yes', 'HostKeyAlgorithms': ALGORITHMS.get(kind, kind), 'UpdateHostKeys': 'no',
             'BatchMode': 'no', 'NumberOfPasswordPrompts': 1, 'IdentityAgent': 'none', 'IdentitiesOnly': 'yes', 'ConnectTimeout': DIAL,
             'ServerAliveInterval': 15, 'ServerAliveCountMax': IDLE // 15, 'ControlMaster': 'auto', 'ControlPath': self.tmp + '/c', 'ControlPersist': 90,
             'ForwardAgent': 'no', 'ForwardX11': 'no', 'LogLevel': 'INFO',
             'PreferredAuthentications': ','.join((['publickey'] if t['key'] else []) + (['password', 'keyboard-interactive'] if t['password'] else []))}
        if t['key']:
            o['IdentityFile'] = private(self.tmp + '/id', ssh_key_text(t['key']))
            if t['sshCert']:
                o['CertificateFile'] = private(self.tmp + '/id-cert.pub', t['sshCert'].strip() + '\n')
        else:
            o['IdentityFile'] = 'none'
        self.options = ['-F', '/dev/null'] + [x for k, v in o.items() for x in ('-o', f'{k}={v}')]
        self.start()

    def talk(self, *cmd, data=None, there='bak_transfer'):
        r = run(*cmd, data=data, env=self.env, timeout=None)
        if r.returncode == 0:
            return r.stdout
        text = '\n'.join(l for l in r.stderr.splitlines() if not l.startswith('Warning: ')).strip()
        low = text.lower()
        if 'host key verification failed' in low or 'host identification has changed' in low or 'no matching host key' in low:
            with contextlib.suppress(Problem):
                text = key_print(scan_host_key(self.t['host'], self.t['port']))
            raise Problem('bak_host_key', text)
        if 'permission denied (' in low or 'too many authentication failures' in low:
            raise Problem('bak_login', text[-300:])
        if re.search(r'connection (refused|timed out|reset|closed)|could not resolve|no route to host|network is unreachable|kex_exchange', low):
            raise Problem('bak_connect', text[-300:])
        raise Problem(there, text[-300:])

    def close(self):
        if os.path.exists(self.tmp + '/c'):
            run('ssh', *self.options, '-O', 'exit', 'place', timeout=10)

    @staticmethod
    def sizes(text):
        out = {}
        for line in text.splitlines():
            p = line.split()
            if len(p) == 9 and p[0].startswith('-') and p[4].isdigit():
                out[p[8]] = int(p[4])
        return out


class Sftp(Ssh):
    program = 'sftp'

    def batch(self, *cmds, there='bak_transfer'):
        if self.t['path']:
            cmds = (f'cd "{self.t["path"]}"',) + cmds
        return self.talk('sftp', *self.options, '-b', '-', 'place', data='\n'.join(cmds) + '\n', there=there)

    def start(self):
        path, made = self.t['path'], []
        at = '/' if path.startswith('/') else ''
        for p in [p for p in path.split('/') if p]:
            at += p
            made.append(f'-mkdir "{at}"')
            at += '/'
        self.talk('sftp', *self.options, '-b', '-', 'place', data='\n'.join(made + ['pwd']) + '\n')
        self.batch('pwd', there='bak_folder_there')

    def put(self, local, name):
        part = part_name(name)
        try:
            self.batch(f'put "{local}" "{part}"')
            self.batch(f'-rm "{name}"', f'rename "{part}" "{name}"')
        except Problem:
            with contextlib.suppress(Problem):
                self.batch(f'-rm "{part}"')
            raise

    def get(self, name, local):
        self.batch(f'get "{name}" "{local}"')

    def list(self):
        return self.sizes(self.batch('ls -lan'))

    def remove(self, name):
        self.batch(f'rm "{name}"')


class Scp(Ssh):
    """Needs a shell on the server. The folder and the names hold only characters that no shell
    treats specially, see check()."""
    program = 'scp'

    def at(self, name=''):
        return "'" + os.path.join(self.t['path'] or '.', name) + "'"

    def shell(self, command, there='bak_transfer'):
        return self.talk('ssh', *self.options, '-T', '-n', 'place', command, there=there)

    def start(self):
        self.shell('true')
        self.shell(f'mkdir -p {self.at()} && test -w {self.at()}', there='bak_folder_there')

    def put(self, local, name):
        part = part_name(name)
        try:
            self.talk('scp', '-O', *self.options, local, 'place:' + self.at(part).strip("'"))
            self.shell(f'mv -f {self.at(part)} {self.at(name)}')
        except Problem:
            with contextlib.suppress(Problem):
                self.shell(f'rm -f {self.at(part)}')
            raise

    def get(self, name, local):
        self.talk('scp', '-O', *self.options, 'place:' + self.at(name).strip("'"), local)

    def list(self):
        return self.sizes(self.shell(f'LC_ALL=C ls -lan {self.at()}'))

    def remove(self, name):
        self.shell(f'rm {self.at(name)}')


# ---------- SMB through smbclient ----------

class Smb(Place):
    def sub(self):
        return self.t['path'].replace('/', '\\').strip('\\')

    def cd(self):
        return f'cd "\\{self.sub()}"'

    def open(self):
        t = self.t
        self.need('smbclient', 'samba-client')
        login = f'username = {t["user"] or "guest"}\npassword = {t["password"]}\n' + (f'domain = {t["domain"]}\n' if t['domain'] else '')
        self.args = ['smbclient', f'//{t["host"]}/{t["share"]}', '-A', private(self.tmp + '/login', login), '-p', str(t['port']),
                     '--option=client min protocol=SMB2', '-t', '60'] + (['--client-protection=encrypt'] if t['smbEncrypt'] else [])
        cmds, at = [], ''
        for p in [p for p in self.sub().split('\\') if p]:
            at = (at + '\\' + p).lstrip('\\')
            cmds.append(f'mkdir "{at}"')
        self.talk(cmds + [self.cd(), 'ls'], 'NT_STATUS_OBJECT_NAME_COLLISION')

    def talk(self, cmds, *ignore):
        r = run(*self.args, '-c', '; '.join(cmds), env={'HOME': self.tmp, 'LC_ALL': 'C'}, cwd=self.tmp, timeout=None)
        text = r.stdout + r.stderr
        bad = [l.strip() for l in text.splitlines() if 'NT_STATUS_' in l and not any(i in l for i in ignore)]
        if not bad and (r.returncode == 0 or ignore and 'NT_STATUS_' in text):
            return r.stdout
        why = ' / '.join(bad) or text.strip()[-300:]
        for sign, key in (('NT_STATUS_LOGON_FAILURE', 'bak_login'), ('NT_STATUS_BAD_NETWORK_NAME', 'bak_share'), ('NT_STATUS_ACCESS_DENIED', 'bak_folder_there'),
                          ('Connection to', 'bak_connect'), ('do_connect', 'bak_connect')):
            if sign in why:
                raise Problem(key, why)
        raise Problem('bak_transfer', why)

    def put(self, local, name):
        part = part_name(name)
        self.talk([self.cd(), f'put "{local}" "{part}"', f'del "{name}"', f'rename "{part}" "{name}"'], 'NT_STATUS_NO_SUCH_FILE', 'NT_STATUS_OBJECT_NAME_NOT_FOUND')

    def get(self, name, local):
        self.talk([self.cd(), f'get "{name}" "{local}"'])

    def list(self):
        out = {}
        for line in self.talk([self.cd(), 'ls']).splitlines():
            m = re.match(r'  (\S+)\s+([A-Z]*)\s+(\d+)  \w{3} \w{3}\s', line)
            if m and 'D' not in m[2]:
                out[m[1]] = int(m[3])
        return out

    def remove(self, name):
        self.talk([self.cd(), f'del "{name}"'])


KINDS = {'folder': Folder, 'ftp': Ftp, 'ftps': Ftp, 'sftp': Sftp, 'scp': Scp, 'smb': Smb}


def place(target):
    if target['kind'] not in KINDS:
        raise Problem('bak_field', 'kind')
    return KINDS[target['kind']](target)


# ---------- certificates ----------

def certificate(data, form='DER'):
    """Subject and end of a certificate."""
    r = subprocess.run(['openssl', 'x509', '-inform', form, '-noout', '-subject', '-enddate', '-nameopt', 'RFC2253,utf8,-esc_msb'], input=data,
                       capture_output=True, env=common.ENV, timeout=20)
    if r.returncode != 0:
        raise Problem('bak_client_cert')
    lines = dict(l.split('=', 1) for l in r.stdout.decode('utf-8', 'replace').splitlines() if '=' in l)
    return {'subject': lines.get('subject', '').strip(), 'until': int(ssl.cert_time_to_seconds(lines['notAfter']))}


def own_certificate(text, password, tmp):
    """Certificate and key from a PEM text or from a PFX file in base64."""
    word = 'file:' + private(tmp + '/word', password + '\n')
    if '-----BEGIN' in text:
        source = private(tmp + '/own.pem', text)
        certs = '\n'.join(re.findall(r'-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----', text, re.S))
    else:
        try:
            pfx = private(tmp + '/own.pfx', base64.b64decode(''.join(text.split()), validate=True))
        except ValueError:
            raise Problem('bak_client_cert')
        source = tmp + '/own.pem'
        for legacy in ([], ['-legacy']):  # files of older Windows use old ciphers
            r = run('openssl', 'pkcs12', '-in', pfx, '-nodes', '-passin', word, *legacy)
            if r.returncode == 0:
                break
        else:
            raise Problem('bak_client_cert')
        private(source, r.stdout)
        certs = '\n'.join(re.findall(r'-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----', r.stdout, re.S))
    key = run('openssl', 'pkey', '-in', source, '-passin', word)
    if key.returncode != 0 or not certs:
        raise Problem('bak_client_cert')
    try:
        ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_cert_chain(private(tmp + '/pair', certs + '\n' + key.stdout))
    except (ssl.SSLError, OSError):
        raise Problem('bak_client_cert')
    return certs + '\n', key.stdout


def new_certificate(tmp):
    r = run('openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1826', '-subj', '/CN=FTPAdmin-backup',
            '-keyout', tmp + '/key', '-out', tmp + '/crt')
    if r.returncode != 0:
        raise RuntimeError(r.stderr[-300:])
    with open(tmp + '/crt') as c, open(tmp + '/key') as k:
        return c.read(), k.read()
