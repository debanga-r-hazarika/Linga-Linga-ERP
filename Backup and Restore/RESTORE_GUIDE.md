# Restore Guide

Use `RESTORE.cmd` to recover The Great ERP on the **same computer** or a **new computer**.

## Before You Start

- Connect the external hard disk containing your `.7z` or `.zip` backup archive.
- Ensure prerequisites (Node.js 24, pnpm 12.28.0, PostgreSQL 17+, 7-Zip) are installed (see [PREREQUISITES.md](PREREQUISITES.md)).

## Step-by-Step Restoration

1. Double-click **`RESTORE.cmd`** inside `Backup and Restore`.
2. **Select Archive:** Choose the backup from the detected list or enter the full path to the `.7z` / `.zip` file.
3. **Decrypt & Verify:**
   - If encrypted, enter your backup password.
   - `RESTORE.cmd` automatically verifies the `.sha256` checksum, checks all archive paths for safety, and verifies every file against `manifest.json`.
4. **Select Destination Directory:**
   - By default, `RESTORE.cmd` suggests a **new folder** (never overwriting an existing project without `-AllowOverwrite` and confirmation).
5. **Mode-Specific Steps:**
   - **If Master Template Backup:** Source code, migrations, and setup tools are restored. Next, run `SETUP.cmd` inside the restored folder (see [FIRST_TIME_SETUP.md](FIRST_TIME_SETUP.md)).
   - **If Full Recovery Backup:**
     - Enter PostgreSQL connection details and a **new database name** (default safety prevents overwriting an existing database).
     - `RESTORE.cmd` restores the PostgreSQL dump (`pg_restore`), restores persistent files and `.env`, invalidates old `auth_session` rows so users sign in fresh, and checks migration compatibility.
6. **Install Dependencies & Start:**
   - In the restored folder, run `pnpm install --frozen-lockfile` and `pnpm build`.
   - Start the API and web server and verify `/api/health/ready` returns `{"status":"ok"}`.

## Dry-Run Inspection (No Changes Made)

To inspect a backup manifest and verify its integrity without modifying any files or databases:

```powershell
.\RESTORE.ps1 -ArchivePath "E:\The-Great-ERP-Backups\THE-GREAT-ERP_TEMPLATE_....7z" -DryRun
```

## If Restoration Fails

- No existing database is dropped automatically.
- Check the log file printed in the summary (`Backup and Restore\logs\RESTORE_*.log`).
- See [TROUBLESHOOTING.md](TROUBLESHOOTING.md) for common error fixes.
