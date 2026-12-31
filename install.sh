#!/bin/bash
# Installs or upgrades ftpadmin on Enterprise Linux 9, see --help.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
die(){ echo "ERROR: $*" >&2; exit 1; }
CONF=/etc/ftpadmin/config.php
PURE=/etc/pure-ftpd/pureftpd-mysql.conf
HTTPD=/etc/httpd/conf.d/ftpadmin.conf
DB_UPDATE=/etc/ftpadmin/update.cnf # database sign-in used only by --upgrade, readable by root
usage(){ cat <<'TXT'
Usage: bash install.sh             first installation
       bash install.sh --upgrade   upgrade an installed ftpadmin to the version in this folder
       bash install.sh --help      show this help

The web interface is published at https://HOST/admin/

The first installation asks for the MariaDB root password and for the first web admin.
An upgrade keeps accounts, admins and settings and does not interrupt FTP transfers.
It asks for the MariaDB root password only when upgrading from a version before 1.3.0.
Signatures of packages are not checked here, only by the online update in the interface.

Settings come from environment variables. An upgrade keeps the previous value of any left out:
  FTP_BASE       folder that all FTP accounts must stay inside (/data/ftp)
  FTP_UID        system user ID given to new accounts (2001)
  FTP_GID        system group ID given to new accounts (2001)
  FTPADMIN_HOST  host name used for the HTTPS redirect (hostname -f)
  SMB_ROOTS      places where folders can be shared, separated by colons
                 (/data, /srv and folders shared already)
  MYSQL_PWD      MariaDB root password, asked for when not set

Example: SMB_ROOTS=/srv:/home/shared bash install.sh --upgrade
TXT
}
UPGRADE=''
[ $# -le 1 ] || { usage >&2; exit 2; }
case "${1:-}" in
  '') ;;
  --upgrade|--update) UPGRADE=1 ;; # --update is what the online update of version 1.3.0 calls
  --help|-h) usage; exit 0 ;;
  *) echo "ERROR: unknown option $1" >&2; usage >&2; exit 2 ;;
esac

[ "$(id -u)" = 0 ] || die "run this as root"
if [ -n "$UPGRADE" ]; then [ -f $CONF ] || die "ftpadmin is not installed yet, run install.sh without --upgrade"
else [ ! -f $CONF ] || die "ftpadmin is already installed, use: bash install.sh --upgrade"; fi
grep -q 'release 9' /etc/redhat-release || die "Enterprise Linux 9 is required"
command -v php >/dev/null || die "PHP is not installed"
php -r 'exit(PHP_VERSION_ID >= 80200 ? 0 : 1);' || die "PHP 8.2 or newer is required"
php -m | grep -qi '^posix$' || dnf -y install php-process
for m in pdo_mysql mbstring posix; do php -m | grep -i "^$m$" >/dev/null || die "PHP module $m is missing"; done
for f in /usr/sbin/pure-ftpwho /usr/bin/sudo /usr/sbin/httpd /usr/sbin/php-fpm "$PURE"; do [ -e "$f" ] || die "$f is missing, see README.md"; done

# Order: environment, previous installation, default.
prev(){ [ -f $CONF ] && php -r '$c = require $argv[1]; echo $c[$argv[2]] ?? "";' $CONF "$1" || true; }
pick(){ local v="$1"; [ -n "$v" ] || v="$(prev "$2")"; echo "${v:-$3}"; }
BASE="$(pick "${FTP_BASE:-}" base_dir /data/ftp)"
FUID="$(pick "${FTP_UID:-}" uid 2001)"
FGID="$(pick "${FTP_GID:-}" gid 2001)"
HOST="${FTPADMIN_HOST:-}"
if [ -z "$HOST" ] && [ -f $HTTPD ]; then HOST="$(sed -nE 's#.*"https://([A-Za-z0-9.-]+)/admin.*#\1#p' $HTTPD | head -n 1)"; fi
HOST="${HOST:-$(hostname -f)}"
[[ "$BASE" =~ ^/[A-Za-z0-9._/-]+$ && "$BASE" != / && -d "$BASE" ]] || die "FTP folder $BASE does not exist or has an unsupported name"
[[ "$FUID" =~ ^[1-9][0-9]{2,8}$ && "$FGID" =~ ^[1-9][0-9]{2,8}$ ]] || die "FTP_UID and FTP_GID must be numbers, 100 or higher"
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || die "invalid host name $HOST"

