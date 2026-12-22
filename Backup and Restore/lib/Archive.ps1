Set-StrictMode -Version Latest

function ConvertTo-SafeFilenamePart {
    param([string]$Value, [string]$Fallback = "unknown")
    if ([string]::IsNullOrWhiteSpace($Value)) { return $Fallback }
    $clean = [regex]::Replace($Value.Trim(), '[^A-Za-z0-9._-]', '-')
    $clean = [regex]::Replace($clean, '-{2,}', '-').Trim('-')
    if ([string]::IsNullOrWhiteSpace($clean)) { return $Fallback }
    return $clean
}

function New-BackupName {
    param(
        [ValidateSet("TEMPLATE", "FULL")]
        [string]$BackupType,
        [datetime]$UtcNow,
        [string]$GitRef = "nogit",
        [string]$DestinationDir = ""
    )
    $datePart = $UtcNow.ToString("yyyy-MM-dd")
    $timePart = $UtcNow.ToString("HH-mm-ss")
    $safeRef = ConvertTo-SafeFilenamePart -Value $GitRef -Fallback "nogit"
    if ($safeRef.Length -gt 12) { $safeRef = $safeRef.Substring(0, 12) }

    $seq = 1
    if (-not [string]::IsNullOrWhiteSpace($DestinationDir) -and (Test-Path $DestinationDir)) {
        $prefix = "THE-GREAT-ERP_${BackupType}_${datePart}_"
        $existing = Get-ChildItem -Path $DestinationDir -Filter "${prefix}*" -ErrorAction SilentlyContinue
        if ($existing) {
            $seq = ($existing | Measure-Object).Count + 1
        }
    }
    $uniqueId = "{0:D3}-{1}" -f $seq, ([guid]::NewGuid().ToString("N").Substring(0, 4))
    return "THE-GREAT-ERP_${BackupType}_${datePart}_${timePart}_UTC_${safeRef}_${uniqueId}"
}

