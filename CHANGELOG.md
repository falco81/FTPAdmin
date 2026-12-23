# Changelog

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
