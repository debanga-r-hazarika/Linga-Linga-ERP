Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$backupDir = Split-Path -Path $PSScriptRoot -Parent
. (Join-Path $backupDir "lib\Common.ps1")
. (Join-Path $backupDir "lib\Archive.ps1")
. (Join-Path $backupDir "lib\Postgres.ps1")

$repoRoot = Get-RepoRoot -StartPath $backupDir
$passed = 0
$failed = 0

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if ($Condition) {
        Write-Host "  [PASS] $Message" -ForegroundColor Green
        $script:passed++
    } else {
        Write-Host "  [FAIL] $Message" -ForegroundColor Red
        $script:failed++
    }
}

Write-Host ""
Write-Host "Running Offline Backup & Restore Framework Tests..." -ForegroundColor Cyan

# 1. Naming convention
$utc = [datetime]::SpecifyKind([datetime]"2026-12-16T01:30:45", [DateTimeKind]::Utc)
$tName = New-BackupName -BackupType "TEMPLATE" -UtcNow $utc -GitRef "a1b2c3d"
$fName = New-BackupName -BackupType "FULL" -UtcNow $utc -GitRef "a1b2c3d"
Assert-True ($tName -match '^THE-UNIVERSITY-ERP_TEMPLATE_2026-12-16_01-30-45_UTC_a1b2c3d_\d{3}-[0-9a-f]{4}$') "Template backup naming convention: $tName"
Assert-True ($fName -match '^THE-UNIVERSITY-ERP_FULL_2026-12-16_01-30-45_UTC_a1b2c3d_\d{3}-[0-9a-f]{4}$') "Full backup naming convention: $fName"

# 2. Secret redaction
$rawLog = "Connecting to postgresql://admin:SuperSecretPass@127.0.0.1:5432/db with BETTER_AUTH_SECRET=abc123456"
$redacted = Protect-LogText $rawLog
Assert-True ($redacted -notmatch "SuperSecretPass" -and $redacted -notmatch "abc123456") "Log sanitizer redacts DB credentials and secrets"

# 3. Path traversal & recursive checks
Assert-True (Test-UnsafeArchiveEntryPath "../outside.txt") "Rejects ../ path traversal"
Assert-True (Test-UnsafeArchiveEntryPath "/etc/passwd") "Rejects rooted Unix path"
Assert-True (Test-UnsafeArchiveEntryPath "C:\Windows\System32\cmd.exe") "Rejects drive-letter Windows path"
Assert-True (-not (Test-UnsafeArchiveEntryPath "source/apps/api/src/main.ts")) "Allows safe relative archive path"
Assert-True (Test-PathInside -ParentPath $repoRoot -ChildPath (Join-Path $repoRoot "backups")) "Detects destination inside repository root"

# 4. Recursive backup rejection via BACKUP.ps1
$pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue)?.Source
if (-not $pwsh) { $pwsh = (Get-Command powershell).Source }
$insideDest = Join-Path $repoRoot "Backup and Restore\staging\recursive-test"
$recRes = Invoke-ProcessClean -FilePath $pwsh -Arguments @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $backupDir "BACKUP.ps1"),
    "-Mode", "Template", "-Destination", $insideDest, "-UnencryptedTemplate", "-NonInteractive", "-NoPause"
)
Assert-True ($recRes.ExitCode -eq 3) "BACKUP.ps1 blocks recursive backup inside repository (exit code $($recRes.ExitCode))"

# 5. End-to-end Master Template Backup & Clean-Directory Restore (with spaces in path)
$testWork = Join-Path ([System.IO.Path]::GetTempPath()) ("University ERP Test Space " + [guid]::NewGuid().ToString("N").Substring(0, 6))
$testBackupDest = Join-Path $testWork "External Drive Sim"
$testRestoreDest = Join-Path $testWork "Restored Template"
New-Item -ItemType Directory -Path $testBackupDest -Force | Out-Null

try {
    $bRes = Invoke-ProcessClean -FilePath $pwsh -Arguments @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $backupDir "BACKUP.ps1"),
        "-Mode", "Template", "-Destination", $testBackupDest, "-UnencryptedTemplate", "-NonInteractive", "-NoPause"
    ) -TimeoutMs 600000
    Assert-True ($bRes.ExitCode -in @(0, 1)) "Master Template BACKUP.ps1 succeeded (exit code $($bRes.ExitCode))"

    $archive = Get-ChildItem -Path $testBackupDest -File | Where-Object { $_.Extension -in @(".7z", ".zip") -and $_.Name -notlike "*.partial.*" } | Select-Object -First 1
    Assert-True ($null -ne $archive) "Verified archive file created: $($archive.Name)"
    Assert-True (Test-Path "$($archive.FullName).sha256") "Companion .sha256 file created"
    Assert-True (Test-Path (Join-Path $testBackupDest ($archive.BaseName + ".summary.txt"))) "Companion .summary.txt file created"

    # Dry-run restore
    $dryRes = Invoke-ProcessClean -FilePath $pwsh -Arguments @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $backupDir "RESTORE.ps1"),
        "-ArchivePath", $archive.FullName, "-DryRun", "-NonInteractive", "-NoPause"
    ) -TimeoutMs 300000
    Assert-True ($dryRes.ExitCode -eq 0) "RESTORE.ps1 -DryRun succeeded"

    # Clean-directory restore
    $rRes = Invoke-ProcessClean -FilePath $pwsh -Arguments @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $backupDir "RESTORE.ps1"),
        "-ArchivePath", $archive.FullName, "-Destination", $testRestoreDest, "-NonInteractive", "-NoPause"
    ) -TimeoutMs 600000
    Assert-True ($rRes.ExitCode -in @(0, 1)) "RESTORE.ps1 clean-directory restore succeeded (exit code $($rRes.ExitCode))"
    Assert-True (Test-Path (Join-Path $testRestoreDest "package.json")) "Restored package.json exists"
    Assert-True (Test-Path (Join-Path $testRestoreDest "packages\database\migrations\0022_gorgeous_whizzer.sql")) "Restored Drizzle migrations exist"
    Assert-True (-not (Test-Path (Join-Path $testRestoreDest ".env"))) "Template restore excluded .env secrets"
    Assert-True (-not (Test-Path (Join-Path $testRestoreDest "node_modules"))) "Template restore excluded node_modules"

    # Corrupted checksum detection
    $corruptArchive = Join-Path $testWork "corrupt$($archive.Extension)"
    Copy-Item -Path $archive.FullName -Destination $corruptArchive -Force
    Set-Content -Path "${corruptArchive}.sha256" -Value ("0" * 64 + " *corrupt$($archive.Extension)") -Encoding ASCII
    $cRes = Invoke-ProcessClean -FilePath $pwsh -Arguments @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $backupDir "RESTORE.ps1"),
        "-ArchivePath", $corruptArchive, "-DryRun", "-NonInteractive", "-NoPause"
    ) -TimeoutMs 120000
    Assert-True ($cRes.ExitCode -eq 5) "RESTORE.ps1 detects and rejects SHA-256 checksum mismatch"
} finally {
    if (Test-Path $testWork) {
        Remove-Item -Path $testWork -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
Write-Host "Summary: $passed passed, $failed failed." -ForegroundColor $(if ($failed -eq 0) { "Green" } else { "Red" })
if ($failed -gt 0) { exit 1 } else { exit 0 }
