# FTPAdmin

A small, self-hosted web interface for managing [Pure-FTPd](https://www.pureftpd.org/) virtual accounts stored in MariaDB. Dark by default, in English and Czech, with no build step and no external requests.

![Account list](docs/accounts.png)

## Features

- **Accounts:** add, edit, enable, disable and delete accounts, with a password generator
- **Limits:** storage and file count quotas, upload and download speed, allowed address or range (`192.168.1.*`)
- **Activity:** who is connected right now and the latest transfers
- **History:** sign-ins and every change made in the interface
- **Languages:** English and Czech, switched in place without reloading or losing a half-filled form
- **Themes:** dark and light, responsive down to phones

| Sign-in | Edit an account |
| --- | --- |
| ![Sign-in](docs/sign-in.png) | ![Edit an account](docs/edit-account.png) |
| **Activity** | **Light theme in Czech** |
| ![Activity](docs/activity.png) | ![Light theme in Czech](docs/light-czech.png) |

## Requirements

- Enterprise Linux 9 (AlmaLinux, Rocky Linux, RHEL)
- Apache with `mod_ssl` and a working HTTPS virtual host
- PHP 8.2 or newer with PHP-FPM, `pdo_mysql` and `mbstring`
- MariaDB on the same machine, with a root account that signs in with a password
- Pure-FTPd 1.0.50 or newer with MySQL support (EPEL)

Version 1.0 runs in production on AlmaLinux 9.9 with PHP 8.4, MariaDB 11.8 and Pure-FTPd 1.0.52. Version 1.1 was tested in a simulated environment. Both have only been used with SELinux disabled. In enforcing mode, expect to add a policy for running `sudo` from PHP-FPM.

## Installation

### 1. Prepare Pure-FTPd

Skip this step if Pure-FTPd already reads accounts from a `pureftpd.ftpd` table.

```bash
dnf install epel-release
dnf install pure-ftpd httpd mod_ssl php-fpm php-mysqlnd php-mbstring php-process mariadb-server
groupadd -g 2001 ftpgroup
useradd -u 2001 -g ftpgroup -d /dev/null -s /sbin/nologin ftpuser
mkdir -p /data/ftp
```

Copy `deploy/pureftpd-mysql.conf.example` to `/etc/pure-ftpd/pureftpd-mysql.conf` and set your own password in it. The database user described in that file can be created once the installer has created the table. Then set these options in `/etc/pure-ftpd/pure-ftpd.conf`:

```
MySQLConfigFile   /etc/pure-ftpd/pureftpd-mysql.conf
AltLog            clf:/var/log/pureftpd.log
ChrootEveryone    yes
CreateHomeDir     yes
MinUID            1000
```

### 2. Install ftpadmin

```bash
git clone https://github.com/falco81/FTPAdmin.git
cd FTPAdmin
bash install.sh
```

The installer asks for the MariaDB root password and for the name and password of the first web admin. It finishes with a self-check and prints the address, for example `https://nas.example.com/ftpadmin/`.

Defaults can be changed with environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `FTP_BASE` | `/data/ftp` | Folder that all accounts must stay inside |
| `FTP_UID` | `2001` | System user ID given to new accounts |
| `FTP_GID` | `2001` | System group ID given to new accounts |
| `FTPADMIN_HOST` | `hostname -f` | Host name used for the HTTPS redirect |

```bash
FTP_BASE=/srv/ftp FTPADMIN_HOST=ftp.example.com bash install.sh
```

### What the installer changes

- Installs the application to `/opt/ftpadmin` and its settings to `/etc/ftpadmin/config.php`
- Creates the `ftpadmin` database and widens columns in `pureftpd.ftpd`, keeping existing accounts
- Sets `MYSQLCrypt crypt` and enables address ranges in `/etc/pure-ftpd/pureftpd-mysql.conf`
- Adds one file each to the PHP-FPM, Apache, sudo and logrotate configuration
- Restarts `php-fpm`, `httpd` and `pure-ftpd`

### Upgrading from MD5 passwords

Pure-FTPd 1.0.50 removed MD5 and SHA-1. With `MYSQLCrypt md5` left in place, newer versions treat the stored value as **plain text**: the real password stops working and the hash itself is accepted instead. After installation, ftpadmin marks such accounts in red. Set a new password for each of them.

## Updating

```bash
git pull
bash install.sh
```

Accounts, admins and settings stay. The database password of the application is replaced on every run.

## Managing web admins

```bash
ftpadmin list
ftpadmin add NAME
ftpadmin passwd NAME
ftpadmin delete NAME
ftpadmin unblock      # clear blocked sign-ins
```

## Security

- HTTPS only, reachable from private networks only. Change `Require ip` in `/etc/httpd/conf.d/ftpadmin.conf` to narrow it down; it appears twice.
- Sign-in is blocked for 15 minutes after 5 failed attempts from one address.
- Admin passwords use bcrypt, FTP passwords use SHA-512 crypt with 200,000 rounds.
- Sessions end after 30 minutes without activity or 12 hours in total. Changing a password signs out all other browsers.
- Every request carries a CSRF token, and a strict Content Security Policy allows no inline or third-party code.
- The application has its own system user, PHP-FPM pool and database user. It cannot change or delete history.
- `sudo` allows exactly two read-only commands: `pure-ftpwho` and `tail` on the transfer log.

Folders are checked when an account is saved, so a new account cannot point outside `FTP_BASE`, not even through a symbolic link.

Found a vulnerability? Please [report it privately](https://github.com/falco81/FTPAdmin/security/advisories/new) instead of opening an issue.

## Troubleshooting

| Problem | Where to look |
| --- | --- |
| “Something failed on the server” | `/var/log/ftpadmin/error.log` |
| 403 when opening the page | Your address is outside the ranges in `Require ip` |
| Activity is not available | `sudo -l -U ftpadmin` and `/etc/sudoers.d/ftpadmin` |
| An account cannot sign in | Allowed address, the switch in the list, or a password in the old format |

## Uninstalling

This removes the interface and its history. FTP accounts stay in `pureftpd.ftpd`.

```bash
rm -f /etc/httpd/conf.d/ftpadmin.conf /etc/php-fpm.d/ftpadmin.conf /etc/sudoers.d/ftpadmin /etc/logrotate.d/ftpadmin /usr/local/sbin/ftpadmin
systemctl restart php-fpm httpd
rm -rf /opt/ftpadmin /etc/ftpadmin /var/lib/ftpadmin /var/log/ftpadmin
userdel ftpadmin
mariadb -uroot -p -e "DROP DATABASE ftpadmin; DROP USER ftpadmin@localhost;"
```

## Project layout

```
public/    page, API endpoint and assets, the only folder Apache serves
src/       application logic
bin/       command-line tool for web admins
deploy/    database schema and configuration templates
docs/      screenshots
```

To add a language, copy one dictionary in `public/assets/i18n.js` and add its button to `langSwitch()` in `app.js`.

## License

[MIT](LICENSE.md). The bundled fonts Bricolage Grotesque and Instrument Sans are licensed under the SIL Open Font License; their license texts are in `public/assets/`.
