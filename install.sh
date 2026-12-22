#!/bin/bash
# Installs or updates ftpadmin on Enterprise Linux 9. Safe to run again: accounts, admins and settings stay.
# Optional environment: FTP_BASE, FTP_UID, FTP_GID, FTPADMIN_HOST
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
die(){ echo "ERROR: $*" >&2; exit 1; }
CONF=/etc/ftpadmin/config.php
PURE=/etc/pure-ftpd/pureftpd-mysql.conf

[ "$(id -u)" = 0 ] || die "run this as root"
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
HOST="${FTPADMIN_HOST:-$(hostname -f)}"
[[ "$BASE" =~ ^/[A-Za-z0-9._/-]+$ && "$BASE" != / && -d "$BASE" ]] || die "FTP folder $BASE does not exist or has an unsupported name"
[[ "$FUID" =~ ^[1-9][0-9]{2,8}$ && "$FGID" =~ ^[1-9][0-9]{2,8}$ ]] || die "FTP_UID and FTP_GID must be numbers, 100 or higher"
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || die "invalid host name $HOST"
echo "Host $HOST, FTP folder $BASE, uid $FUID, gid $FGID"

if [ -z "${MYSQL_PWD+x}" ]; then read -rsp "MariaDB root password: " MYSQL_PWD; echo; fi
export MYSQL_PWD
sql(){ mariadb -uroot -N -B "$@"; }
sql -e 'SELECT 1' >/dev/null || die "MariaDB sign-in failed"
SOCK="$(sql -e 'SELECT @@socket')"

echo "[1/6] User and files"
id ftpadmin &>/dev/null || useradd --system --user-group --home-dir /var/lib/ftpadmin --no-create-home --shell /sbin/nologin ftpadmin
rm -rf /opt/ftpadmin.new; mkdir -p /opt/ftpadmin.new
cp -r public src bin /opt/ftpadmin.new/
chown -R root:root /opt/ftpadmin.new; chmod -R u=rwX,go=rX /opt/ftpadmin.new; chmod 755 /opt/ftpadmin.new/bin/ftpadmin
rm -rf /opt/ftpadmin.old; if [ -d /opt/ftpadmin ]; then mv /opt/ftpadmin /opt/ftpadmin.old; fi
mv /opt/ftpadmin.new /opt/ftpadmin; rm -rf /opt/ftpadmin.old
ln -sf /opt/ftpadmin/bin/ftpadmin /usr/local/sbin/ftpadmin
install -d -o root -g ftpadmin -m 750 /etc/ftpadmin
install -d -o ftpadmin -g ftpadmin -m 700 /var/lib/ftpadmin /var/lib/ftpadmin/sessions
install -d -o ftpadmin -g ftpadmin -m 750 /var/log/ftpadmin

echo "[2/6] Database"
sql < deploy/schema.sql
DBPW=$(openssl rand -hex 24)
sql <<SQL
CREATE USER IF NOT EXISTS ftpadmin@localhost;
ALTER USER ftpadmin@localhost IDENTIFIED BY '$DBPW';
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
];
PHP
)
chown root:ftpadmin $CONF; chmod 640 $CONF

echo "[3/6] pure-ftpd"
sed -i -E 's/^MYSQLCrypt.*/MYSQLCrypt      crypt/; s/ipaccess LIKE "\\R"/"\\R" LIKE ipaccess/g' $PURE
chmod 600 $PURE
touch /var/log/pureftpd.log

echo "[4/6] sudo, PHP-FPM, Apache"
visudo -cqf deploy/ftpadmin-sudoers || die "sudoers file is not valid"
install -m 440 deploy/ftpadmin-sudoers /etc/sudoers.d/ftpadmin
sed "s#@BASE@#$BASE#" deploy/ftpadmin-fpm.conf > /etc/php-fpm.d/ftpadmin.conf
sed "s#@HOST@#$HOST#" deploy/ftpadmin-httpd.conf > /etc/httpd/conf.d/ftpadmin.conf
chmod 644 /etc/php-fpm.d/ftpadmin.conf /etc/httpd/conf.d/ftpadmin.conf
install -m 644 deploy/ftpadmin-logrotate /etc/logrotate.d/ftpadmin
php-fpm -t; apachectl -t
systemctl enable php-fpm >/dev/null 2>&1 || true
systemctl restart php-fpm httpd pure-ftpd

echo "[5/6] Web admin"
if [ "$(sql -e 'SELECT COUNT(*) FROM ftpadmin.admins')" = 0 ]; then
  read -rp "Web admin name [admin]: " A; /opt/ftpadmin/bin/ftpadmin add "${A:-admin}"
fi

echo "[6/6] Check"
chk(){ printf '  %-42s %s\n' "$1" "$(curl -sk -o /dev/null -w '%{http_code} %{redirect_url}' "${@:2}")"; }
chk "page (200)" "https://$HOST/ftpadmin/"
chk "HTTP redirects (301)" "http://$HOST/ftpadmin/"
chk "API rejects a bare request (400)" "https://$HOST/ftpadmin/api.php"
chk "API answers (200)" -X POST -H 'Content-Type: application/json' -d '{"action":"session"}' "https://$HOST/ftpadmin/api.php"
chk "source is not published (404)" "https://$HOST/ftpadmin/src/lib.php"
su -s /bin/bash ftpadmin -c 'sudo -n /usr/sbin/pure-ftpwho -n -s >/dev/null && sudo -n /usr/bin/tail -n 1000 /var/log/pureftpd.log >/dev/null' && echo "  server activity: OK" || echo "  server activity: FAILED"
W=$(sql -e "SELECT GROUP_CONCAT(User) FROM pureftpd.ftpd WHERE Password NOT LIKE '\$6\$%'"); [ "$W" = NULL ] || echo "  WARNING, these accounts need a new password: $W"
echo "Done: https://$HOST/ftpadmin/"
