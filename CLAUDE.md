# Rules for working on FTPAdmin

- Push changes directly to `main`.
- Every change of the application is a new version: raise `VERSION`, add an entry to the top of `CHANGELOG.md`, build with `python3 tools/release.py KEY` and commit the change and `release/` together. Never change or replace a published package.
- The release private key must never be in the repository, in a package, in a log or in a commit, not even encrypted. The owner supplies the file; keep it outside the checkout (scratchpad) and never print it. Without the key do not publish a version: ask for it.
- Signatures are checked only by the online update (`libexec/update-helper`). `install.sh` must never check them, so that a first installation and a manual update from the command line always work, also after the signing key was replaced.
- `libexec/release.pub` is the trust anchor of installed servers. Do not change it unless the owner asks; servers with the old key could not update any more.
- `install.sh` alone is the first installation, `install.sh --upgrade` upgrades. The online update runs `--upgrade` unattended on production servers (1.3.0 calls it `--update`, keep that name working). It must not ask anything, restart `pure-ftpd` needlessly or overwrite local settings. Schema changes must be additive and work with the previous version, because a failed update puts the old files back but not the old schema.
- The web application is untrusted by the root helpers in `libexec/`: they take no arguments and check every value themselves. They must run on Python 3.9 (Enterprise Linux 9).
- English is the primary language of everything: code, comments, documentation, changelog, commit messages, installer, command-line tools, logs and files handed over with a release. Czech is secondary and exists only as a translation of the web interface in `public/assets/i18n.js`; English is the default there and is written first.
