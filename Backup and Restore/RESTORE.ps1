[CmdletBinding()]
param(
    [string]$ArchivePath = "",
    [string]$Destination = "",
    [string]$TargetDatabaseUrl = "",
    [string]$PgAdminUser = "postgres",
    [string]$PgAdminPasswordEnvVar = "GREAT_ERP_PG_ADMIN_PASSWORD",
    [string]$EncryptionPasswordEnvVar = "GREAT_ERP_BACKUP_PASSWORD",
    [switch]$DryRun,
    [switch]$NonInteractive,
    [switch]$AllowOverwrite,
    [switch]$AllowRemoteOrProduction,
    [string]$LogDir = "",
    [switch]$NoPause
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "lib\Common.ps1")
. (Join-Path $PSScriptRoot "lib\Archive.ps1")
. (Join-Path $PSScriptRoot "lib\Postgres.ps1")

$startTime = Get-Date
$repoRoot = Get-RepoRoot -StartPath $PSScriptRoot
$cfg = Get-FrameworkConfig -RepoRoot $repoRoot
$null = Initialize-Log -RepoRoot $repoRoot -ScriptName "RESTORE" -CustomLogDir $LogDir

$stageExtractDir = $null
$exitCode = $script:EXIT_RESTORE_FAILED
$statusText = "FAILED"