function Get-FileSha256 {
    param([Parameter(Mandatory = $true)][string]$Path)
    return (Get-FileHash -Path $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function New-FileInventory {
    param([Parameter(Mandatory = $true)][string]$RootDir)
    $items = New-Object System.Collections.Generic.List[object]
    $baseLen = [System.IO.Path]::GetFullPath($RootDir).TrimEnd('\', '/').Length + 1
    $files = Get-ChildItem -Path $RootDir -Recurse -File -Force -ErrorAction SilentlyContinue
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($baseLen).Replace('\', '/')
        $items.Add([pscustomobject]@{
            path   = $rel
            bytes  = [int64]$f.Length
            sha256 = (Get-FileSha256 -Path $f.FullName)
        })
    }
    return $items.ToArray()
}

function New-BackupManifest {
    param(
        [string]$FormatVersion,
        [string]$BackupId,
        [string]$BackupType,
        [string]$ProductName,
        [string]$AppVersion,
        [datetime]$CreatedUtc,
        [string]$GitBranch,
        [string]$GitCommit,
        [string]$GitDirty,
        [string]$NodeVersion,
        [string]$PnpmVersion,
        [string]$PgServerVersion,
        [string]$PgClientVersion,
        [string]$MigrationFingerprint,
        [string]$DatabaseExportType,
        [string[]]$IncludedComponents,
        [string[]]$ExcludedComponents,
        [object[]]$Inventory,
        [string[]]$Prerequisites,
        [bool]$Encrypted,
        [string]$EncryptionMethod,
        [string]$VerificationStatus,
        [string[]]$Warnings,
        [string]$CompletionStatus
    )
    return [ordered]@{
        formatVersion        = $FormatVersion
        backupId             = $BackupId
        backupType           = $BackupType
        productName          = $ProductName
        applicationVersion   = $AppVersion
        createdAtUtc         = $CreatedUtc.ToString("o")
        createdAtLocal       = $CreatedUtc.ToLocalTime().ToString("o")
        git                  = [ordered]@{
            branch = $GitBranch
            commit = $GitCommit
            status = $GitDirty
        }
        environment          = [ordered]@{
            os               = [System.Environment]::OSVersion.VersionString
            powerShell       = $PSVersionTable.PSVersion.ToString()
            nodeVersion      = $NodeVersion
            pnpmVersion      = $PnpmVersion
            pgServerVersion  = $PgServerVersion
            pgClientVersion  = $PgClientVersion
        }
        database             = [ordered]@{
            migrationFingerprint = $MigrationFingerprint
            exportType           = $DatabaseExportType
        }
        includedComponents   = $IncludedComponents
        excludedComponents   = $ExcludedComponents
        encryption           = [ordered]@{
            encrypted = $Encrypted
            method    = $EncryptionMethod
            note      = "SHA-256 checksums verify integrity only, not authenticity."
        }
        verificationStatus   = $VerificationStatus
        completionStatus     = $CompletionStatus
        warnings             = $Warnings
        requiredPrerequisites = $Prerequisites
        fileCount            = $Inventory.Count
        totalBytes           = ($Inventory | Measure-Object -Property bytes -Sum).Sum
        files                = $Inventory
    }
}

function Write-ManifestSummary {
    param(
        [hashtable]$Manifest,
        [string]$OutputPath
    )
    $lines = @(
        "THE GREAT ERP — BACKUP MANIFEST SUMMARY"
        "========================================"
        "Backup ID          : $($Manifest.backupId)"
        "Backup Type        : $($Manifest.backupType)"
        "Format Version     : $($Manifest.formatVersion)"
        "App Version        : $($Manifest.applicationVersion)"
        "Created (UTC)      : $($Manifest.createdAtUtc)"
        "Created (Local)    : $($Manifest.createdAtLocal)"
        "Git Branch/Commit  : $($Manifest.git.branch) @ $($Manifest.git.commit) ($($Manifest.git.status))"
        "Node / pnpm        : $($Manifest.environment.nodeVersion) / $($Manifest.environment.pnpmVersion)"
        "PostgreSQL Server  : $($Manifest.environment.pgServerVersion)"
        "PostgreSQL Client  : $($Manifest.environment.pgClientVersion)"
        "DB Migrations      : $($Manifest.database.migrationFingerprint)"
        "DB Export Type     : $($Manifest.database.exportType)"
        "Encrypted          : $($Manifest.encryption.encrypted) ($($Manifest.encryption.method))"
        "Verification       : $($Manifest.verificationStatus)"
        "Completion Status  : $($Manifest.completionStatus)"
        "Files / Total Size : $($Manifest.fileCount) files / $([math]::Round(($Manifest.totalBytes / 1MB), 2)) MB"
        ""
        "Included Components:"
    )
    foreach ($c in $Manifest.includedComponents) { $lines += "  + $c" }
    $lines += ""
    $lines += "Excluded Components:"
    foreach ($c in $Manifest.excludedComponents) { $lines += "  - $c" }
    if ($Manifest.warnings -and $Manifest.warnings.Count -gt 0) {
        $lines += ""
        $lines += "Warnings:"
        foreach ($w in $Manifest.warnings) { $lines += "  ! $w" }
    }
    Set-Content -Path $OutputPath -Value $lines -Encoding UTF8
}

function Invoke-CreateArchive {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$OutputArchivePath,
        [string]$SevenZipPath = "",
        [string]$Password = ""
    )
    $isEncrypted = -not [string]::IsNullOrEmpty($Password)
    $ext = [System.IO.Path]::GetExtension($OutputArchivePath).ToLowerInvariant()

    if ($ext -eq ".7z") {
        if ([string]::IsNullOrWhiteSpace($SevenZipPath) -or -not (Test-Path $SevenZipPath)) {
            throw "7-Zip (7z.exe) is required to create .7z archives."
        }
        $argsList = New-Object System.Collections.Generic.List[string]
        $argsList.Add("a")
        $argsList.Add("-t7z")
        $argsList.Add("-mx=5")
        if ($isEncrypted) {
            $argsList.Add("-mhe=on")
            $argsList.Add("-p$Password")
        }
        $argsList.Add($OutputArchivePath)
        $argsList.Add("*")
        $res = Invoke-ProcessClean -FilePath $SevenZipPath -Arguments $argsList.ToArray() -WorkingDirectory $SourceDir -TimeoutMs 1800000
        if ($res.ExitCode -ne 0) {
            throw "7-Zip packaging failed (exit code $($res.ExitCode)): $(Protect-LogText $res.StdErr)"
        }
    } elseif ($ext -eq ".zip") {
        if ($isEncrypted) {
            throw "Encrypted backups must use .7z format with 7-Zip AES-256."
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        if (Test-Path $OutputArchivePath) { Remove-Item -Path $OutputArchivePath -Force }
        [System.IO.Compression.ZipFile]::CreateFromDirectory($SourceDir, $OutputArchivePath, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    } else {
        throw "Unsupported archive extension '$ext'."
    }
}

function Test-UnsafeArchiveEntryPath {
    param([string]$EntryPath)
    if ([string]::IsNullOrWhiteSpace($EntryPath)) { return $true }
    $norm = $EntryPath.Replace('\', '/')
    if ($norm.StartsWith("/") -or $norm -match '^[A-Za-z]:') { return $true }
    $segments = $norm.Split('/')
    foreach ($seg in $segments) {
        if ($seg -eq "..") { return $true }
    }
    return $false
}

function Test-ArchiveSafetyAndIntegrity {
    param(
        [Parameter(Mandatory = $true)][string]$ArchivePath,
        [string]$SevenZipPath = "",
        [string]$Password = ""
    )
    $ext = [System.IO.Path]::GetExtension($ArchivePath).ToLowerInvariant()
    if ($ext -eq ".7z") {
        if ([string]::IsNullOrWhiteSpace($SevenZipPath) -or -not (Test-Path $SevenZipPath)) {
            throw "7-Zip (7z.exe) is required to inspect and verify .7z archives."
        }
        $listArgs = New-Object System.Collections.Generic.List[string]
        $listArgs.Add("l")
        $listArgs.Add("-slt")
        if (-not [string]::IsNullOrEmpty($Password)) { $listArgs.Add("-p$Password") }
        $listArgs.Add($ArchivePath)
        $listRes = Invoke-ProcessClean -FilePath $SevenZipPath -Arguments $listArgs.ToArray() -TimeoutMs 300000
        if ($listRes.ExitCode -ne 0) {
            throw "Unable to list archive entries. Check archive integrity or encryption password."
        }
        foreach ($line in ($listRes.StdOut -split "`r?`n")) {
            if ($line -match '^Path\s*=\s*(.+)$') {
                $entry = $Matches[1].Trim()
                if ($entry -eq $ArchivePath) { continue }
                if (Test-UnsafeArchiveEntryPath -EntryPath $entry) {
                    throw "Unsafe path detected inside archive: '$entry'"
                }
            }
            if ($line -match '^Symbolic Link\s*=\s*(.+)$' -or $line -match '^Hard Link\s*=\s*(.+)$') {
                throw "Unsafe filesystem link detected inside archive."
            }
        }

        $testArgs = New-Object System.Collections.Generic.List[string]
        $testArgs.Add("t")
        if (-not [string]::IsNullOrEmpty($Password)) { $testArgs.Add("-p$Password") }
        $testArgs.Add($ArchivePath)
        $testRes = Invoke-ProcessClean -FilePath $SevenZipPath -Arguments $testArgs.ToArray() -TimeoutMs 600000
        if ($testRes.ExitCode -ne 0) {
            throw "Archive integrity test failed (corrupted archive or wrong password)."
        }
    } elseif ($ext -eq ".zip") {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [System.IO.Compression.ZipFile]::OpenRead($ArchivePath)
        try {
            foreach ($entry in $zip.Entries) {
                if (Test-UnsafeArchiveEntryPath -EntryPath $entry.FullName) {
                    throw "Unsafe path detected inside zip archive: '$($entry.FullName)'"
                }
            }
        } finally {
            $zip.Dispose()
        }
    } else {
        throw "Unsupported archive format '$ext'."
    }
    return $true
}

function Expand-VerifiedArchive {
    param(
        [Parameter(Mandatory = $true)][string]$ArchivePath,
        [Parameter(Mandatory = $true)][string]$DestinationDir,
        [string]$SevenZipPath = "",
        [string]$Password = ""
    )
    [void](Test-ArchiveSafetyAndIntegrity -ArchivePath $ArchivePath -SevenZipPath $SevenZipPath -Password $Password)
    if (-not (Test-Path $DestinationDir)) {
        New-Item -ItemType Directory -Path $DestinationDir -Force | Out-Null
    }
    $ext = [System.IO.Path]::GetExtension($ArchivePath).ToLowerInvariant()
    if ($ext -eq ".7z") {
        $argsList = New-Object System.Collections.Generic.List[string]
        $argsList.Add("x")
        $argsList.Add("-y")
        if (-not [string]::IsNullOrEmpty($Password)) { $argsList.Add("-p$Password") }
        $argsList.Add("-o$DestinationDir")
        $argsList.Add($ArchivePath)
        $res = Invoke-ProcessClean -FilePath $SevenZipPath -Arguments $argsList.ToArray() -TimeoutMs 1800000
        if ($res.ExitCode -ne 0) {
            throw "Archive extraction failed (exit code $($res.ExitCode))."
        }
    } elseif ($ext -eq ".zip") {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, $DestinationDir, $true)
    }
}
