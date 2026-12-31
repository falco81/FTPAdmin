# Changelog

## 1.4.0 (2026-12-31)

- Backups: one locked file with everything needed to build the server again. It holds FTPAdmin, FTP accounts, Samba users with their passwords, the whole `/etc`, both databases and the files of FTP accounts and shared folders.
- Backups go to a folder of this server, SFTP, SCP, FTPS, FTP or a Windows share, up to 20 places at once. Each place can be tried before it is saved.
- A schedule for every day or week, a limit of kept backups, and a regular check that the newest backup can really be restored.
- Restore from the interface or with `ftpadmin restore FILE`. The current state is saved first and comes back when a restore fails.
- An online update does not start while a backup or a restore is running.

## 1.3.1 (2026-12-23)

- `install.sh` without a parameter does only the first installation. An installed version is upgraded with `install.sh --upgrade`, and `install.sh --help` explains the options.
- An upgrade by hand asks for the MariaDB root password only when it comes from a version before 1.3.0, and does not interrupt FTP transfers.

## 1.3.0 (2026-12-23)

- Live updates: Settings, Updates checks for new versions, shows what changed and installs the chosen one. Every package must be signed, and a failed update puts the previous version back.
- The address updates come from can be changed in the interface.
- The installer keeps the host name and the addresses in `Require ip` when it runs again.
- The installer creates one more database user, `ftpadmin_update`, so that updates need no root password.

## 1.2.0 (2026-12-23)

- Samba management: shared folders, users and groups, connections and open files, server settings, service control and log.
- Every change of `smb.conf` is checked with `testparm` first. Earlier versions can be compared and restored.
- The address changed from `/ftpadmin/` to `/admin/`. The old one redirects. Everybody has to sign in again.
- Pages are grouped into FTP and Samba, and the interface is now called Server admin.

## 1.1.0 (2026-12-22)

- The show-password button sits inside the field, so all fields share one width.
- The installer accepts `FTP_BASE`, `FTP_UID`, `FTP_GID` and `FTPADMIN_HOST`, and keeps the previous values on update.
- The Apache configuration contains its own redirect from HTTP to HTTPS.
- The account table is created when it does not exist yet.
- Installer, command-line tool and code comments are in English.

## 1.0.0 (2026-12-22)

- First version.