# Samba is optional. New shares may only point into SMB_ROOTS (separated by colons).
# Default: values from the previous installation, or /data, /srv and every folder shared already.
SMB=/etc/samba/smb.conf
SMB_JSON=/etc/ftpadmin/samba.json
SMB_CMD='null'
if [ -x /usr/sbin/smbd ] && [ -f $SMB ]; then
  for c in python3 testparm smbstatus smbcontrol pdbedit smbpasswd setfacl; do
    command -v $c >/dev/null || dnf -y install python3 samba samba-common-tools samba-client acl || true
    command -v $c >/dev/null || die "$c is missing, install samba, samba-common-tools, samba-client and acl"
  done
  SMB_CMD="['/usr/bin/sudo', '-n', '/opt/ftpadmin/libexec/samba-helper']"
else
  echo "Samba was not found, its pages stay hidden. Install it and run install.sh --upgrade to add them."
fi
echo "Host $HOST, FTP folder $BASE, uid $FUID, gid $FGID"

# An upgrade signs in with the account made by the previous installation, everything else needs root.
OWN_LOGIN=''
sql(){ mariadb --defaults-file=$DB_UPDATE -N -B "$@"; }
if [ -n "$UPGRADE" ] && [ -f $DB_UPDATE ] && (unset MYSQL_PWD; sql -e 'SELECT 1') >/dev/null 2>&1; then
  OWN_LOGIN=1; unset MYSQL_PWD
else
  if [ -z "${MYSQL_PWD+x}" ]; then read -rsp "MariaDB root password: " MYSQL_PWD || die "the MariaDB root password is needed"; echo; fi
  export MYSQL_PWD
  sql(){ mariadb -uroot -N -B "$@"; }
fi
sql -e 'SELECT 1' >/dev/null || die "MariaDB sign-in failed"
SOCK="$(sql -e 'SELECT @@socket')"

