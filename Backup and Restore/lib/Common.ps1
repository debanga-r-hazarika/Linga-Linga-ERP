Set-StrictMode -Version Latest

# Consistent framework exit codes
$script:EXIT_SUCCESS = 0
$script:EXIT_SUCCESS_WITH_WARNINGS = 1
$script:EXIT_CANCELLED = 2
$script:EXIT_VALIDATION_FAILED = 3
$script:EXIT_BACKUP_FAILED = 4
$script:EXIT_RESTORE_FAILED = 5
$script:EXIT_SETUP_FAILED = 6

$script:LogFilePath = $null
$script:OperationId = [guid]::NewGuid().ToString("N").Substring(0, 12)
$script:WarningList = New-Object System.Collections.Generic.List[string]

function Get-RepoRoot {
    param([string]$StartPath = $PSScriptRoot)
    $current = Resolve-Path $StartPath
    while ($null -ne $current) {
        if ((Test-Path (Join-Path $current "package.json")) -and (Test-Path (Join-Path $current "pnpm-workspace.yaml"))) {
            return $current.Path
        }
        $parent = Split-Path -Path $current.Path -Parent
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $current.Path) {
            break
        }
        $current = Resolve-Path $parent
    }
    throw "Could not locate The Great ERP repository root from '$StartPath'."
}

function Get-FrameworkConfig {
    param([string]$RepoRoot)
    $configPath = Join-Path $RepoRoot "Backup and Restore\config\backup.defaults.json"
    if (-not (Test-Path $configPath)) {
        throw "Missing framework configuration file: $configPath"
    }
    return Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Protect-LogText {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return $Text }
    $sanitized = $Text
    # Redact credentials inside postgres:// or postgresql:// URLs
    $sanitized = [regex]::Replace($sanitized, '(postgres(?:ql)?://[^:/@\s]+:)([^@\s]+)(@)', '${1}***REDACTED***${3}')
    # Redact common secret key=value pairs
    $sanitized = [regex]::Replace($sanitized, '(?i)(BETTER_AUTH_SECRET|SETUP_BOOTSTRAP_TOKEN(?:_HASH)?|PGPASSWORD|PASSWORD|SECRET|TOKEN)\s*[:=]\s*([^\s"'']+)', '${1}=***REDACTED***')
    return $sanitized
}

