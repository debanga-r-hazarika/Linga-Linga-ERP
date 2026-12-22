# Troubleshooting Reference

All operations write sanitized diagnostic logs to `Backup and Restore\logs\`.

| Error / Symptom | Likely Cause | Recommended Action | Safe to Retry? |
|---|---|---|---|
| **Backup destination is inside the repository directory** | Selected a folder inside the ERP project root. | Choose an external drive (`E:\...`) or a folder outside the project root. | Yes |
| **Insufficient disk space** | Target drive has less free space than required. | Free up space or select another drive. | Yes |
| **7-Zip (7z.exe) is required** | 7-Zip is not installed or not found. | Install 7-Zip from https://www.7-zip.org/ and reopen the script. | Yes |
| **PostgreSQL client utilities not found** | PostgreSQL `bin` folder is missing or not installed. | Install PostgreSQL 17+ and ensure `C:\Program Files\PostgreSQL\17\bin` exists. | Yes |
| **Unable to connect to PostgreSQL** | PostgreSQL service stopped or wrong credentials. | Start the `postgresql-x64-17` Windows service and verify `.env` `DATABASE_URL`. | Yes |
| **Outer archive SHA-256 mismatch / Integrity test failed** | Archive file was corrupted on disk or wrong decryption password. | Re-verify password; if corrupted, use an earlier verified backup archive. | Yes (with valid password/archive) |
| **Unsafe path detected inside archive** | Archive contains `..`, absolute paths, or symlinks. | **Do not extract.** Archive may be tampered with; use a trusted backup. | No |
| **Target database already exists** | Default safety blocks overwriting an existing DB. | Choose a new database name, or pass `-AllowOverwrite` if intentionally replacing. | Yes |
| **Migration count mismatch after restore** | Restored code and restored DB are from different revisions. | Do not run `db:migrate` blindly; inspect `packages/database/migrations` vs `drizzle.__drizzle_migrations`. | Inspect first |
| **First-time setup mode is not active** | Browser visited `/setup` without `SETUP.cmd` active, or token expired (30 min). | Close and relaunch `SETUP.cmd` to generate a fresh one-time token. | Yes |
| **Setup unavailable / already initialized** | A SuperAdmin or `system_installation` closure already exists. | Sign in at `/login` with the existing SuperAdmin; follow `docs/PRODUCTION_CHECKLIST.md` recovery if locked out. | N/A |
