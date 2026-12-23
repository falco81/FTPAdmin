# FTPAdmin

A small, self-hosted web interface for a file server: [Pure-FTPd](https://www.pureftpd.org/) accounts stored in MariaDB and the complete [Samba](https://www.samba.org/) setup. Dark by default, in English and Czech, with no build step and no external requests.

![Shared folders](docs/shares.png)

## Features

**FTP**

- Add, edit, enable, disable and delete accounts, with a password generator
- Quotas, speed limits, allowed address or range (`192.168.1.*`)
- Who is connected right now and the latest transfers

**Samba**

- **Shared folders:** create, rename, turn off or stop sharing, with read or write access per user and group, for everyone with an account, or without a password
- Recycle bin, allowed addresses, file permissions and ownership per share; missing folders are created with matching rights
- **Users and groups:** passwords, enabling and disabling, group membership
- **Connections:** who is connected, open files, disconnecting a user
- **Server:** name and workgroup, oldest protocol, NTLM, encryption, signing, start, stop and restart, log
- **Safe changes:** every new `smb.conf` is checked with `testparm`, the previous one is kept and can be compared and restored. Comments and options the interface does not know stay in the file.

**Everywhere**

- History of sign-ins and every change
- Live updates from signed releases, with a return to the previous version when something fails
- English and Czech, switched in place without losing a half-filled form
- Dark and light theme, responsive down to phones

| Edit a share | Users and groups |
| --- | --- |
| ![Edit a share](docs/edit-share.png) | ![Users and groups](docs/people.png) |
| **Connections** | **Samba server** |
| ![Connections](docs/connections.png) | ![Samba server](docs/samba-server.png) |
| **FTP accounts** | **FTP activity** |
| ![FTP accounts](docs/accounts.png) | ![FTP activity](docs/activity.png) |
| **Sign-in** | **Light theme in Czech** |
| ![Sign-in](docs/sign-in.png) | ![Light theme in Czech](docs/light-czech.png) |

## Requirements

- Enterprise Linux 9 (AlmaLinux, Rocky Linux, RHEL)
- Apache with `mod_ssl` and a working HTTPS virtual host
- PHP 8.2 or newer with PHP-FPM, `pdo_mysql` and `mbstring`
- MariaDB on the same machine, with a root account that signs in with a password
- Pure-FTPd 1.0.50 or newer with MySQL support (EPEL)
- Samba 4.17 or newer as a standalone server, optional. Without it the Samba pages stay hidden.

Version 1.0 runs in production on AlmaLinux 9.9 with PHP 8.4, MariaDB 11.8 and Pure-FTPd 1.0.52. Version 1.2 was tested in a simulated environment with Samba 4.19. SELinux was disabled in all cases. In enforcing mode, expect to add a policy for running `sudo` from PHP-FPM.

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

The installer asks for the MariaDB root password and for the name and password of the first web admin. It finishes with a self-check and prints the address, for example `https://nas.example.com/admin/`.

Defaults can be changed with environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `FTP_BASE` | `/data/ftp` | Folder that all accounts must stay inside |
| `FTP_UID` | `2001` | System user ID given to new accounts |
| `FTP_GID` | `2001` | System group ID given to new accounts |
| `FTPADMIN_HOST` | `hostname -f` | Host name used for the HTTPS redirect |
| `SMB_ROOTS` | `/data`, `/srv` and folders shared already | Places where folders can be shared, separated by colons |

```bash
FTP_BASE=/srv/ftp SMB_ROOTS=/srv:/home/shared bash install.sh
```

To change them later, run `install.sh --upgrade` with the new values; those left out stay as they are. `bash install.sh --help` lists all options.

The interface always uses the address `/admin/`. The address `/ftpadmin/` from older versions redirects there.

### What the installer changes

- Installs the application to `/opt/ftpadmin` and its settings to `/etc/ftpadmin/config.php`
- Creates the `ftpadmin` database and widens columns in `pureftpd.ftpd`, keeping existing accounts
- Sets `MYSQLCrypt crypt` and enables address ranges in `/etc/pure-ftpd/pureftpd-mysql.conf`
- Stores the places allowed for sharing in `/etc/ftpadmin/samba.json`. `smb.conf` itself changes only when you save something in the interface.
- Adds one file each to the PHP-FPM, Apache, sudo and logrotate configuration
- Restarts `php-fpm`, `httpd` and `pure-ftpd`

### Upgrading from MD5 passwords

Pure-FTPd 1.0.50 removed MD5 and SHA-1. With `MYSQLCrypt md5` left in place, newer versions treat the stored value as **plain text**: the real password stops working and the hash itself is accepted instead. After installation, ftpadmin marks such accounts in red. Set a new password for each of them.

## Updating

Open **Settings, Updates** and choose **Check for updates**. The interface lists every newer version with its changes and installs the one you pick. FTP transfers and Samba keep running, and nobody has to sign in again. If the new version does not install or does not answer, the previous one comes back with its configuration.

Versions before 1.3.0 have to be updated once by hand, which also works at any later time:

```bash
git pull
bash install.sh --upgrade
```

Accounts, admins and settings stay, including the host name and the addresses in `Require ip`. If `/etc/httpd/conf.d/ftpadmin.conf` was changed in another way, it is kept and the new one is saved next to it as `ftpadmin.conf.new`. The MariaDB root password is needed only when upgrading from a version before 1.3.0.

### Where updates come from

The default is the folder `release/` of this repository. Another address can be set on the same page: any HTTPS folder with the same files works, for example `https://updates.example.com/ftpadmin/`. The signature is checked in the same way wherever the files come from. The server needs access to that address, and for GitHub to `raw.githubusercontent.com` and, optionally, `api.github.com`.

### Updating by hand from a package

`install.sh` never checks signatures. Only the online update in the interface does. A first installation, an update from a downloaded package and an update from a clone therefore always work from the command line, whatever key the package was signed with:

```bash
tar xzf ftpadmin-1.3.1.tar.gz
bash ftpadmin-1.3.1/install.sh --upgrade
```

### Checking a package by hand

This step is optional:

```bash
openssl dgst -sha512 -verify libexec/release.pub -signature release/ftpadmin-1.3.1.tar.gz.sig release/ftpadmin-1.3.1.tar.gz
```

## Notes on Samba

- **Users** are system accounts without a shell and with a locked system password. Only accounts and groups with an ID from 1000 to 60000 can be managed.
- **Removing a user** takes away Samba access and keeps the system account, so a later account cannot inherit its number and files.
- **Folder permissions** still apply next to share permissions. New folders get matching access rights (ACL). For an existing folder, turn on “Also set folder permissions to match”; it only adds rights.
- **The recycle bin** is the hidden folder `.recycle` inside the share. It is not emptied automatically.
- **Options that can run commands or grant root**, such as `root preexec`, `include` or `admin users`, are shown but cannot be edited here.
- **Copies of `smb.conf`** are in `/var/lib/ftpadmin-samba/backups`: the last 30 and the original.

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
- `sudo` allows exactly two read-only commands (`pure-ftpwho` and `tail` on the transfer log), the Samba helper and the update helper.
- The Samba helper runs as root, takes no arguments and checks every value itself, even if the web application were compromised. It knows a fixed list of operations, writes only known options, shares only folders inside `SMB_ROOTS`, follows no symbolic links and never sends password hashes out.
- Updates are signed with RSA-4096. The list of releases, the package and the list of files inside it each have a signature, checked as root before anything is unpacked. The web application can only pick a listed version newer than the installed one.
- The database user `ftpadmin_update` can change the tables of FTPAdmin and Pure-FTPd. Its password is in `/etc/ftpadmin/update.cnf`, readable only by root.
- Changes made through the Samba helper are also in the system log: `journalctl -t ftpadmin-samba`.
- A web admin controls who can read and change files on this server. Give the role only to people you would trust with that.

Folders are checked when an account is saved, so a new account cannot point outside `FTP_BASE`, not even through a symbolic link.

Found a vulnerability? Please [report it privately](https://github.com/falco81/FTPAdmin/security/advisories/new) instead of opening an issue.

## Troubleshooting

| Problem | Where to look |
| --- | --- |
| “Something failed on the server” | `/var/log/ftpadmin/error.log` |
| 403 when opening the page | Your address is outside the ranges in `Require ip` |
| Activity is not available | `sudo -l -U ftpadmin` and `/etc/sudoers.d/ftpadmin` |
| A Samba operation failed | `journalctl -t ftpadmin-samba` |
| An update failed | Show details on the page, `/var/lib/ftpadmin-update/update.log`, `journalctl -t ftpadmin-update` |
| Samba pages are missing | Install Samba and run `bash install.sh --upgrade` |
| An account cannot sign in | Allowed address, the switch in the list, or a password in the old format |

## Uninstalling

This removes the interface, its history and its copies of `smb.conf`. FTP accounts, Samba users and shares stay.

```bash
rm -f /etc/httpd/conf.d/ftpadmin.conf /etc/php-fpm.d/ftpadmin.conf /etc/sudoers.d/ftpadmin /etc/logrotate.d/ftpadmin /usr/local/sbin/ftpadmin
systemctl restart php-fpm httpd
rm -rf /opt/ftpadmin /etc/ftpadmin /var/lib/ftpadmin /var/lib/ftpadmin-samba /var/lib/ftpadmin-update /var/log/ftpadmin
userdel ftpadmin
mariadb -uroot -p -e "DROP DATABASE ftpadmin; DROP USER ftpadmin@localhost, ftpadmin_update@localhost;"
```

## Project layout

```
public/    page, API endpoint and assets, the only folder Apache serves
src/       application logic
libexec/   root helpers for Samba and updates, public key of releases
bin/       command-line tool for web admins
deploy/    database schema and configuration templates
docs/      screenshots
release/   signed packages and their list
tools/     script that builds and signs a release
```

## Making a release

1. Raise `VERSION` and add the version with its changes to the top of `CHANGELOG.md`.
2. Build and sign the package with the private key, which is kept outside the repository:

```bash
python3 tools/release.py /path/to/ftpadmin-release-private.pem
```

3. Commit everything including `release/` and push it to `main`. From that moment servers offer the version.

### Replacing the signing key

If the private key is lost or leaked, create a new pair outside the repository, raise `VERSION` and add it to `CHANGELOG.md` as usual, and publish that version with the new public key:

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out /path/to/new-private.pem
openssl pkey -in /path/to/new-private.pem -pubout -out libexec/release.pub
python3 tools/release.py --new-key /path/to/new-private.pem
```

Servers with the old key refuse the new packages online. Update each of them once by hand; that installs the new public key and online updates work again.

To add a language, copy one dictionary in `public/assets/i18n.js` and add its button to `langSwitch()` in `ui.js`.

## License

[MIT](LICENSE). The bundled fonts Bricolage Grotesque and Instrument Sans are licensed under the SIL Open Font License; their license texts are in `public/assets/`.
