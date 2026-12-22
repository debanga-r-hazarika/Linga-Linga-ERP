Set-StrictMode -Version Latest

function ConvertFrom-DatabaseUrl {
    param([Parameter(Mandatory = $true)][string]$DatabaseUrl)
    try {
        $uri = [System.Uri]$DatabaseUrl
        if ($uri.Scheme -notin @("postgres", "postgresql")) {
            throw "Unsupported scheme"
        }
        $userInfo = $uri.UserInfo
        $user = ""
        $pass = ""
        if (-not [string]::IsNullOrEmpty($userInfo)) {
            $parts = $userInfo.Split(":", 2)
            $user = [System.Uri]::UnescapeDataString($parts[0])
            if ($parts.Length -gt 1) {
                $pass = [System.Uri]::UnescapeDataString($parts[1])
            }
        }
        $dbName = $uri.AbsolutePath.TrimStart("/")
        if ([string]::IsNullOrWhiteSpace($dbName)) { throw "Missing database name" }
        $port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
        return [pscustomobject]@{
            Host     = $uri.Host
            Port     = $port
            Database = $dbName
            Username = $user
            Password = $pass
        }
    } catch {
        throw "Invalid PostgreSQL DATABASE_URL format."
    }
}

function Test-IsRemoteOrProductionTarget {
    param(
        [string]$DbHost,
        [string]$DbName
    )
    $localHosts = @("localhost", "127.0.0.1", "::1", "[::1]")
    if ($localHosts -notcontains $DbHost.ToLowerInvariant()) {
        return $true
    }
    if ($DbName -match '(?i)(^|[_-])prod(uction)?($|[_-])') {
        return $true
    }
    return $false
}

function Invoke-PgTool {
    param(
        [Parameter(Mandatory = $true)][string]$ToolPath,
        [string[]]$Arguments = @(),
        [string]$Password = "",
        [int]$TimeoutMs = 600000
    )
    $envMap = @{}
    if (-not [string]::IsNullOrEmpty($Password)) {
        $envMap["PGPASSWORD"] = $Password
    }
    return Invoke-ProcessClean -FilePath $ToolPath -Arguments $Arguments -Environment $envMap -TimeoutMs $TimeoutMs
}

function Test-PostgresReady {
    param(
        [string]$PsqlPath,
        [string]$DbHost,
        [int]$Port,
        [string]$Username,
        [string]$Database,
        [string]$Password
    )
    $res = Invoke-PgTool -ToolPath $PsqlPath -Password $Password -Arguments @(
        "-h", $DbHost,
        "-p", "$Port",
        "-U", $Username,
        "-d", $Database,
        "-tAc", "SELECT 1"
    ) -TimeoutMs 15000
    return ($res.ExitCode -eq 0 -and $res.StdOut.Trim() -eq "1")
}

function Get-PostgresServerVersion {
    param(
        [string]$PsqlPath,
        [string]$DbHost,
        [int]$Port,
        [string]$Username,
        [string]$Database,
        [string]$Password
    )
    $res = Invoke-PgTool -ToolPath $PsqlPath -Password $Password -Arguments @(
        "-h", $DbHost,
        "-p", "$Port",
        "-U", $Username,
        "-d", $Database,
        "-tAc", "SHOW server_version;"
    ) -TimeoutMs 15000
    if ($res.ExitCode -eq 0) {
        return $res.StdOut.Trim()
    }
    return "unknown"
}

function Get-RepoMigrationFingerprint {
    param([string]$RepoRoot)
    $journalPath = Join-Path $RepoRoot "packages\database\migrations\meta\_journal.json"
    if (-not (Test-Path $journalPath)) {
        return [pscustomobject]@{ Count = 0; LatestTag = "none"; Fingerprint = "none" }
    }
    $journal = Get-Content -Path $journalPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $entries = @($journal.entries)
    $latest = if ($entries.Count -gt 0) { $entries[-1].tag } else { "none" }
    $hash = Get-FileSha256 -Path $journalPath
    return [pscustomobject]@{
        Count       = $entries.Count
        LatestTag   = $latest
        Fingerprint = "$($entries.Count):$latest`:$($hash.Substring(0, 12))"
    }
}

function Get-DatabaseMigrationCount {
    param(
        [string]$PsqlPath,
        [string]$DbHost,
        [int]$Port,
        [string]$Username,
        [string]$Database,
        [string]$Password
    )
    $res = Invoke-PgTool -ToolPath $PsqlPath -Password $Password -Arguments @(
        "-h", $DbHost,
        "-p", "$Port",
        "-U", $Username,
        "-d", $Database,
        "-tAc", "SELECT count(*) FROM drizzle.__drizzle_migrations;"
    ) -TimeoutMs 15000
    if ($res.ExitCode -eq 0) {
        $n = 0
        if ([int]::TryParse($res.StdOut.Trim(), [ref]$n)) { return $n }
    }
    return -1
}

function Export-SchemaOnlySql {
    param(
        [string]$PgDumpPath,
        [string]$DbHost,
        [int]$Port,
        [string]$Username,
        [string]$Database,
        [string]$Password,
        [string]$OutputPath
    )
    $res = Invoke-PgTool -ToolPath $PgDumpPath -Password $Password -Arguments @(
        "-h", $DbHost,
        "-p", "$Port",
        "-U", $Username,
        "-d", $Database,
        "--schema-only",
        "--no-owner",
        "--no-privileges",
        "-f", $OutputPath
    )
    if ($res.ExitCode -ne 0) {
        throw "Schema-only export failed: $(Protect-LogText $res.StdErr)"
    }
}

function Export-FullDatabaseCustom {
    param(
        [string]$PgDumpPath,
        [string]$DbHost,
        [int]$Port,
        [string]$Username,
        [string]$Database,
        [string]$Password,
        [string]$OutputPath
    )
    $res = Invoke-PgTool -ToolPath $PgDumpPath -Password $Password -Arguments @(
        "-h", $DbHost,
        "-p", "$Port",
        "-U", $Username,
        "-d", $Database,
        "--format=custom",
        "--compress=6",
        "-f", $OutputPath
    ) -TimeoutMs 1800000
    if ($res.ExitCode -ne 0) {
        throw "Full database backup failed: $(Protect-LogText $res.StdErr)"
    }
}

function Restore-FullDatabaseCustom {
    param(
        [string]$PgRestorePath,
        [string]$DbHost,
        [int]$Port,
        [string]$Username,
        [string]$Database,
        [string]$Password,
        [string]$DumpPath
    )
    $res = Invoke-PgTool -ToolPath $PgRestorePath -Password $Password -Arguments @(
        "-h", $DbHost,
        "-p", "$Port",
        "-U", $Username,
        "-d", $Database,
        "--no-owner",
        "--no-privileges",
        "--single-transaction",
        $DumpPath
    ) -TimeoutMs 1800000
    if ($res.ExitCode -ne 0) {
        throw "Database restore failed: $(Protect-LogText $res.StdErr)"
    }
}