try {
    Write-Banner -Title "OFFLINE RESTORE UTILITY" -Version $cfg.formatVersion -StartTime $startTime

    # --- Step 1: Select Backup Archive ---
    Write-Step -Current 1 -Total 6 -Title "Selecting and validating backup archive"

    if ([string]::IsNullOrWhiteSpace($ArchivePath)) {
        if ($NonInteractive) {
            throw "ArchivePath is required in -NonInteractive mode."
        }
        $candidates = @()
        foreach ($d in @(Get-AvailableBackupDrives)) {
            if (Test-Path $d.SuggestedDir) {
                $candidates += Get-ChildItem -Path $d.SuggestedDir -File -ErrorAction SilentlyContinue | Where-Object {
                    ($_.Extension -in @(".7z", ".zip")) -and ($_.Name -notlike "*.partial.*")
                }
            }
        }
        if ($candidates.Count -gt 0) {
            Write-Host "  Found backup archives:" -ForegroundColor White
            for ($i = 0; $i -lt $candidates.Count; $i++) {
                $c = $candidates[$i]
                Write-Host ("    [{0}] {1} ({2} MB)" -f ($i + 1), $c.FullName, [math]::Round($c.Length / 1MB, 2)) -ForegroundColor Gray
            }
            Write-Host "    [M] Enter archive path manually" -ForegroundColor Gray
            $valid = @("M", "m") + (1..$candidates.Count | ForEach-Object { "$_" })
            $choice = Read-Choice -Prompt "Select archive" -ValidChoices $valid -Default "1"
            if ($choice -in @("M", "m")) {
                $ArchivePath = (Read-Host "Enter full path to .7z or .zip backup archive").Trim().Trim('"')
            } else {
                $ArchivePath = $candidates[[int]$choice - 1].FullName
            }
        } else {
            $ArchivePath = (Read-Host "Enter full path to .7z or .zip backup archive").Trim().Trim('"')
        }
    }

    if ([string]::IsNullOrWhiteSpace($ArchivePath) -or -not (Test-Path $ArchivePath)) {
        throw "Backup archive not found: '$ArchivePath'"
    }
    $archiveFull = [System.IO.Path]::GetFullPath($ArchivePath)
    if ($archiveFull -like "*.partial.*") {
        throw "Cannot restore from an incomplete .partial archive: '$archiveFull'"
    }

    $shaSidecar = "${archiveFull}.sha256"
    if (Test-Path $shaSidecar) {
        $expectedLine = (Get-Content -Path $shaSidecar -TotalCount 1 -Encoding ASCII).Trim()
        $expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
        $actualHash = Get-FileSha256 -Path $archiveFull
        if ($actualHash -ne $expectedHash) {
            throw "Outer archive SHA-256 mismatch! Expected $expectedHash, got $actualHash. The archive may be corrupted."
        }
        Write-Ok "Outer archive SHA-256 checksum verified." -Step "VERIFY"
    } else {
        Write-Warn "Companion .sha256 file not found next to archive; continuing with internal manifest checksum verification." -Step "VERIFY"
    }

    # --- Step 2: Decrypt & Verify Internal Integrity ---
    Write-Step -Current 2 -Total 6 -Title "Inspecting archive safety and manifest"

    $sevenZip = Find-SevenZip
    $ext = [System.IO.Path]::GetExtension($archiveFull).ToLowerInvariant()
    $password = ""

    if ($ext -eq ".7z") {
        if (-not $sevenZip) {
            throw "7-Zip (7z.exe) is required to open .7z archives."
        }
        $probe = Invoke-ProcessClean -FilePath $sevenZip -Arguments @("l", "-slt", "-p", $archiveFull) -TimeoutMs 30000
        if ($probe.ExitCode -ne 0) {
            if ($NonInteractive) {
                $password = [Environment]::GetEnvironmentVariable($EncryptionPasswordEnvVar)
                if ([string]::IsNullOrWhiteSpace($password)) {
                    throw "Archive is encrypted and '$EncryptionPasswordEnvVar' is not set."
                }
            } else {
                $password = Read-PlainSecret -Prompt "Enter backup decryption password" -MinLength 1
            }
        }
    }

    $stageExtractDir = Join-Path ([System.IO.Path]::GetTempPath()) "great-erp-restore-$($script:OperationId)"
    Expand-VerifiedArchive -ArchivePath $archiveFull -DestinationDir $stageExtractDir -SevenZipPath $sevenZip -Password $password
    Write-Ok "Archive path safety and compression integrity verified." -Step "VERIFY"

    $manifestPath = Join-Path $stageExtractDir "manifest.json"
    if (-not (Test-Path $manifestPath)) {
        throw "Backup manifest (manifest.json) is missing from archive."
    }
    $manifest = Get-Content -Path $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $manifest.formatVersion -or -not $manifest.backupType) {
        throw "Unsupported or corrupted manifest.json format."
    }

    # Verify per-file SHA-256 checksums
    $checked = 0
    foreach ($entry in $manifest.files) {
        if ($entry.path -eq "manifest.json" -or $entry.path -eq "MANIFEST_SUMMARY.txt") { continue }
        $fileOnDisk = Join-Path $stageExtractDir ($entry.path.Replace('/', '\'))
        if (-not (Test-Path $fileOnDisk)) {
            throw "Missing file listed in manifest: $($entry.path)"
        }
        $actual = Get-FileSha256 -Path $fileOnDisk
        if ($actual -ne $entry.sha256) {
            throw "Checksum mismatch for '$($entry.path)'! Expected $($entry.sha256), got $actual."
        }
        $checked++
    }
    Write-Ok "Verified SHA-256 checksums for $checked staged files." -Step "VERIFY"

    Write-Host ""
    Write-Host "  Backup Manifest Summary:" -ForegroundColor White
    Write-Host "    Backup ID    : $($manifest.backupId)" -ForegroundColor Gray
    Write-Host "    Backup Type  : $($manifest.backupType)" -ForegroundColor Cyan
    Write-Host "    Created UTC  : $($manifest.createdAtUtc)" -ForegroundColor Gray
    Write-Host "    Git Commit   : $($manifest.git.branch) @ $($manifest.git.commit) ($($manifest.git.status))" -ForegroundColor Gray
    Write-Host "    Migrations   : $($manifest.database.migrationFingerprint)" -ForegroundColor Gray
    Write-Host "    DB Export    : $($manifest.database.exportType)" -ForegroundColor Gray
    Write-Host "    Encrypted    : $($manifest.encryption.encrypted) ($($manifest.encryption.method))" -ForegroundColor Gray
    Write-Host ""

    if ($DryRun) {
        Write-Ok "Dry-run inspection completed successfully. No files or databases were modified." -Step "DRYRUN"
        $statusText = "SUCCESS"
        $exitCode = $script:EXIT_SUCCESS
        Show-SummaryAndPause -Status $statusText -StartTime $startTime -Destination "(Dry-Run Inspection)" -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
        exit $exitCode
    }

    # --- Step 3: Destination Selection ---
    Write-Step -Current 3 -Total 6 -Title "Selecting restoration destination"

    if ([string]::IsNullOrWhiteSpace($Destination)) {
        if ($NonInteractive) {
            throw "Destination is required in -NonInteractive mode."
        }
        $defaultDest = Join-Path (Split-Path -Path $repoRoot -Parent) ("The-Great-ERP-Restored-" + (Get-Date).ToString("yyyyMMdd-HHmmss"))
        $rawDest = Read-Host "Enter restoration directory [$defaultDest]"
        $Destination = if ([string]::IsNullOrWhiteSpace($rawDest)) { $defaultDest } else { $rawDest.Trim().Trim('"') }
    }
    $destFull = [System.IO.Path]::GetFullPath($Destination)

    if ((Test-Path $destFull) -and ((Get-ChildItem -Path $destFull -Force -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0)) {
        if (-not $AllowOverwrite) {
            throw "Destination directory '$destFull' already exists and is not empty. Choose a new directory or pass -AllowOverwrite."
        }
        if (-not $NonInteractive) {
            Write-Warn "Destination '$destFull' is not empty and files may be overwritten." -Step "DEST"
            if (-not (Confirm-YesNo -Prompt "Proceed with overwriting files in '$destFull'?" -DefaultYes $false)) {
                $statusText = "CANCELLED"
                $exitCode = $script:EXIT_CANCELLED
                Show-SummaryAndPause -Status $statusText -StartTime $startTime -ExitCode $exitCode -NoPause:$NoPause
                exit $exitCode
            }
        }
    }

    # --- Step 4: Restore Source Files ---
    Write-Step -Current 4 -Total 6 -Title "Restoring application source code and assets"

    if (-not $NonInteractive) {
        Write-Host "  Target Directory : $destFull" -ForegroundColor White
        if ($manifest.backupType -eq "FULL" -and $TargetDatabaseUrl) {
            Write-Host "  Target Database  : $(Protect-LogText $TargetDatabaseUrl)" -ForegroundColor White
        }
        if (-not (Confirm-YesNo -Prompt "Confirm restoration?" -DefaultYes $true)) {
            $statusText = "CANCELLED"
            $exitCode = $script:EXIT_CANCELLED
            Show-SummaryAndPause -Status $statusText -StartTime $startTime -ExitCode $exitCode -NoPause:$NoPause
            exit $exitCode
        }
    }

    $sourcePayload = Join-Path $stageExtractDir "source"
    if (-not (Test-Path $sourcePayload)) {
        throw "Source payload missing in backup archive."
    }
    if (-not (Test-Path $destFull)) {
        New-Item -ItemType Directory -Path $destFull -Force | Out-Null
    }
    Copy-Item -Path (Join-Path $sourcePayload "*") -Destination $destFull -Recurse -Force
    Write-Ok "Restored application source tree to $destFull." -Step "FILES"

    $bundlePath = Join-Path $stageExtractDir "git-history\repo.bundle"
    if (Test-Path $bundlePath) {
        $gitCmd = Get-Command "git.exe" -ErrorAction SilentlyContinue
        if ($gitCmd -and -not (Test-Path (Join-Path $destFull ".git"))) {
            $tmpClone = Join-Path ([System.IO.Path]::GetTempPath()) "great-erp-git-$($script:OperationId)"
            try {
                $cRes = Invoke-ProcessClean -FilePath $gitCmd.Source -Arguments @("clone", "--bare", $bundlePath, $tmpClone)
                if ($cRes.ExitCode -eq 0) {
                    Move-Item -Path $tmpClone -Destination (Join-Path $destFull ".git") -Force
                    $null = Invoke-ProcessClean -FilePath $gitCmd.Source -Arguments @("-C", $destFull, "config", "--bool", "core.bare", "false")
                    Write-Ok "Restored Git repository history from bundle." -Step "GIT"
                }
            } catch {
                Write-Warn "Could not unpack Git bundle automatically; bundle preserved if needed." -Step "GIT"
            } finally {
                if (Test-Path $tmpClone) { Remove-Item -Path $tmpClone -Recurse -Force -ErrorAction SilentlyContinue }
            }
        }
    }

    # --- Step 5: Mode-Specific Recovery ---
    if ($manifest.backupType -eq "FULL") {
        Write-Step -Current 5 -Total 6 -Title "Restoring database, persistent files, and configuration"

        $psqlPath = Find-PostgresTool -ToolName "psql"
        $pgRestorePath = Find-PostgresTool -ToolName "pg_restore"
        $pgDumpPath = Find-PostgresTool -ToolName "pg_dump"
        if (-not $psqlPath -or -not $pgRestorePath) {
            throw "PostgreSQL client utilities (psql, pg_restore) are required to restore a Full Recovery Backup."
        }

        # Restore persistent files if present
        $persistentSrc = Join-Path $stageExtractDir "persistent-files"
        if (Test-Path $persistentSrc) {
            foreach ($dir in (Get-ChildItem -Path $persistentSrc -Directory)) {
                Copy-Item -Path $dir.FullName -Destination $destFull -Recurse -Force
                Write-Ok "Restored persistent directory: $($dir.Name)" -Step "FILES"
            }
        }

        # Restore secrets/.env
        $secretsSrc = Join-Path $stageExtractDir "secrets\.env"
        if (Test-Path $secretsSrc) {
            Copy-Item -Path $secretsSrc -Destination (Join-Path $destFull ".env") -Force
            Write-Ok "Restored .env configuration." -Step "SECRETS"
        }

        $dumpFile = Join-Path $stageExtractDir "database\erp-full.dump"
        if (Test-Path $dumpFile) {
            if ([string]::IsNullOrWhiteSpace($TargetDatabaseUrl)) {
                if ($NonInteractive) {
                    throw "TargetDatabaseUrl is required for unattended Full database restore."
                }
                $defaultDbName = "great_erp_restored_" + (Get-Date).ToString("yyyyMMdd_HHmmss")
                $pgHost = Read-Host "Target PostgreSQL host [127.0.0.1]"
                if ([string]::IsNullOrWhiteSpace($pgHost)) { $pgHost = "127.0.0.1" }
                $pgPort = Read-Host "Target PostgreSQL port [5432]"
                if ([string]::IsNullOrWhiteSpace($pgPort)) { $pgPort = "5432" }
                $dbName = Read-Host "Target NEW database name [$defaultDbName]"
                if ([string]::IsNullOrWhiteSpace($dbName)) { $dbName = $defaultDbName }
                $dbUser = Read-Host "Database owner/admin username [$PgAdminUser]"
                if ([string]::IsNullOrWhiteSpace($dbUser)) { $dbUser = $PgAdminUser }
                $dbPass = Read-PlainSecret -Prompt "Password for PostgreSQL user '$dbUser'" -MinLength 1
                $TargetDatabaseUrl = "postgresql://${dbUser}:${dbPass}@${pgHost}:${pgPort}/${dbName}"
            }

            $dbInfo = ConvertFrom-DatabaseUrl -DatabaseUrl $TargetDatabaseUrl
            if ((Test-IsRemoteOrProductionTarget -DbHost $dbInfo.Host -DbName $dbInfo.Database) -and -not $AllowRemoteOrProduction) {
                throw "Target database '$($dbInfo.Database)' on '$($dbInfo.Host)' appears to be remote or production. Pass -AllowRemoteOrProduction to override."
            }

            # Check if target database exists
            $existsRes = Invoke-PgTool -ToolPath $psqlPath -Password $dbInfo.Password -Arguments @(
                "-h", $dbInfo.Host, "-p", "$($dbInfo.Port)", "-U", $dbInfo.Username, "-d", "postgres",
                "-tAc", "SELECT 1 FROM pg_database WHERE datname = '$($dbInfo.Database.Replace("'", "''"))';"
            )
            if ($existsRes.ExitCode -ne 0) {
                throw "Unable to connect to PostgreSQL server at $($dbInfo.Host):$($dbInfo.Port) as $($dbInfo.Username)."
            }

            if ($existsRes.StdOut.Trim() -eq "1") {
                if (-not $AllowOverwrite) {
                    throw "Target database '$($dbInfo.Database)' already exists. Default safety requires a new database name (or pass -AllowOverwrite)."
                }
                if (-not $NonInteractive) {
                    if (-not (Confirm-YesNo -Prompt "Target database '$($dbInfo.Database)' exists. Create pre-restore safety backup and restore into it?" -DefaultYes $false)) {
                        $statusText = "CANCELLED"
                        $exitCode = $script:EXIT_CANCELLED
                        Show-SummaryAndPause -Status $statusText -StartTime $startTime -ExitCode $exitCode -NoPause:$NoPause
                        exit $exitCode
                    }
                }
                if ($pgDumpPath) {
                    $preDump = Join-Path $destFull "pre-restore-safety-$($script:OperationId).dump"
                    Export-FullDatabaseCustom -PgDumpPath $pgDumpPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password -OutputPath $preDump
                    Write-Ok "Created pre-restore safety dump: $preDump" -Step "DB"
                }
            } else {
                $createRes = Invoke-PgTool -ToolPath $psqlPath -Password $dbInfo.Password -Arguments @(
                    "-h", $dbInfo.Host, "-p", "$($dbInfo.Port)", "-U", $dbInfo.Username, "-d", "postgres",
                    "-c", "CREATE DATABASE `"$($dbInfo.Database)`";"
                )
                if ($createRes.ExitCode -ne 0) {
                    throw "Failed to create target database '$($dbInfo.Database)': $(Protect-LogText $createRes.StdErr)"
                }
                Write-Ok "Created target database '$($dbInfo.Database)'." -Step "DB"
            }

            Write-Info "Restoring database dump into '$($dbInfo.Database)'..." -Step "DB"
            Restore-FullDatabaseCustom -PgRestorePath $pgRestorePath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password -DumpPath $dumpFile
            Write-Ok "Database dump restored." -Step "DB"

            # Invalidate restored transient sessions
            $sessRes = Invoke-PgTool -ToolPath $psqlPath -Password $dbInfo.Password -Arguments @(
                "-h", $dbInfo.Host, "-p", "$($dbInfo.Port)", "-U", $dbInfo.Username, "-d", $dbInfo.Database,
                "-c", "TRUNCATE TABLE auth_session;"
            )
            if ($sessRes.ExitCode -eq 0) {
                Write-Ok "Invalidated restored authentication sessions (users will sign in fresh)." -Step "SECURITY"
            } else {
                Write-Warn "Could not truncate auth_session; verify session state manually." -Step "SECURITY"
            }

            # Verify code vs DB migration compatibility
            $codeMig = Get-RepoMigrationFingerprint -RepoRoot $destFull
            $dbMigCount = Get-DatabaseMigrationCount -PsqlPath $psqlPath -DbHost $dbInfo.Host -Port $dbInfo.Port -Username $dbInfo.Username -Database $dbInfo.Database -Password $dbInfo.Password
            if ($dbMigCount -ge 0 -and $dbMigCount -ne $codeMig.Count) {
                Write-Warn "Migration count mismatch: restored code has $($codeMig.Count) migrations, restored DB has $dbMigCount. Run 'pnpm db:migrate' manually after reviewing." -Step "COMPAT"
            } else {
                Write-Ok "Restored code and database migration state match ($dbMigCount migrations)." -Step "COMPAT"
            }
        }
    } else {
        Write-Step -Current 5 -Total 6 -Title "Preparing Master Template for first-time setup"
        Write-Ok "Master Template restored without user accounts or mock operational data." -Step "TEMPLATE"
        Write-Info "Next step: Run '$destFull\Backup and Restore\SETUP.cmd' to install dependencies and initialize a fresh database." -Step "NEXT"
    }

    # --- Step 6: Completion ---
    Write-Step -Current 6 -Total 6 -Title "Restoration complete"
    $statusText = if ($script:WarningList.Count -gt 0) { "SUCCESS WITH WARNINGS" } else { "SUCCESS" }
    $exitCode = if ($statusText -eq "SUCCESS WITH WARNINGS") { $script:EXIT_SUCCESS_WITH_WARNINGS } else { $script:EXIT_SUCCESS }
} catch {
    Write-Err $_.Exception.Message -Remediation "Review the log file and RESTORE_GUIDE.md before retrying." -Step "FATAL"
    $statusText = "FAILED"
    $exitCode = $script:EXIT_RESTORE_FAILED
} finally {
    if ($stageExtractDir -and (Test-Path $stageExtractDir)) {
        Remove-Item -Path $stageExtractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Show-SummaryAndPause -Status $statusText -StartTime $startTime -Destination $Destination -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
    exit $exitCode
}