function Initialize-Log {
    param(
        [string]$RepoRoot,
        [string]$ScriptName,
        [string]$CustomLogDir = ""
    )
    $logDir = if ([string]::IsNullOrWhiteSpace($CustomLogDir)) {
        Join-Path $RepoRoot "Backup and Restore\logs"
    } else {
        $CustomLogDir
    }
    if (-not (Test-Path $logDir)) {
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd_HH-mm-ss")
    $script:LogFilePath = Join-Path $logDir "${ScriptName}_${stamp}_$($script:OperationId).log"
    $header = @(
        "# The Great ERP Offline Operations Log"
        "# OperationId: $($script:OperationId)"
        "# Script: $ScriptName"
        "# StartedUtc: $((Get-Date).ToUniversalTime().ToString('o'))"
        "# PowerShell: $($PSVersionTable.PSVersion)"
        ""
    )
    Set-Content -Path $script:LogFilePath -Value $header -Encoding UTF8
    return $script:LogFilePath
}

function Write-Log {
    param(
        [ValidateSet("INFO", "SUCCESS", "WARN", "ERROR")]
        [string]$Level = "INFO",
        [string]$Step = "GENERAL",
        [string]$Message
    )
    $clean = Protect-LogText $Message
    if ($Level -eq "WARN") {
        $script:WarningList.Add("[$Step] $clean")
    }
    if (-not [string]::IsNullOrWhiteSpace($script:LogFilePath)) {
        $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
        $line = "$ts | $($script:OperationId) | $Level | $Step | $clean"
        Add-Content -Path $script:LogFilePath -Value $line -Encoding UTF8
    }
}

function Write-Banner {
    param(
        [string]$Title,
        [string]$Version = "1.0.0",
        [datetime]$StartTime = (Get-Date)
    )
    Write-Host ""
    Write-Host "========================================================================" -ForegroundColor Cyan
    Write-Host "  THE GREAT ERP  |  $Title (v$Version)" -ForegroundColor Cyan
    Write-Host "  Started: $($StartTime.ToString('yyyy-MM-dd HH:mm:ss')) (UTC: $($StartTime.ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss')))" -ForegroundColor DarkGray
    Write-Host "========================================================================" -ForegroundColor Cyan
    Write-Host ""
}

function Write-Step {
    param(
        [int]$Current,
        [int]$Total,
        [string]$Title
    )
    Write-Host ""
    Write-Host "[STEP $Current/$Total] $Title" -ForegroundColor Cyan
    Write-Log -Level "INFO" -Step "STEP-$Current" -Message $Title
}

function Write-Info {
    param([string]$Message, [string]$Step = "INFO")
    Write-Host "  [INFO]  $Message" -ForegroundColor Gray
    Write-Log -Level "INFO" -Step $Step -Message $Message
}

function Write-Ok {
    param([string]$Message, [string]$Step = "OK")
    Write-Host "  [OK]    $Message" -ForegroundColor Green
    Write-Log -Level "SUCCESS" -Step $Step -Message $Message
}

function Write-Warn {
    param([string]$Message, [string]$Step = "WARN")
    Write-Host "  [WARN]  $Message" -ForegroundColor Yellow
    Write-Log -Level "WARN" -Step $Step -Message $Message
}

function Write-Err {
    param(
        [string]$Message,
        [string]$Remediation = "",
        [string]$Step = "ERROR"
    )
    Write-Host "  [ERROR] $Message" -ForegroundColor Red
    if (-not [string]::IsNullOrWhiteSpace($Remediation)) {
        Write-Host "          Fix: $Remediation" -ForegroundColor Yellow
    }
    Write-Log -Level "ERROR" -Step $Step -Message "$Message $(if ($Remediation) { "| Fix: $Remediation" })"
}

function Read-Choice {
    param(
        [string]$Prompt,
        [string[]]$ValidChoices,
        [string]$Default = ""
    )
    while ($true) {
        $suffix = if ($Default) { " [$Default]" } else { "" }
        $raw = Read-Host "$Prompt$suffix"
        if ([string]::IsNullOrWhiteSpace($raw) -and $Default) {
            return $Default
        }
        $trimmed = $raw.Trim()
        if ($ValidChoices -contains $trimmed) {
            return $trimmed
        }
        Write-Host "  Invalid choice. Enter one of: $($ValidChoices -join ', ')" -ForegroundColor Yellow
    }
}

function Confirm-YesNo {
    param(
        [string]$Prompt,
        [bool]$DefaultYes = $false
    )
    $hint = if ($DefaultYes) { "[Y/n]" } else { "[y/N]" }
    while ($true) {
        $raw = Read-Host "$Prompt $hint"
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return $DefaultYes
        }
        switch ($raw.Trim().ToLowerInvariant()) {
            "y" { return $true }
            "yes" { return $true }
            "n" { return $false }
            "no" { return $false }
            default { Write-Host "  Please enter Y or N." -ForegroundColor Yellow }
        }
    }
}

function Read-PlainSecret {
    param(
        [string]$Prompt,
        [int]$MinLength = 1,
        [bool]$Confirm = $false
    )
    while ($true) {
        $sec1 = Read-Host $Prompt -AsSecureString
        $bstr1 = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec1)
        try {
            $plain1 = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr1)
        } finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr1)
        }

        if ($plain1.Length -lt $MinLength) {
            Write-Host "  Value must be at least $MinLength characters." -ForegroundColor Yellow
            continue
        }

        if ($Confirm) {
            $sec2 = Read-Host "Confirm $Prompt" -AsSecureString
            $bstr2 = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec2)
            try {
                $plain2 = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr2)
            } finally {
                [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr2)
            }
            if ($plain1 -cne $plain2) {
                Write-Host "  Values did not match. Please try again." -ForegroundColor Yellow
                continue
            }
        }
        return $plain1
    }
}

function Test-PathInside {
    param(
        [string]$ParentPath,
        [string]$ChildPath
    )
    $parentFull = [System.IO.Path]::GetFullPath($ParentPath).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $childFull = [System.IO.Path]::GetFullPath($ChildPath).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    return $childFull.StartsWith($parentFull, [System.StringComparison]::OrdinalIgnoreCase)
}