echo "[1/6] User and files"
id ftpadmin &>/dev/null || useradd --system --user-group --home-dir /var/lib/ftpadmin --no-create-home --shell /sbin/nologin ftpadmin
rm -rf /opt/ftpadmin.new; mkdir -p /opt/ftpadmin.new
# The installer goes along: every backup holds the application, so that a server can be built from it.
cp -r VERSION install.sh deploy public src bin libexec /opt/ftpadmin.new/
chown -R root:root /opt/ftpadmin.new; chmod -R u=rwX,go=rX /opt/ftpadmin.new; chmod 755 /opt/ftpadmin.new/bin/ftpadmin /opt/ftpadmin.new/libexec/*-helper
rm -rf /opt/ftpadmin.old; if [ -d /opt/ftpadmin ]; then mv /opt/ftpadmin /opt/ftpadmin.old; fi
mv /opt/ftpadmin.new /opt/ftpadmin; rm -rf /opt/ftpadmin.old
ln -sf /opt/ftpadmin/bin/ftpadmin /usr/local/sbin/ftpadmin
install -d -o root -g ftpadmin -m 750 /etc/ftpadmin
install -d -o ftpadmin -g ftpadmin -m 700 /var/lib/ftpadmin /var/lib/ftpadmin/sessions
install -d -o ftpadmin -g ftpadmin -m 750 /var/log/ftpadmin
install -d -o root -g root -m 700 /var/lib/ftpadmin-backup
[ -d /var/backups/FTPAdmin ] || install -D -d -o root -g root -m 700 /var/backups/FTPAdmin

echo "[2/6] Database"
sql < deploy/schema.sql
if [ -n "$OWN_LOGIN" ]; then
  DBPW="$(prev db_password)"
  [ -n "$DBPW" ] || die "the database password is missing in $CONF"
else
  DBPW=$(openssl rand -hex 24)
  UPPW=$(openssl rand -hex 24)
  sql <<SQL
CREATE USER IF NOT EXISTS ftpadmin@localhost;
ALTER USER ftpadmin@localhost IDENTIFIED BY '$DBPW';
CREATE USER IF NOT EXISTS ftpadmin_update@localhost;
ALTER USER ftpadmin_update@localhost IDENTIFIED BY '$UPPW';
GRANT ALL PRIVILEGES ON ftpadmin.* TO ftpadmin_update@localhost WITH GRANT OPTION;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON pureftpd.* TO ftpadmin_update@localhost WITH GRANT OPTION;
SQL
  (umask 077; printf '[client]\nuser=ftpadmin_update\npassword=%s\nsocket=%s\n' "$UPPW" "$SOCK" > $DB_UPDATE)
  chown root:root $DB_UPDATE; chmod 600 $DB_UPDATE
fi
sql <<SQL
GRANT SELECT, INSERT, UPDATE, DELETE ON pureftpd.ftpd TO ftpadmin@localhost;
GRANT SELECT, UPDATE (password_hash) ON ftpadmin.admins TO ftpadmin@localhost;
GRANT SELECT, INSERT, DELETE ON ftpadmin.login_attempts TO ftpadmin@localhost;
GRANT SELECT, INSERT ON ftpadmin.audit TO ftpadmin@localhost;
SQL
(umask 077; cat > $CONF <<PHP
<?php
return [
    'db_socket' => '$SOCK',
    'db_user' => 'ftpadmin',
    'db_password' => '$DBPW',
    'base_dir' => '$BASE',
    'uid' => $FUID,
    'gid' => $FGID,
    'cmd_who' => ['/usr/bin/sudo', '-n', '/usr/sbin/pure-ftpwho', '-n', '-s'],
    'cmd_log' => ['/usr/bin/sudo', '-n', '/usr/bin/tail', '-n', '1000', '/var/log/pureftpd.log'],
    'cmd_samba' => $SMB_CMD,
    'cmd_update' => ['/usr/bin/sudo', '-n', '/opt/ftpadmin/libexec/update-helper'],
    'cmd_backup' => ['/usr/bin/sudo', '-n', '/opt/ftpadmin/libexec/backup-helper'],
];
PHP
)
chown root:ftpadmin $CONF; chmod 640 $CONF
if [ "$SMB_CMD" != null ]; then
  SMB_ROOTS="${SMB_ROOTS:-}" SMB=$SMB SMB_JSON=$SMB_JSON python3 -I - <<'PY'
import json, os, subprocess, sys
target, given = os.environ['SMB_JSON'], [r for r in os.environ['SMB_ROOTS'].split(':') if r]
if given:
    roots = given
elif os.path.exists(target):
    roots = json.load(open(target))['roots']
else:
    roots = [r for r in ('/data', '/srv') if os.path.isdir(r)]
    conf = subprocess.run(['testparm', '-s', '--suppress-prompt', os.environ['SMB']], capture_output=True, text=True).stdout
    for line in conf.splitlines():
        key, _, value = line.strip().partition(' = ')
        value = os.path.normpath(value)
        if key == 'path' and '%' not in value and os.path.isdir(value) and not any((value + '/').startswith(r.rstrip('/') + '/') for r in roots):
            roots.append(value)
system = ('/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/opt', '/proc', '/root', '/run', '/sbin', '/sys', '/tmp', '/usr', '/var', '/var/lib', '/var/log')
good = []
for r in roots:
    r = os.path.normpath(r)
    if r == '/' or r in ('/var', '/home') or any((r + '/').startswith(s + '/') for s in system if s != '/var') or os.path.realpath(r) != r or not os.path.isdir(r):
        print(f'  Samba: {r} cannot be an allowed place, skipped', file=sys.stderr)
    elif r not in good:
        good.append(r)
fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as f:
    json.dump({'conf': os.environ['SMB'], 'roots': good}, f, indent=2)
print('  Samba: folders can be shared from ' + (', '.join(good) or 'nowhere, set SMB_ROOTS'))
PY
  chown root:root $SMB_JSON; chmod 600 $SMB_JSON
fi

echo "[3/6] pure-ftpd"
PURE_BEFORE="$(sha256sum < $PURE)"
sed -i -E 's/^MYSQLCrypt.*/MYSQLCrypt      crypt/; s/ipaccess LIKE "\\R"/"\\R" LIKE ipaccess/g' $PURE
chmod 600 $PURE
touch /var/log/pureftpd.log

