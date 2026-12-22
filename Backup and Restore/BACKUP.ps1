[CmdletBinding()]
param(
    [ValidateSet("Template", "Full")]
    [string]$Mode = "",
    [string]$Destination = "",
    [switch]$NonInteractive,
    [string]$EncryptionPasswordEnvVar = "GREAT_ERP_BACKUP_PASSWORD",
    [switch]$UnencryptedTemplate,
    [switch]$IncludeSchemaOnly,
    [switch]$SkipGitBundle,
    [string]$LogDir = "",
    [switch]$NoPause
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "lib\Common.ps1")
. (Join-Path $PSScriptRoot "lib\Archive.ps1")
. (Join-Path $PSScriptRoot "lib\Postgres.ps1")

$startTime = Get-Date
$utcNow = $startTime.ToUniversalTime()
$repoRoot = Get-RepoRoot -StartPath $PSScriptRoot
$cfg = Get-FrameworkConfig -RepoRoot $repoRoot
$null = Initialize-Log -RepoRoot $repoRoot -ScriptName "BACKUP" -CustomLogDir $LogDir

$stagingDir = $null
$partialArchive = $null
$finalArchive = ""
$exitCode = $script:EXIT_BACKUP_FAILED
$statusText = "FAILED"

function Test-SensitivePatterns {
    param([string]$RootPath, [string[]]$ExcludeDirs)
    $hits = New-Object System.Collections.Generic.List[string]
    $patterns = @(
        @{ Name = "Private Key"; Regex = '-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----' },
        @{ Name = "Non-template BETTER_AUTH_SECRET"; Regex = 'BETTER_AUTH_SECRET\s*=\s*[A-Za-z0-9+/=_-]{24,}' }
    )
    $files = Get-ChildItem -Path $RootPath -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
        $full = $_.FullName
        $skip = $false
        foreach ($d in $ExcludeDirs) {
            if ($full -like "*\$d\*" -or $full -like "*/$d/*") { $skip = $true; break }
        }
        -not $skip -and $_.Length -lt 1048576 -and $_.Extension -notin @(".png", ".jpg", ".woff2", ".ico", ".svg", ".dump", ".7z", ".zip")
    }
    foreach ($f in $files) {
        if ($f.Name -eq ".env" -or $f.Name -like ".env.*" -and $f.Name -ne ".env.example") { continue }
        $content = Get-Content -Path $f.FullName -Raw -ErrorAction SilentlyContinue
        if (-not $content) { continue }
        foreach ($p in $patterns) {
            if ($content -match $p.Regex) {
                $rel = $f.FullName.Substring($RootPath.Length).TrimStart('\', '/')
                $hits.Add("$($p.Name) in $rel")
            }
        }
    }
    return $hits.ToArray()
}