function Get-AvailableBackupDrives {
    $drives = Get-CimInstance -ClassName Win32_LogicalDisk -ErrorAction SilentlyContinue | Where-Object {
        $_.DriveType -in @(2, 3) -and $_.FreeSpace -gt 0
    }
    $result = @()
    foreach ($d in $drives) {
        $typeLabel = switch ([int]$d.DriveType) {
            2 { "Removable / External" }
            3 { "Local Fixed Disk" }
            default { "Disk" }
        }
        $freeGb = [math]::Round(($d.FreeSpace / 1GB), 2)
        $sizeGb = [math]::Round(($d.Size / 1GB), 2)
        $result += [pscustomobject]@{
            DriveLetter = $d.DeviceID
            Label       = if ($d.VolumeName) { $d.VolumeName } else { "Unnamed" }
            Type        = $typeLabel
            IsRemovable = ([int]$d.DriveType -eq 2)
            FreeBytes   = [int64]$d.FreeSpace
            FreeGB      = $freeGb
            SizeGB      = $sizeGb
            SuggestedDir = (Join-Path ($d.DeviceID + "\") "The-Great-ERP-Backups")
        }
    }
    return $result
}

function Find-SevenZip {
    $cmd = Get-Command "7z.exe" -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "C:\Program Files\7-Zip\7z.exe",
        "C:\Program Files (x86)\7-Zip\7z.exe",
        (Join-Path $env:USERPROFILE "scoop\shims\7z.exe"),
        (Join-Path $env:ProgramData "chocolatey\bin\7z.exe")
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    return $null
}

function Find-PostgresTool {
    param([Parameter(Mandatory = $true)][string]$ToolName)
    $exe = if ($ToolName.EndsWith(".exe")) { $ToolName } else { "$ToolName.exe" }
    $cmd = Get-Command $exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $pgRoot = "C:\Program Files\PostgreSQL"
    if (Test-Path $pgRoot) {
        $versions = Get-ChildItem -Path $pgRoot -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $versions) {
            $candidate = Join-Path $v.FullName "bin\$exe"
            if (Test-Path $candidate) { return $candidate }
        }
    }
    return $null
}

function Invoke-ProcessClean {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [string]$WorkingDirectory = "",
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 600000
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) {
        $psi.WorkingDirectory = $WorkingDirectory
    }
    foreach ($arg in $Arguments) {
        [void]$psi.ArgumentList.Add($arg)
    }
    foreach ($k in $Environment.Keys) {
        $psi.Environment[$k] = [string]$Environment[$k]
    }
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $exited = $proc.WaitForExit($TimeoutMs)
    if (-not $exited) {
        try { $proc.Kill($true) } catch {}
        throw "Process '$FilePath' timed out after $($TimeoutMs / 1000) seconds."
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    return [pscustomobject]@{
        ExitCode = $proc.ExitCode
        StdOut   = $stdout
        StdErr   = $stderr
    }
}

function Read-DotEnvFile {
    param([string]$EnvPath)
    $map = @{}
    if (-not (Test-Path $EnvPath)) { return $map }
    foreach ($line in (Get-Content -Path $EnvPath -Encoding UTF8)) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
        $idx = $trimmed.IndexOf("=")
        if ($idx -lt 1) { continue }
        $key = $trimmed.Substring(0, $idx).Trim()
        $val = $trimmed.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        $map[$key] = $val
    }
    return $map
}

function Show-SummaryAndPause {
    param(
        [string]$Status,
        [datetime]$StartTime,
        [string]$Destination = "",
        [int]$ExitCode = 0,
        [switch]$NoPause
    )
    $elapsed = (Get-Date) - $StartTime
    Write-Host ""
    Write-Host "========================================================================" -ForegroundColor Cyan
    $statusColor = switch ($Status) {
        "SUCCESS" { "Green" }
        "SUCCESS WITH WARNINGS" { "Yellow" }
        "CANCELLED" { "Yellow" }
        default { "Red" }
    }
    Write-Host "  RESULT      : $Status" -ForegroundColor $statusColor
    Write-Host "  ELAPSED     : $([math]::Round($elapsed.TotalSeconds, 1)) seconds" -ForegroundColor Gray
    if ($Destination) {
        Write-Host "  DESTINATION : $Destination" -ForegroundColor Gray
    }
    if ($script:LogFilePath) {
        Write-Host "  LOG FILE    : $($script:LogFilePath)" -ForegroundColor Gray
    }
    if ($script:WarningList.Count -gt 0) {
        Write-Host "  WARNINGS    : $($script:WarningList.Count)" -ForegroundColor Yellow
    }
    Write-Host "========================================================================" -ForegroundColor Cyan
    Write-Host ""
    Write-Log -Level "INFO" -Step "SUMMARY" -Message "Final status: $Status (ExitCode=$ExitCode)"
    if (-not $NoPause) {
        Read-Host "Press Enter to close" | Out-Null
    }
}
