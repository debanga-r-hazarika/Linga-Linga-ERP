# Prerequisites

Install the following software before running `BACKUP.cmd`, `RESTORE.cmd`, or `SETUP.cmd` on a Windows computer.

## Mandatory Software

| Software | Required Version | Purpose | Official Download |
|---|---|---|---|
| **Windows** | Windows 10/11 (64-bit) or Server 2022+ | Operating system | — |
| **PowerShell** | 5.1 (built into Windows) or PowerShell 7+ | Runs automation scripts | https://aka.ms/powershell |
| **Node.js** | **24 LTS** (`>=24 <25`) | Runs the ERP backend and frontend build | https://nodejs.org/ |
| **pnpm** | **12.28.0** | Installs locked monorepo dependencies | https://pnpm.io/installation |
| **PostgreSQL** | **17+** (Server + `psql`, `pg_dump`, `pg_restore`) | Stores ERP data and runs backups/restores | https://www.postgresql.org/download/windows/ |
| **7-Zip** | 24.x+ (`7z.exe`) | Required for AES-256 encrypted Full Recovery backups | https://www.7-zip.org/ |

## Optional Software

| Software | Purpose | Official Download |
|---|---|---|
| **Git for Windows** | Preserves and restores Git commit history bundles | https://git-scm.com/download/win |

## Disk Space

- **Master Template Backup:** At least **500 MB** free on the external drive.
- **Full Recovery Backup:** At least **2 GB** free (more if your database or uploaded files are large).
- **Fresh Installation:** At least **2 GB** free on the target computer for dependencies and build artifacts.

## How to Verify Installed Versions

Open PowerShell and run:

```powershell
$PSVersionTable.PSVersion
node -v
pnpm -v
git --version
```

`SETUP.cmd` and `BACKUP.cmd` also automatically search `C:\Program Files\PostgreSQL\*\bin` and `C:\Program Files\7-Zip\7z.exe` even if they are not in your system `PATH`.
