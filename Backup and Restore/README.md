# The Great ERP — Offline Backup, Restore & First-Time Setup

This folder contains everything you need to **back up**, **restore**, and **install** The Great ERP offline using an external hard disk or local drive—without needing deep command-line experience.

## Which Script Should I Use?

| Situation | Double-Click This File | What It Does |
|---|---|---|
| **Save a clean template or disaster backup** | `BACKUP.cmd` | Guides you through creating a Master Template or Full Recovery backup on an external drive. |
| **Recover from a backup archive** | `RESTORE.cmd` | Verifies checksums and restores files (and database for Full Recovery) into a safe new location. |
| **Set up a brand-new university or fresh PC** | `SETUP.cmd` | Checks prerequisites, installs dependencies, creates a dedicated PostgreSQL database, runs migrations, and launches the SuperAdmin setup screen. |

## Backup Modes Explained

- **Mode A — Master Template Backup (Default):** Saves the clean ERP codebase, schemas, Drizzle migrations, design system, and setup tools. Excludes all user accounts, SuperAdmin credentials, student/faculty/staff records, operational data, and `.env` secrets. Use this to deploy a brand-new university.
- **Mode B — Full Recovery Backup:** Saves everything in Mode A **plus** the live PostgreSQL database (`pg_dump` custom format), uploaded/persistent files, and `.env` configuration inside an **AES-256 encrypted `.7z` archive**. Use this to recover your current ERP after hardware failure or accidental deletion.

## Where Files and Logs Are Stored

- **Backups:** Saved to the external hard disk or folder you choose (for example, `E:\The-Great-ERP-Backups\`).
- **Logs:** Saved in `Backup and Restore\logs\` (excluded from Git). Passwords and secrets are automatically redacted from logs.

## Recommended Schedule & Security

- **Master Template Backup:** Create one after every major code or schema milestone.
- **Full Recovery Backup:** Create one before every upgrade and at least weekly (or daily during active operations).
- **Encryption Passwords:** Never lose your Full Recovery encryption password—without it, the backup cannot be decrypted. Store it in a password manager or offline vault separate from the external hard disk.
- **Do not** store backups inside the ERP project folder; `BACKUP.cmd` blocks recursive backups automatically.

## Next Guides

- [PREREQUISITES.md](PREREQUISITES.md)
- [BACKUP_GUIDE.md](BACKUP_GUIDE.md)
- [RESTORE_GUIDE.md](RESTORE_GUIDE.md)
- [FIRST_TIME_SETUP.md](FIRST_TIME_SETUP.md)
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
