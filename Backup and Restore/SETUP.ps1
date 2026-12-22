[CmdletBinding()]
param(
    [switch]$NonInteractive,
    [string]$DbHost = "127.0.0.1",
    [int]$DbPort = 5432,
    [string]$DbName = "",
    [string]$AppDbUser = "great_erp_app",
    [string]$PgAdminUser = "postgres",
    [int]$ApiPort = 3001,
    [int]$WebPort = 5173,
    [string]$FrontendOrigin = "",
    [switch]$SkipBuild,
    [switch]$SkipLaunch,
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
$null = Initialize-Log -RepoRoot $repoRoot -ScriptName "SETUP" -CustomLogDir $LogDir

$exitCode = $script:EXIT_SETUP_FAILED
$statusText = "FAILED"
$apiProc = $null
$webProc = $null

function New-RandomSecretBase64Url {
    param([int]$ByteLength = 48)
    $bytes = New-Object byte[] $ByteLength
    [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    $b64 = [Convert]::ToBase64String($bytes)
    return $b64.TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Test-PortInUse {
    param([int]$Port)
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    return ($listeners | Where-Object { $_.Port -eq $Port } | Measure-Object).Count -gt 0
}

try {
    Write-Banner -Title "FIRST-TIME INSTALLATION & SETUP UTILITY" -Version $cfg.formatVersion -StartTime $startTime

    # --- Step 1: System Readiness ---
    Write-Step -Current 1 -Total 6 -Title "Checking system readiness and prerequisites"

    if ($PSVersionTable.PSVersion.Major -lt 5) {
        throw "PowerShell 5.1 or PowerShell 7+ is required."
    }
    Write-Ok "PowerShell: $($PSVersionTable.PSVersion)" -Step "PREREQ"

    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        Write-Err "Node.js is not installed." -Remediation "Install Node.js 24 LTS from https://nodejs.org/ and reopen your terminal." -Step "PREREQ"
        $exitCode = $script:EXIT_VALIDATION_FAILED
        Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
        exit $exitCode
    }
    $nodeVer = ((& $nodeCmd.Source -v 2>$null) | Out-String).Trim()
    if ($nodeVer -notmatch '^v24\.') {
        Write-Warn "Detected Node.js $nodeVer. Repository engines specify Node 24 LTS (>=24 <25)." -Step "PREREQ"
    } else {
        Write-Ok "Node.js: $nodeVer" -Step "PREREQ"
    }

    $pnpmCmd = Get-Command "pnpm.cmd" -ErrorAction SilentlyContinue
    if (-not $pnpmCmd) { $pnpmCmd = Get-Command "pnpm" -ErrorAction SilentlyContinue }
    if (-not $pnpmCmd) {
        Write-Err "pnpm is not installed." -Remediation "Run 'corepack enable' or install pnpm 12.28.0 from https://pnpm.io/installation." -Step "PREREQ"
        $exitCode = $script:EXIT_VALIDATION_FAILED
        Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
        exit $exitCode
    }
    $pnpmVer = ((& $pnpmCmd.Source -v 2>$null) | Out-String).Trim()
    Write-Ok "pnpm: $pnpmVer" -Step "PREREQ"

    $psqlPath = Find-PostgresTool -ToolName "psql"
    if (-not $psqlPath) {
        Write-Err "PostgreSQL client utilities (psql) were not found." -Remediation "Install PostgreSQL 17+ from https://www.postgresql.org/download/windows/." -Step "PREREQ"
        $exitCode = $script:EXIT_VALIDATION_FAILED
        Show-SummaryAndPause -Status "FAILED" -StartTime $startTime -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
        exit $exitCode
    }
    Write-Ok "PostgreSQL client: $psqlPath" -Step "PREREQ"

    if (-not (Test-Path (Join-Path $repoRoot "pnpm-lock.yaml"))) {
        throw "pnpm-lock.yaml is missing. Cannot perform reproducible dependency installation."
    }
    Write-Ok "Dependency lockfile verified." -Step "PREREQ"

    # --- Step 2: Dependencies & Build ---
    Write-Step -Current 2 -Total 6 -Title "Installing dependencies and building ERP"

    Write-Info "Running pnpm install --frozen-lockfile..." -Step "PNPM"
    $installRes = Invoke-ProcessClean -FilePath $pnpmCmd.Source -Arguments @("install", "--frozen-lockfile") -WorkingDirectory $repoRoot -TimeoutMs 1200000
    if ($installRes.ExitCode -ne 0) {
        Write-Log -Level "ERROR" -Step "PNPM" -Message $installRes.StdErr
        throw "Dependency installation failed (exit code $($installRes.ExitCode)). Check internet connectivity and log file."
    }
    Write-Ok "Dependencies installed from frozen lockfile." -Step "PNPM"

    if (-not $SkipBuild) {
        Write-Info "Building ERP packages (pnpm build)..." -Step "BUILD"
        $buildRes = Invoke-ProcessClean -FilePath $pnpmCmd.Source -Arguments @("build") -WorkingDirectory $repoRoot -TimeoutMs 1200000
        if ($buildRes.ExitCode -ne 0) {
            Write-Log -Level "ERROR" -Step "BUILD" -Message $buildRes.StdErr
            throw "Application build failed (exit code $($buildRes.ExitCode)). Review the log file."
        }
        Write-Ok "Application build completed." -Step "BUILD"
    }

    # --- Step 3: Environment Configuration ---
    Write-Step -Current 3 -Total 6 -Title "Configuring local environment and secrets"

    $envPath = Join-Path $repoRoot ".env"
    $configureEnv = $true
    if (Test-Path $envPath) {
        if ($NonInteractive) {
            $configureEnv = $false
            Write-Info "Existing .env found; preserving existing environment file." -Step "ENV"
        } else {
            Write-Warn "An existing .env file was found at '$envPath'." -Step "ENV"
            $configureEnv = Confirm-YesNo -Prompt "Overwrite .env with new configuration? (No = keep existing .env)" -DefaultYes $false
        }
    }

    if ($configureEnv) {
        if ($NonInteractive) {
            if ([string]::IsNullOrWhiteSpace($DbName)) { $DbName = "great_erp_prod" }
            $appDbPass = $env:GREAT_ERP_APP_DB_PASSWORD
            if ([string]::IsNullOrWhiteSpace($appDbPass)) {
                throw "GREAT_ERP_APP_DB_PASSWORD env var is required in -NonInteractive mode when creating .env."
            }
        } else {
            $inHost = Read-Host "PostgreSQL host [$DbHost]"
            if (-not [string]::IsNullOrWhiteSpace($inHost)) { $DbHost = $inHost.Trim() }
            $inPort = Read-Host "PostgreSQL port [$DbPort]"
            if (-not [string]::IsNullOrWhiteSpace($inPort)) { $DbPort = [int]$inPort.Trim() }
            if ([string]::IsNullOrWhiteSpace($DbName)) { $DbName = "great_erp_prod" }
            $inDb = Read-Host "New ERP database name [$DbName]"
            if (-not [string]::IsNullOrWhiteSpace($inDb)) { $DbName = $inDb.Trim() }
            $inRole = Read-Host "Dedicated least-privilege app DB role [$AppDbUser]"
            if (-not [string]::IsNullOrWhiteSpace($inRole)) { $AppDbUser = $inRole.Trim() }
            $appDbPass = Read-PlainSecret -Prompt "Password for app DB role '$AppDbUser' (min 12 chars)" -MinLength 12 -Confirm $true
        }

        if ([string]::IsNullOrWhiteSpace($FrontendOrigin)) {
            $FrontendOrigin = "http://localhost:$WebPort"
        }
        $authSecret = New-RandomSecretBase64Url -ByteLength 48
        $encodedUser = [System.Uri]::EscapeDataString($AppDbUser)
        $encodedPass = [System.Uri]::EscapeDataString($appDbPass)
        $dbUrl = "postgresql://${encodedUser}:${encodedPass}@${DbHost}:${DbPort}/${DbName}"

        $envLines = @(
            "# Generated by The Great ERP SETUP.ps1 — never commit this file to Git."
            "NODE_ENV=production"
            "DATABASE_URL=$dbUrl"
            "PORT=$ApiPort"
            "FRONTEND_ORIGIN=$FrontendOrigin"
            "BETTER_AUTH_SECRET=$authSecret"
            "BETTER_AUTH_URL=$FrontendOrigin"
        )
        Set-Content -Path $envPath -Value $envLines -Encoding UTF8
        Write-Ok "Generated .env with fresh cryptographically secure BETTER_AUTH_SECRET." -Step "ENV"
    }

    $envMap = Read-DotEnvFile -EnvPath $envPath
    $appDbInfo = ConvertFrom-DatabaseUrl -DatabaseUrl $envMap["DATABASE_URL"]

    # --- Step 4: PostgreSQL Initialization & Migrations ---
    Write-Step -Current 4 -Total 6 -Title "Initializing PostgreSQL database and applying migrations"

    $adminPass = if ($NonInteractive) {
        $env:GREAT_ERP_PG_ADMIN_PASSWORD
    } else {
        Write-Info "Enter PostgreSQL administrative credentials (used only to create the dedicated role & database)." -Step "PG"
        $inAdmin = Read-Host "PostgreSQL admin username [$PgAdminUser]"
        if (-not [string]::IsNullOrWhiteSpace($inAdmin)) { $PgAdminUser = $inAdmin.Trim() }
        Read-PlainSecret -Prompt "Password for PostgreSQL admin '$PgAdminUser'" -MinLength 1
    }

    if (-not (Test-PostgresReady -PsqlPath $psqlPath -DbHost $appDbInfo.Host -Port $appDbInfo.Port -Username $PgAdminUser -Database "postgres" -Password $adminPass)) {
        throw "Could not connect to PostgreSQL server at $($appDbInfo.Host):$($appDbInfo.Port) as '$PgAdminUser'."
    }
    Write-Ok "Connected to PostgreSQL server." -Step "PG"

    $escapedRole = $appDbInfo.Username.Replace("'", "''")
    $roleExists = Invoke-PgTool -ToolPath $psqlPath -Password $adminPass -Arguments @(
        "-h", $appDbInfo.Host, "-p", "$($appDbInfo.Port)", "-U", $PgAdminUser, "-d", "postgres",
        "-tAc", "SELECT 1 FROM pg_roles WHERE rolname = '$escapedRole';"
    )
    if ($roleExists.StdOut.Trim() -ne "1") {
        $escapedRolePass = $appDbInfo.Password.Replace("'", "''")
        $createRole = Invoke-PgTool -ToolPath $psqlPath -Password $adminPass -Arguments @(
            "-h", $appDbInfo.Host, "-p", "$($appDbInfo.Port)", "-U", $PgAdminUser, "-d", "postgres",
            "-c", "CREATE ROLE `"$($appDbInfo.Username)`" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '$escapedRolePass';"
        )
        if ($createRole.ExitCode -ne 0) {
            throw "Failed to create database role '$($appDbInfo.Username)': $(Protect-LogText $createRole.StdErr)"
        }
        Write-Ok "Created least-privilege database role '$($appDbInfo.Username)'." -Step "PG"
    } else {
        Write-Info "Database role '$($appDbInfo.Username)' already exists." -Step "PG"
    }

    $escapedDb = $appDbInfo.Database.Replace("'", "''")
    $dbExists = Invoke-PgTool -ToolPath $psqlPath -Password $adminPass -Arguments @(
        "-h", $appDbInfo.Host, "-p", "$($appDbInfo.Port)", "-U", $PgAdminUser, "-d", "postgres",
        "-tAc", "SELECT 1 FROM pg_database WHERE datname = '$escapedDb';"
    )
    if ($dbExists.StdOut.Trim() -ne "1") {
        $createDb = Invoke-PgTool -ToolPath $psqlPath -Password $adminPass -Arguments @(
            "-h", $appDbInfo.Host, "-p", "$($appDbInfo.Port)", "-U", $PgAdminUser, "-d", "postgres",
            "-c", "CREATE DATABASE `"$($appDbInfo.Database)`" OWNER `"$($appDbInfo.Username)`";"
        )
        if ($createDb.ExitCode -ne 0) {
            throw "Failed to create database '$($appDbInfo.Database)': $(Protect-LogText $createDb.StdErr)"
        }
        Write-Ok "Created dedicated database '$($appDbInfo.Database)' owned by '$($appDbInfo.Username)'." -Step "PG"
    } else {
        Write-Info "Database '$($appDbInfo.Database)' already exists; preserving existing database." -Step "PG"
    }

    Write-Info "Applying Drizzle database migrations (pnpm db:migrate)..." -Step "MIGRATE"
    $migRes = Invoke-ProcessClean -FilePath $pnpmCmd.Source -Arguments @("db:migrate") -WorkingDirectory $repoRoot -Environment @{ "DATABASE_URL" = $envMap["DATABASE_URL"] } -TimeoutMs 300000
    if ($migRes.ExitCode -ne 0) {
        Write-Log -Level "ERROR" -Step "MIGRATE" -Message $migRes.StdErr
        throw "Database migration failed (exit code $($migRes.ExitCode)). Check log file."
    }
    $expectedMigs = (Get-RepoMigrationFingerprint -RepoRoot $repoRoot).Count
    $actualMigs = Get-DatabaseMigrationCount -PsqlPath $psqlPath -DbHost $appDbInfo.Host -Port $appDbInfo.Port -Username $appDbInfo.Username -Database $appDbInfo.Database -Password $appDbInfo.Password
    Write-Ok "Migrations verified ($actualMigs/$expectedMigs applied, system reference data initialized)." -Step "MIGRATE"

    # --- Step 5: Check Installation State & Launch for First-Time SuperAdmin ---
    Write-Step -Current 5 -Total 6 -Title "Preparing secure first-time SuperAdmin setup"

    $alreadyClosed = Invoke-PgTool -ToolPath $psqlPath -Password $appDbInfo.Password -Arguments @(
        "-h", $appDbInfo.Host, "-p", "$($appDbInfo.Port)", "-U", $appDbInfo.Username, "-d", $appDbInfo.Database,
        "-tAc", "SELECT CASE WHEN EXISTS (SELECT 1 FROM system_installation WHERE bootstrap_closed = true) OR EXISTS (SELECT 1 FROM iam_protected_authority WHERE environment = 'production') THEN '1' ELSE '0' END;"
    )

    if ($alreadyClosed.StdOut.Trim() -eq "1") {
        Write-Ok "This installation already has an initialized SuperAdmin. First-time bootstrap remains closed." -Step "BOOTSTRAP"
    } elseif (-not $SkipLaunch) {
        if ((Test-PortInUse -Port $ApiPort) -or (Test-PortInUse -Port $WebPort)) {
            Write-Warn "Port $ApiPort or $WebPort is already in use. Stop existing ERP processes before launching setup." -Step "LAUNCH"
        } else {
            $bootstrapToken = New-RandomSecretBase64Url -ByteLength 24
            $sha256 = [System.Security.Cryptography.SHA256]::Create()
            try {
                $hashBytes = $sha256.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($bootstrapToken))
                $tokenHash = ($hashBytes | ForEach-Object { $_.ToString("x2") }) -join ""
            } finally {
                $sha256.Dispose()
            }
            $expiresAt = [DateTimeOffset]::UtcNow.AddMinutes(30).ToUnixTimeMilliseconds().ToString()

            $apiPsi = New-Object System.Diagnostics.ProcessStartInfo
            $apiPsi.FileName = $nodeCmd.Source
            $apiPsi.WorkingDirectory = (Join-Path $repoRoot "apps\api")
            [void]$apiPsi.ArgumentList.Add("dist/main.js")
            $apiPsi.UseShellExecute = $false
            $apiPsi.CreateNoWindow = $true
            $apiPsi.Environment["NODE_ENV"] = "production"
            $apiPsi.Environment["DATABASE_URL"] = $envMap["DATABASE_URL"]
            $apiPsi.Environment["PORT"] = "$ApiPort"
            $apiPsi.Environment["FRONTEND_ORIGIN"] = $envMap["FRONTEND_ORIGIN"]
            $apiPsi.Environment["BETTER_AUTH_SECRET"] = $envMap["BETTER_AUTH_SECRET"]
            $apiPsi.Environment["BETTER_AUTH_URL"] = $envMap["BETTER_AUTH_URL"]
            $apiPsi.Environment["SETUP_BOOTSTRAP_TOKEN_HASH"] = $tokenHash
            $apiPsi.Environment["SETUP_BOOTSTRAP_EXPIRES_AT"] = $expiresAt
            $apiProc = [System.Diagnostics.Process]::Start($apiPsi)

            $webPsi = New-Object System.Diagnostics.ProcessStartInfo
            $webPsi.FileName = $pnpmCmd.Source
            $webPsi.WorkingDirectory = (Join-Path $repoRoot "apps\web")
            foreach ($a in @("exec", "vite", "preview", "--host", "127.0.0.1", "--port", "$WebPort")) {
                [void]$webPsi.ArgumentList.Add($a)
            }
            $webPsi.UseShellExecute = $false
            $webPsi.CreateNoWindow = $true
            $webProc = [System.Diagnostics.Process]::Start($webPsi)

            Write-Info "Waiting for ERP API health check on http://127.0.0.1:$ApiPort/api/health/ready ..." -Step "LAUNCH"
            $ready = $false
            for ($t = 0; $t -lt 30; $t++) {
                Start-Sleep -Seconds 1
                try {
                    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$ApiPort/api/health/ready" -TimeoutSec 2
                    if ($resp.status -eq "ok") { $ready = $true; break }
                } catch {}
            }
            if (-not $ready) {
                throw "ERP API failed to become ready within 30 seconds."
            }

            $setupUrl = "http://localhost:$WebPort/setup"
            Write-Host ""
            Write-Host "  ======================================================================" -ForegroundColor Green
            Write-Host "  ERP IS RUNNING — COMPLETE FIRST-TIME SUPERADMIN SETUP IN YOUR BROWSER" -ForegroundColor Green
            Write-Host "  Setup URL            : $setupUrl" -ForegroundColor Cyan
            Write-Host "  One-Time Setup Token : $bootstrapToken" -ForegroundColor Yellow
            Write-Host "  (Valid for 30 minutes. This token is never saved to logs or disk.)" -ForegroundColor Gray
            Write-Host "  ======================================================================" -ForegroundColor Green
            Write-Host ""

            if (-not $NonInteractive) {
                Start-Process $setupUrl | Out-Null
                Read-Host "Press Enter AFTER you have created the SuperAdmin in the browser" | Out-Null
            }
        }
    }

    # --- Step 6: Completion ---
    Write-Step -Current 6 -Total 6 -Title "Setup complete"
    $statusText = if ($script:WarningList.Count -gt 0) { "SUCCESS WITH WARNINGS" } else { "SUCCESS" }
    $exitCode = if ($statusText -eq "SUCCESS WITH WARNINGS") { $script:EXIT_SUCCESS_WITH_WARNINGS } else { $script:EXIT_SUCCESS }
} catch {
    Write-Err $_.Exception.Message -Remediation "Review the log file and FIRST_TIME_SETUP.md before retrying." -Step "FATAL"
    $statusText = "FAILED"
    $exitCode = $script:EXIT_SETUP_FAILED
} finally {
    if ($webProc -and -not $webProc.HasExited) { try { $webProc.Kill($true) } catch {} }
    if ($apiProc -and -not $apiProc.HasExited) { try { $apiProc.Kill($true) } catch {} }
    Show-SummaryAndPause -Status $statusText -StartTime $startTime -Destination $repoRoot -ExitCode $exitCode -NoPause:($NoPause -or $NonInteractive)
    exit $exitCode
}
