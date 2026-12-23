#!/usr/bin/env python3
"""Builds and signs a release into release/.

  python3 tools/release.py /path/outside/the/repository/ftpadmin-release-private.pem

Takes the version from VERSION and the notes from the first entry of CHANGELOG.md. The private
key must stay outside the repository: this script refuses to run otherwise, and refuses to
finish when any tracked or packaged file contains a private key.

After the signing key was replaced (new libexec/release.pub), add --new-key once. The list of
releases then starts again with this version, because the older ones carry the old signature.
"""
import gzip, hashlib, io, json, os, re, subprocess, sys, tarfile, tempfile
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
OUT = ROOT + '/release'
PUBLIC = ROOT + '/libexec/release.pub'
CONTENT = ('VERSION', 'LICENSE', 'README.md', 'CHANGELOG.md', 'install.sh', 'bin', 'deploy', 'libexec', 'public', 'src')
SECRET = re.compile(rb'-----BEGIN [A-Z ]*PRIVATE KEY-----')


def fail(text):
    sys.exit('ERROR: ' + text)


def openssl(*args):
    return subprocess.run(('openssl', *args), capture_output=True)


def read(path):
    with open(path, 'rb') as f:
        return f.read()


def sign(data):
    r = subprocess.run(('openssl', 'dgst', '-sha512', '-sign', key), input=data, capture_output=True)
    if r.returncode != 0:
        fail('signing failed: ' + r.stderr.decode())
    verify(data, r.stdout)
    return r.stdout


def verify(data, signature):
    with tempfile.NamedTemporaryFile() as s:
        s.write(signature)
        s.flush()
        if subprocess.run(('openssl', 'dgst', '-sha512', '-verify', PUBLIC, '-signature', s.name), input=data, capture_output=True).returncode != 0:
            fail('a signature does not match libexec/release.pub')


args = [a for a in sys.argv[1:] if a != '--new-key']
new_key = len(args) < len(sys.argv) - 1
if len(args) != 1:
    fail('usage: tools/release.py [--new-key] PRIVATE_KEY')
key = os.path.realpath(args[0])
if (key + '/').startswith(ROOT + '/'):
    fail('the private key must not be inside the repository')
if openssl('pkey', '-in', key, '-pubout').stdout != read(PUBLIC):
    fail('this private key does not belong to libexec/release.pub')

git = lambda *a: subprocess.run(('git', '-C', ROOT, *a), capture_output=True, check=True).stdout
tracked = [f for f in git('ls-files', '-z').decode().split('\0') if f]
others = [f for f in git('ls-files', '-z', '--others', '--exclude-standard').decode().split('\0') if f]
for f in tracked + others:
    if os.path.isfile(f'{ROOT}/{f}') and SECRET.search(read(f'{ROOT}/{f}')):
        fail(f'{f} contains a private key')
stray = [f for f in others if f.split('/')[0] in CONTENT]
if stray:
    fail('not in git yet, run git add first: ' + ', '.join(stray))

version = read(ROOT + '/VERSION').decode().strip()
if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', version):
    fail('VERSION must look like 1.2.3')
m = re.search(r'^## (\S+) \((\d{4}-\d\d-\d\d)\)\n+((?:- .*\n?)+)', read(ROOT + '/CHANGELOG.md').decode(), re.M)
if not m or m[1] != version:
    fail(f'the first entry of CHANGELOG.md must be version {version} with a date and a list of changes')
date, notes = m[2], [line[2:].replace('`', '') for line in m[3].splitlines()]

versions = []
if os.path.exists(OUT + '/index.json'):
    if not new_key:
        verify(read(OUT + '/index.json'), read(OUT + '/index.json.sig'))
    versions = json.loads(read(OUT + '/index.json'))['versions']
if any([int(x) for x in v['version'].split('.')] >= [int(x) for x in version.split('.')] for v in versions):
    fail(f'version {version} is not newer than the last release, raise VERSION')

if new_key:
    versions = []

files = {}
for f in tracked:
    if f.split('/')[0] in CONTENT:
        executable = bool(os.stat(f'{ROOT}/{f}').st_mode & 0o100)
        files[f] = (read(f'{ROOT}/{f}'), 0o755 if executable else 0o644)
manifest = ''.join(f'{hashlib.sha256(files[n][0]).hexdigest()}  {n}\n' for n in sorted(files)).encode('ascii')
files['MANIFEST'], files['MANIFEST.sig'] = (manifest, 0o644), (sign(manifest), 0o644)

mtime = int(datetime.fromisoformat(date).replace(tzinfo=timezone.utc).timestamp())
buffer = io.BytesIO()
with gzip.GzipFile(filename='', fileobj=buffer, mode='wb', mtime=mtime) as gz, tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
    for name in sorted(files):
        info = tarfile.TarInfo(f'ftpadmin-{version}/{name}')
        info.size, info.mode, info.mtime = len(files[name][0]), files[name][1], mtime
        info.uname = info.gname = 'root'
        tar.addfile(info, io.BytesIO(files[name][0]))
package = buffer.getvalue()

versions.insert(0, {'version': version, 'date': date, 'notes': notes, 'size': len(package), 'sha256': hashlib.sha256(package).hexdigest()})
index = (json.dumps({'versions': versions}, indent=2, ensure_ascii=False) + '\n').encode()
os.makedirs(OUT, exist_ok=True)
for name, data in ((f'ftpadmin-{version}.tar.gz', package), ('index.json', index)):
    for path, content in ((name, data), (name + '.sig', sign(data))):
        with open(f'{OUT}/{path}', 'wb') as f:
            f.write(content)
print(f'release/ftpadmin-{version}.tar.gz: {len(files)} files, {len(package)} bytes, signed. Commit it together with the change.')