echo "[4/6] sudo, PHP-FPM, Apache, schedule"
visudo -cqf deploy/ftpadmin-sudoers || die "sudoers file is not valid"
install -m 440 deploy/ftpadmin-sudoers /etc/sudoers.d/ftpadmin
sed "s#@BASE@#$BASE#" deploy/ftpadmin-fpm.conf > /etc/php-fpm.d/ftpadmin.conf
# Addresses allowed in "Require ip" are a local setting and stay. A file changed in another way is not replaced at all.
ALLOW=()
if [ -f $HTTPD ]; then mapfile -t ALLOW < <(sed -nE 's/^\s*Require ip\s+(.*\S)\s*$/\1/p' $HTTPD)
else ALLOW=("127.0.0.1 ::1 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 fc00::/7 fe80::/10"); ALLOW+=("${ALLOW[0]}"); fi
if [ ${#ALLOW[@]} = 2 ] && [[ "${ALLOW[*]}" =~ ^[0-9A-Fa-f.:/\ ]+$ ]]; then
  sed "s#@HOST@#$HOST#; s#@ALLOW_PAGE@#${ALLOW[0]}#; s#@ALLOW_API@#${ALLOW[1]}#" deploy/ftpadmin-httpd.conf > $HTTPD
else
  DEFAULT="127.0.0.1 ::1"
  sed "s#@HOST@#$HOST#; s#@ALLOW_PAGE@#$DEFAULT#; s#@ALLOW_API@#$DEFAULT#" deploy/ftpadmin-httpd.conf > $HTTPD.new
  echo "  WARNING: $HTTPD has local changes and was kept. Compare it with $HTTPD.new"
fi
chmod 644 /etc/php-fpm.d/ftpadmin.conf $HTTPD
install -m 644 deploy/ftpadmin-logrotate /etc/logrotate.d/ftpadmin
php-fpm -t; apachectl -t
install -m 644 deploy/ftpadmin-backup.service deploy/ftpadmin-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now ftpadmin-backup.timer >/dev/null 2>&1 || echo "  WARNING: ftpadmin-backup.timer could not be started, backups run only by hand"
if ! command -v sftp >/dev/null; then dnf -y install openssh-clients >/dev/null 2>&1 || echo "  Backups over SFTP and SCP need: dnf install openssh-clients"; fi
systemctl enable php-fpm >/dev/null 2>&1 || true
if [ -n "$UPGRADE" ]; then
  systemctl reload-or-restart php-fpm httpd
  [ "$PURE_BEFORE" = "$(sha256sum < $PURE)" ] || systemctl restart pure-ftpd
else
  systemctl restart php-fpm httpd pure-ftpd
fi

echo "[5/6] Web admin"
if [ "$(sql -e 'SELECT COUNT(*) FROM ftpadmin.admins')" = 0 ]; then
  if [ -n "$UPGRADE" ]; then echo "  There is no web admin yet, add one: ftpadmin add NAME"
  else read -rp "Web admin name [admin]: " A; /opt/ftpadmin/bin/ftpadmin add "${A:-admin}"; fi
fi

echo "[6/6] Check"
su -s /bin/bash ftpadmin -c "php -r 'require \"/opt/ftpadmin/src/lib.php\"; q(\"SELECT id FROM ftpadmin.admins LIMIT 1\"); accounts();'" || die "the application cannot read the database"
chk(){ printf '  %-42s %s\n' "$1" "$(curl -sk -o /dev/null -w '%{http_code} %{redirect_url}' "${@:2}")"; }
chk "page (200)" "https://$HOST/admin/"
chk "HTTP redirects (301)" "http://$HOST/admin/"
chk "old address redirects (301)" "https://$HOST/ftpadmin/"
chk "API rejects a bare request (400)" "https://$HOST/admin/api.php"
chk "API answers (200)" -X POST -H 'Content-Type: application/json' -d '{"action":"session"}' "https://$HOST/admin/api.php"
chk "source is not published (404)" "https://$HOST/admin/src/lib.php"
su -s /bin/bash ftpadmin -c 'sudo -n /usr/sbin/pure-ftpwho -n -s >/dev/null && sudo -n /usr/bin/tail -n 1000 /var/log/pureftpd.log >/dev/null' && echo "  server activity: OK" || echo "  server activity: FAILED"
if [ "$SMB_CMD" != null ]; then
  su -s /bin/bash ftpadmin -c 'echo "{\"action\":\"shares\"}" | sudo -n /opt/ftpadmin/libexec/samba-helper' 2>/dev/null | grep -q '"ok": true' && echo "  Samba management: OK" || echo "  Samba management: FAILED, see journalctl -t ftpadmin-samba"
fi
su -s /bin/bash ftpadmin -c 'echo "{\"action\":\"status\"}" | sudo -n /opt/ftpadmin/libexec/update-helper' 2>/dev/null | grep -q '"ok": true' && echo "  live updates: OK" || echo "  live updates: FAILED, see journalctl -t ftpadmin-update"
su -s /bin/bash ftpadmin -c 'echo "{\"action\":\"job\"}" | sudo -n /opt/ftpadmin/libexec/backup-helper' 2>/dev/null | grep -q '"ok": true' && echo "  backups: OK" || echo "  backups: FAILED, see journalctl -t ftpadmin-backup"
W=$(sql -e "SELECT GROUP_CONCAT(User) FROM pureftpd.ftpd WHERE Password NOT LIKE '\$6\$%'"); [ "$W" = NULL ] || echo "  WARNING, these accounts need a new password: $W"
echo "Done, version $(cat VERSION): https://$HOST/admin/"