function Copy-FilteredTree {
    param(
        [string]$SourceRoot,
        [string]$TargetRoot,
        [string[]]$ExcludedDirs,
        [string[]]$ExcludedFilePatterns,
        [string[]]$ExcludedEnvFiles
    )
    $normalizedExcludes = $ExcludedDirs | ForEach-Object { $_.Replace('/', '\').Trim('\') }
    $allFiles = Get-ChildItem -Path $SourceRoot -Recurse -File -Force -ErrorAction SilentlyContinue
    $copiedCount = 0
    foreach ($file in $allFiles) {
        $rel = $file.FullName.Substring($SourceRoot.Length).TrimStart('\', '/')
        $relWin = $rel.Replace('/', '\')

        $skipDir = $false
        foreach ($ex in $normalizedExcludes) {
            if ($relWin -eq $ex -or $relWin.StartsWith("$ex\") -or $relWin -like "*\$ex\*") {
                $skipDir = $true
                break
            }
        }
        if ($skipDir) { continue }

        if ($ExcludedEnvFiles -contains $file.Name) { continue }
        if ($file.Name -like "*.local" -or ($file.Name -like ".env.*" -and $file.Name -ne ".env.example")) { continue }

        $skipPattern = $false
        foreach ($pat in $ExcludedFilePatterns) {
            if ($file.Name -like $pat) { $skipPattern = $true; break }
        }
        if ($skipPattern) { continue }

        $destFile = Join-Path $TargetRoot $relWin
        $destParent = Split-Path -Path $destFile -Parent
        if (-not (Test-Path $destParent)) {
            New-Item -ItemType Directory -Path $destParent -Force | Out-Null
        }
        Copy-Item -Path $file.FullName -Destination $destFile -Force
        $copiedCount++
    }
    return $copiedCount
}

try {
    Write-Banner -Title "OFFLINE BACKUP UTILITY" -Version $cfg.formatVersion -StartTime $startTime

    # --- Step 1: Mode & Destination Selection ---
    Write-Step -Current 1 -Total 6 -Title "Selecting backup mode and destination"

    if ([string]::IsNullOrWhiteSpace($Mode)) {
        if ($NonInteractive) {
            $Mode = "Template"
        } else {
            Write-Host "  Choose a backup mode:" -ForegroundColor White
            Write-Host "    [1] Mode A - Master Template Backup (Default)" -ForegroundColor Green
            Write-Host "        Clean ERP code, schemas & migrations for a new university." -ForegroundColor Gray
            Write-Host "        Excludes users, operational data, uploads & secrets." -ForegroundColor Gray
            Write-Host "    [2] Mode B - Full Recovery Backup" -ForegroundColor Yellow
            Write-Host "        Complete disaster-recovery snapshot: code + PostgreSQL DB + files + .env." -ForegroundColor Gray
            Write-Host "        Requires encryption password." -ForegroundColor Gray
            Write-Host ""
            $mChoice = Read-Choice -Prompt "Select mode (1 or 2)" -ValidChoices @("1", "2") -Default "1"
            $Mode = if ($mChoice -eq "2") { "Full" } else { "Template" }
        }
    }
    Write-Info "Selected Mode: $Mode" -Step "MODE"

    if ($Mode -eq "Full" -and -not $NonInteractive) {
        Write-Warn "Mode B (Full Recovery Backup) includes sensitive user records, database contents, and .env secrets." -Step "MODE"
        if (-not (Confirm-YesNo -Prompt "Confirm you want to create an encrypted Full Recovery Backup?" -DefaultYes $false)) {
            $statusText = "CANCELLED"
            $exitCode = $script:EXIT_CANCELLED
            Show-SummaryAndPause -Status $statusText -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
            exit $exitCode
        }
    }

    if ([string]::IsNullOrWhiteSpace($Destination)) {
        if ($NonInteractive) {
            Write-Err "Destination parameter is required in -NonInteractive mode." -Remediation "Pass -Destination <path>" -Step "DEST"
            $exitCode = $script:EXIT_VALIDATION_FAILED
            Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause
            exit $exitCode
        }
        $drives = @(Get-AvailableBackupDrives)
        if ($drives.Count -gt 0) {
            Write-Host ""
            Write-Host "  Detected storage drives:" -ForegroundColor White
            for ($i = 0; $i -lt $drives.Count; $i++) {
                $d = $drives[$i]
                $tag = if ($d.IsRemovable) { "[EXTERNAL]" } else { "[LOCAL]" }
                Write-Host ("    [{0}] {1} ({2}) {3} - {4} GB free -> {5}" -f ($i + 1), $d.DriveLetter, $d.Label, $tag, $d.FreeGB, $d.SuggestedDir) -ForegroundColor Gray
            }
            Write-Host "    [M] Enter a custom folder path manually" -ForegroundColor Gray
            Write-Host ""
            $valid = @("M", "m") + (1..$drives.Count | ForEach-Object { "$_" })
            $dChoice = Read-Choice -Prompt "Select destination" -ValidChoices $valid -Default "1"
            if ($dChoice -in @("M", "m")) {
                $Destination = (Read-Host "Enter full destination folder path").Trim()
            } else {
                $Destination = $drives[[int]$dChoice - 1].SuggestedDir
            }
        } else {
            $Destination = (Read-Host "Enter full destination folder path").Trim()
        }
    }

    if ([string]::IsNullOrWhiteSpace($Destination)) {
        throw "Backup destination path cannot be empty."
    }

    # --- Step 2: Preflight Validation ---
    Write-Step -Current 2 -Total 6 -Title "Running preflight validation"

    if ($PSVersionTable.PSVersion.Major -lt 5) {
        throw "PowerShell 5.1 or PowerShell 7+ is required."
    }
    Write-Ok "PowerShell $($PSVersionTable.PSVersion) detected." -Step "PREFLIGHT"

    $destFull = [System.IO.Path]::GetFullPath($Destination)
    if ((Test-PathInside -ParentPath $repoRoot -ChildPath $destFull) -or ($destFull.TrimEnd('\') -ieq $repoRoot.TrimEnd('\'))) {
        Write-Err "Backup destination '$destFull' is inside the repository directory." -Remediation "Choose an external drive or a folder outside '$repoRoot' to prevent recursive backups." -Step "PREFLIGHT"
        $exitCode = $script:EXIT_VALIDATION_FAILED
        Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
        exit $exitCode
    }

    if (-not (Test-Path $destFull)) {
        New-Item -ItemType Directory -Path $destFull -Force | Out-Null
    }
    $probeFile = Join-Path $destFull ".great-erp-write-test-$($script:OperationId).tmp"
    try {
        Set-Content -Path $probeFile -Value "ok" -Encoding ASCII
        Remove-Item -Path $probeFile -Force
        Write-Ok "Destination is writable: $destFull" -Step "PREFLIGHT"
    } catch {
        Write-Err "Cannot write to destination '$destFull'." -Remediation "Verify the drive is connected, not read-only, and you have write permissions." -Step "PREFLIGHT"
        $exitCode = $script:EXIT_VALIDATION_FAILED
        Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
        exit $exitCode
    }

    $destRoot = [System.IO.Path]::GetPathRoot($destFull)
    $driveLetter = $destRoot.TrimEnd('\')
    $disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='$driveLetter'" -ErrorAction SilentlyContinue
    if ($disk) {
        $minMb = if ($Mode -eq "Full") { [int]$cfg.minimumFreeSpaceMb.full } else { [int]$cfg.minimumFreeSpaceMb.template }
        $freeMb = [math]::Floor($disk.FreeSpace / 1MB)
        if ($freeMb -lt $minMb) {
            Write-Err "Insufficient disk space on $driveLetter ($freeMb MB free, $minMb MB required)." -Remediation "Free up space on $driveLetter or choose another drive." -Step "PREFLIGHT"
            $exitCode = $script:EXIT_VALIDATION_FAILED
            Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
            exit $exitCode
        }
        Write-Ok "Available disk space on $driveLetter : $freeMb MB." -Step "PREFLIGHT"
    }

    $existingPartial = Get-ChildItem -Path $destFull -Filter "*.partial.*" -ErrorAction SilentlyContinue
    if ($existingPartial) {
        Write-Warn "Found $($existingPartial.Count) incomplete .partial archive(s) in destination from an earlier interrupted run." -Step "PREFLIGHT"
    }

    $sevenZip = Find-SevenZip
    $gitCmd = Get-Command "git.exe" -ErrorAction SilentlyContinue
    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    $pnpmCmd = Get-Command "pnpm.cmd" -ErrorAction SilentlyContinue
    if (-not $pnpmCmd) { $pnpmCmd = Get-Command "pnpm" -ErrorAction SilentlyContinue }
    $psqlPath = Find-PostgresTool -ToolName "psql"
    $pgDumpPath = Find-PostgresTool -ToolName "pg_dump"

    $nodeVersion = if ($nodeCmd) { (& $nodeCmd.Source -v 2>$null) } else { "not-found" }
    $pnpmVersion = if ($pnpmCmd) { (& $pnpmCmd.Source -v 2>$null) } else { "not-found" }
    $pgClientVersion = if ($pgDumpPath) { (& $pgDumpPath --version 2>$null) } else { "not-found" }
    $pgServerVersion = "not-applicable"

    # Encryption setup
    $encryptPassword = ""
    $useEncryption = $false
    if ($Mode -eq "Full") {
        $useEncryption = $true
        if (-not $sevenZip) {
            Write-Err "7-Zip (7z.exe) is required for encrypted Full Recovery Backups." -Remediation "Install 7-Zip from https://www.7-zip.org/ and retry." -Step "PREFLIGHT"
            $exitCode = $script:EXIT_VALIDATION_FAILED
            Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
            exit $exitCode
        }
        if ($NonInteractive) {
            $envVal = [Environment]::GetEnvironmentVariable($EncryptionPasswordEnvVar)
            if ([string]::IsNullOrWhiteSpace($envVal) -or $envVal.Length -lt 12) {
                Write-Err "Encryption password env var '$EncryptionPasswordEnvVar' is missing or shorter than 12 characters." -Remediation "Set $EncryptionPasswordEnvVar in the environment before running unattended Full Backup." -Step "PREFLIGHT"
                $exitCode = $script:EXIT_VALIDATION_FAILED
                Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause
                exit $exitCode
            }
            $encryptPassword = $envVal
        } else {
            Write-Host ""
            Write-Host "  Full Recovery Backups are always encrypted with AES-256." -ForegroundColor Cyan
            Write-Host "  IMPORTANT: Store this password safely. Lost passwords cannot be recovered." -ForegroundColor Yellow
            $encryptPassword = Read-PlainSecret -Prompt "Enter backup encryption password (min 12 chars)" -MinLength 12 -Confirm $true
        }
        Write-Ok "AES-256 encryption configured via 7-Zip." -Step "PREFLIGHT"
    } else {
        if (-not $UnencryptedTemplate -and -not $NonInteractive -and $sevenZip) {
            if (Confirm-YesNo -Prompt "Encrypt this Master Template Backup with a password? (Optional)" -DefaultYes $false) {
                $useEncryption = $true
                $encryptPassword = Read-PlainSecret -Prompt "Enter backup encryption password (min 8 chars)" -MinLength 8 -Confirm $true
            }
        } elseif (-not $UnencryptedTemplate -and $NonInteractive) {
            $envVal = [Environment]::GetEnvironmentVariable($EncryptionPasswordEnvVar)
            if (-not [string]::IsNullOrWhiteSpace($envVal)) {
                if (-not $sevenZip) {
                    throw "7-Zip is required when $EncryptionPasswordEnvVar is set."
                }
                $useEncryption = $true
                $encryptPassword = $envVal
            }
        }
    }

    # Check PostgreSQL for Full mode or optional Schema-Only
    $envMap = Read-DotEnvFile -EnvPath (Join-Path $repoRoot ".env")
    $dbUrl = if ($envMap.ContainsKey("DATABASE_URL")) { $envMap["DATABASE_URL"] } else { $env:DATABASE_URL }
    $dbInfo = $null
    $migrationInfo = Get-RepoMigrationFingerprint -RepoRoot $repoRoot

    if ($Mode -eq "Full" -or $IncludeSchemaOnly) {
        if (-not $pgDumpPath -or -not $psqlPath) {
            Write-Err "PostgreSQL client utilities (pg_dump, psql) were not found." -Remediation "Install PostgreSQL 17+ or add its bin folder to PATH." -Step "PREFLIGHT"
            $exitCode = $script:EXIT_VALIDATION_FAILED
            Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
            exit $exitCode
        }
        if ([string]::IsNullOrWhiteSpace($dbUrl)) {
            Write-Err "DATABASE_URL is not configured in .env or environment." -Remediation "Configure .env with a valid PostgreSQL DATABASE_URL." -Step "PREFLIGHT"
            $exitCode = $script:EXIT_VALIDATION_FAILED
            Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
            exit $exitCode
        }
        $dbInfo = ConvertFrom-DatabaseUrl -DatabaseUrl $dbUrl
        if (-not (Test-PostgresReady -PsqlPath $psqlPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password)) {
            Write-Err "Unable to connect to PostgreSQL database '$($dbInfo.Database)' on $($dbInfo.Host):$($dbInfo.Port)." -Remediation "Ensure the PostgreSQL service is running and .env credentials are valid." -Step "PREFLIGHT"
            $exitCode = $script:EXIT_VALIDATION_FAILED
            Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
            exit $exitCode
        }
        $pgServerVersion = Get-PostgresServerVersion -PsqlPath $psqlPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password
        Write-Ok "Connected to PostgreSQL ($pgServerVersion)." -Step "PREFLIGHT"

        $dbMigCount = Get-DatabaseMigrationCount -PsqlPath $psqlPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password
        if ($dbMigCount -ge 0 -and $dbMigCount -ne $migrationInfo.Count) {
            Write-Warn "Potential schema drift: repository has $($migrationInfo.Count) migrations, database has $dbMigCount applied." -Step "PREFLIGHT"
        }
    }

    # --- Step 3: Git & Secret Inspection ---
    Write-Step -Current 3 -Total 6 -Title "Inspecting Git state and sensitive configuration risks"
    $gitBranch = "unknown"
    $gitCommit = "nogit"
    $gitDirty = "unknown"
    if ($gitCmd -and (Test-Path (Join-Path $repoRoot ".git"))) {
        $gitBranch = ((& $gitCmd.Source -C $repoRoot rev-parse --abbrev-ref HEAD 2>$null) | Out-String).Trim()
        $gitCommit = ((& $gitCmd.Source -C $repoRoot rev-parse --short HEAD 2>$null) | Out-String).Trim()
        $statusOut = ((& $gitCmd.Source -C $repoRoot status --porcelain 2>$null) | Out-String).Trim()
        $gitDirty = if ([string]::IsNullOrWhiteSpace($statusOut)) { "clean" } else { "dirty" }
        Write-Info "Git: branch=$gitBranch commit=$gitCommit workingTree=$gitDirty" -Step "GIT"
    } else {
        Write-Warn "Git repository metadata not available; continuing without Git history bundle." -Step "GIT"
    }

    $secretHits = @(Test-SensitivePatterns -RootPath $repoRoot -ExcludeDirs @($cfg.excludedDirectories))
    if ($secretHits.Count -gt 0) {
        Write-Warn "Potential sensitive pattern(s) detected in source tree: $($secretHits -join '; ')" -Step "SECURITY"
        if ($Mode -eq "Template" -and -not $useEncryption) {
            Write-Warn "Consider removing secrets from source files or encrypting the backup." -Step "SECURITY"
        }
    } else {
        Write-Ok "No hardcoded secrets detected in source tree scan." -Step "SECURITY"
    }

    # --- Step 4: Staging & Collection ---
    Write-Step -Current 4 -Total 6 -Title "Collecting files and database artifacts"

    $backupBaseName = New-BackupName -BackupType ($Mode.ToUpperInvariant()) -UtcNow $utcNow -GitRef $gitCommit -DestinationDir $destFull
    $stagingDir = Join-Path ([System.IO.Path]::GetTempPath()) "great-erp-stage-$($script:OperationId)"
    New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null

    $sourceStage = Join-Path $stagingDir "source"
    New-Item -ItemType Directory -Path $sourceStage -Force | Out-Null

    Write-Info "Copying ERP source code and assets (excluding node_modules, dist, .env, caches)..." -Step "STAGE"
    $copiedFiles = Copy-FilteredTree `
        -SourceRoot $repoRoot `
        -TargetRoot $sourceStage `
        -ExcludedDirs @($cfg.excludedDirectories) `
        -ExcludedFilePatterns @($cfg.excludedFilePatterns) `
        -ExcludedEnvFiles @($cfg.excludedEnvFiles)
    Write-Ok "Staged $copiedFiles repository files." -Step "STAGE"

    $includedList = New-Object System.Collections.Generic.List[string]
    $excludedList = New-Object System.Collections.Generic.List[string]
    $includedList.Add("Application source code (apps/web, apps/api, packages/*)")
    $includedList.Add("Drizzle schemas, migrations, and metadata")
    $includedList.Add("Package manifests, lockfile, and .env.example")
    $includedList.Add("Offline Backup and Restore framework and documentation")

    if ($Mode -eq "Template") {
        $excludedList.Add("User accounts, SuperAdmin credentials, and sessions")
        $excludedList.Add("Student, faculty, staff, executive, and parent records")
        $excludedList.Add("Operational data, audit logs, and uploaded files")
        $excludedList.Add("Local .env secrets, node_modules, and build caches")
    } else {
        $excludedList.Add("node_modules, build caches, and temporary test artifacts")
    }

    if (-not $SkipGitBundle -and $gitCmd -and (Test-Path (Join-Path $repoRoot ".git"))) {
        $gitDir = Join-Path $stagingDir "git-history"
        New-Item -ItemType Directory -Path $gitDir -Force | Out-Null
        $bundlePath = Join-Path $gitDir "repo.bundle"
        $bRes = Invoke-ProcessClean -FilePath $gitCmd.Source -Arguments @("-C", $repoRoot, "bundle", "create", $bundlePath, "--all")
        if ($bRes.ExitCode -eq 0) {
            $includedList.Add("Recoverable Git history bundle (git-history/repo.bundle)")
            Write-Ok "Created Git history bundle." -Step "GIT"
        } else {
            Write-Warn "Git bundle creation skipped: $($bRes.StdErr.Trim())" -Step "GIT"
        }
    }

    $dbExportType = "none"
    if ($Mode -eq "Template" -and $IncludeSchemaOnly -and $dbInfo) {
        $dbDir = Join-Path $stagingDir "database"
        New-Item -ItemType Directory -Path $dbDir -Force | Out-Null
        $schemaPath = Join-Path $dbDir "schema-only.sql"
        Export-SchemaOnlySql -PgDumpPath $pgDumpPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password -OutputPath $schemaPath
        $dbExportType = "schema-only-reference"
        $includedList.Add("PostgreSQL schema-only inspection SQL (non-authoritative; Drizzle migrations remain canonical)")
        Write-Ok "Exported schema-only SQL reference." -Step "DB"
    } elseif ($Mode -eq "Full" -and $dbInfo) {
        $dbDir = Join-Path $stagingDir "database"
        New-Item -ItemType Directory -Path $dbDir -Force | Out-Null
        $dumpPath = Join-Path $dbDir "erp-full.dump"
        Write-Info "Exporting PostgreSQL database '$($dbInfo.Database)' (custom format)..." -Step "DB"
        Export-FullDatabaseCustom -PgDumpPath $pgDumpPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password -OutputPath $dumpPath
        $dbExportType = "pg_dump-custom"
        $includedList.Add("Full PostgreSQL database dump (database/erp-full.dump)")
        Write-Ok "Exported PostgreSQL custom dump." -Step "DB"

        # Persistent local storage/uploads if present
        $persistentRoot = Join-Path $stagingDir "persistent-files"
        foreach ($pDirName in $cfg.persistentDataDirectories) {
            $candidate = Join-Path $repoRoot $pDirName
            if (Test-Path $candidate) {
                $targetP = Join-Path $persistentRoot $pDirName
                Copy-Item -Path $candidate -Destination $targetP -Recurse -Force
                $includedList.Add("Persistent files ($pDirName)")
                Write-Ok "Collected persistent directory: $pDirName" -Step "FILES"
            }
        }

        # Encrypted environment secrets
        $secretsDir = Join-Path $stagingDir "secrets"
        New-Item -ItemType Directory -Path $secretsDir -Force | Out-Null
        foreach ($envFileName in @(".env", ".env.production", ".env.local")) {
            $envCandidate = Join-Path $repoRoot $envFileName
            if (Test-Path $envCandidate) {
                Copy-Item -Path $envCandidate -Destination (Join-Path $secretsDir $envFileName) -Force
            }
        }
        $includedList.Add("Encrypted environment configuration (secrets/.env)")
        Write-Ok "Staged environment configuration inside encrypted payload." -Step "SECRETS"
    }

    # --- Step 5: Manifest & Packaging ---
    Write-Step -Current 5 -Total 6 -Title "Generating manifest, checksums, and archive"

    $inventory = @(New-FileInventory -RootDir $stagingDir)
    $ext = if ($useEncryption -or $sevenZip) { ".7z" } else { ".zip" }
    $encMethod = if ($useEncryption) { "7z-AES256-mhe" } else { "none" }
    $prereqs = @(
        "Windows 10/11 or Windows Server 2022+",
        "PowerShell 5.1 or 7+",
        "Node.js 24 LTS",
        "pnpm 12.28.0",
        "PostgreSQL 17+ (server & client tools)",
        $(if ($ext -eq ".7z") { "7-Zip (7z.exe)" } else { "ZIP-compatible extractor" })
    )

    $finalStatus = if ($script:WarningList.Count -gt 0) { "SUCCESS WITH WARNINGS" } else { "SUCCESS" }
    $manifest = New-BackupManifest `
        -FormatVersion $cfg.formatVersion `
        -BackupId $backupBaseName `
        -BackupType $Mode.ToUpperInvariant() `
        -ProductName $cfg.productName `
        -AppVersion "0.1.0" `
        -CreatedUtc $utcNow `
        -GitBranch $gitBranch `
        -GitCommit $gitCommit `
        -GitDirty $gitDirty `
        -NodeVersion $nodeVersion `
        -PnpmVersion $pnpmVersion `
        -PgServerVersion $pgServerVersion `
        -PgClientVersion $pgClientVersion `
        -MigrationFingerprint $migrationInfo.Fingerprint `
        -DatabaseExportType $dbExportType `
        -IncludedComponents $includedList.ToArray() `
        -ExcludedComponents $excludedList.ToArray() `
        -Inventory $inventory `
        -Prerequisites $prereqs `
        -Encrypted $useEncryption `
        -EncryptionMethod $encMethod `
        -VerificationStatus "VERIFIED" `
        -Warnings $script:WarningList.ToArray() `
        -CompletionStatus $finalStatus

    $manifestPath = Join-Path $stagingDir "manifest.json"
    $manifest | ConvertTo-Json -Depth 8 | Set-Content -Path $manifestPath -Encoding UTF8
    Write-ManifestSummary -Manifest $manifest -OutputPath (Join-Path $stagingDir "MANIFEST_SUMMARY.txt")

    $partialArchive = Join-Path $destFull "${backupBaseName}.partial${ext}"
    $finalArchive = Join-Path $destFull "${backupBaseName}${ext}"
    if (Test-Path $finalArchive) {
        throw "Destination archive already exists: $finalArchive"
    }

    Write-Info "Creating archive..." -Step "ARCHIVE"
    Invoke-CreateArchive -SourceDir $stagingDir -OutputArchivePath $partialArchive -SevenZipPath $sevenZip -Password $encryptPassword

    # --- Step 6: Verification & Finalization ---
    Write-Step -Current 6 -Total 6 -Title "Verifying archive integrity and finalizing"
    [void](Test-ArchiveSafetyAndIntegrity -ArchivePath $partialArchive -SevenZipPath $sevenZip -Password $encryptPassword)

    $archiveHash = Get-FileSha256 -Path $partialArchive
    Move-Item -Path $partialArchive -Destination $finalArchive -Force
    $partialArchive = $null

    $shaFile = "${finalArchive}.sha256"
    Set-Content -Path $shaFile -Value "$archiveHash *$(Split-Path -Path $finalArchive -Leaf)" -Encoding ASCII

    # Write companion readable summary & manifest outside encrypted archive only for Template, or summary-only for both
    Write-ManifestSummary -Manifest $manifest -OutputPath (Join-Path $destFull "${backupBaseName}.summary.txt")

    Write-Ok "Verified archive finalized: $finalArchive" -Step "VERIFY"
    Write-Ok "SHA-256 checksum file written: $shaFile" -Step "VERIFY"

    $statusText = $finalStatus
    $exitCode = if ($finalStatus -eq "SUCCESS WITH WARNINGS") { $script:EXIT_SUCCESS_WITH_WARNINGS } else { $script:EXIT_SUCCESS }
} catch {
    Write-Err $_.Exception.Message -Remediation "Review the log file for details and resolve the reported issue before retrying." -Step "FATAL"
    $statusText = "FAILED"
    $exitCode = $script:EXIT_BACKUP_FAILED
} finally {
    if ($partialArchive -and (Test-Path $partialArchive)) {
        Remove-Item -Path $partialArchive -Force -ErrorAction SilentlyContinue
    }
    if ($stagingDir -and (Test-Path $stagingDir)) {
        Remove-Item -Path $stagingDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Show-SummaryAndPause -Status $statusText -StartTime $startTime -Destination $finalArchive -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
    exit $exitCode
}
