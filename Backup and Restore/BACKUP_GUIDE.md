# Backup Guide

## 1. Connect Your External Hard Disk

1. Plug your external USB hard disk into the computer and wait for Windows to assign a drive letter (e.g., `E:` or `F:`).
2. Confirm the drive has enough free space (at least 500 MB for Template, 2 GB+ for Full Recovery).

## 2. Run the Backup Wizard

1. Open the `Backup and Restore` folder.
2. Double-click **`BACKUP.cmd`**.
3. **Choose Mode:**
   - Press `1` (or Enter) for **Mode A — Master Template Backup** (clean code + schemas, no user data or secrets).
   - Press `2` for **Mode B — Full Recovery Backup** (everything + live database + uploaded files + `.env`, encrypted).
4. **Choose Destination:**
   - Select your external hard disk from the numbered list, or press `M` to type a custom folder path.
   - Do not choose a folder inside the ERP project directory.
5. **Encryption Password:**
   - For **Mode B (Full Recovery)**, you must enter and confirm a password (minimum 12 characters). Write it down in your password manager—**lost passwords cannot be recovered**.
   - For **Mode A (Template)**, encryption is optional.

## 3. Backup Naming Convention

Every verified backup is named automatically using UTC time:

`THE-GREAT-ERP_<TYPE>_<YYYY-MM-DD>_<HH-mm-ss>_UTC_<GIT-REF>_<ID>.7z`

Examples:
- `THE-GREAT-ERP_TEMPLATE_2026-12-16_01-30-45_UTC_a1b2c3d_001-ab12.7z`
- `THE-GREAT-ERP_FULL_2026-12-16_02-15-30_UTC_a1b2c3d_002-cd34.7z`

Alongside the archive, `BACKUP.cmd` writes:
- `<name>.sha256` (archive integrity checksum)
- `<name>.summary.txt` (human-readable summary of contents and versions)

## 4. Verify & Safely Disconnect

1. Wait until the console displays **`RESULT : SUCCESS`** (or `SUCCESS WITH WARNINGS`) and press Enter.
2. Check the external drive for the `.7z` (or `.zip`), `.sha256`, and `.summary.txt` files. Make sure no `.partial` file remains.
3. Use Windows **Safely Remove Hardware and Eject Media** before unplugging the external hard disk.
4. Store the external hard disk in a secure, dry location separate from the main server.

## Unattended / Scheduled Execution

```powershell
# Example: Non-interactive Master Template Backup
.\BACKUP.ps1 -Mode Template -Destination "E:\The-Great-ERP-Backups" -UnencryptedTemplate -NonInteractive

# Example: Non-interactive Encrypted Full Recovery Backup
$env:GREAT_ERP_BACKUP_PASSWORD = "<your-12+-char-password>"
.\BACKUP.ps1 -Mode Full -Destination "E:\The-Great-ERP-Backups" -NonInteractive
```
