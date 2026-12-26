$ErrorActionPreference = 'Stop'

# Raspberry Pi deployment settings
$PI_USER = if ($env:PI_USER) { $env:PI_USER } else { 'pala' }
$PI_HOST = if ($env:PI_HOST) { $env:PI_HOST } else { '172.16.16.25' }
$PI_COMPOSE_DIR = '/opt/stacks/budget-tracker-prod'
$BACKEND_IMAGE = 'letehaha/budget-tracker-be:custom'
$FRONTEND_IMAGE = 'letehaha/budget-tracker-fe:custom'
$TAR_FILE = 'moneymatter-arm64.tar'
$STATE_FILE = Join-Path $PSScriptRoot '.deploy-pi-state.json'

function Get-TreeFingerprint([string[]] $Paths) {
    $files = foreach ($path in $Paths) {
        $absolutePath = Join-Path $PSScriptRoot $path
        if (-not (Test-Path -LiteralPath $absolutePath)) { continue }
        $item = Get-Item -LiteralPath $absolutePath
        if ($item.PSIsContainer) {
            Get-ChildItem -LiteralPath $absolutePath -File -Recurse | Where-Object {
                $_.FullName -notmatch '[\\/](node_modules|dist|build|coverage|\.git|\.next)[\\/]' -and
                $_.Name -notmatch '^\.env($|\.)' -and
                $_.Name -notmatch '\.log$'
            }
        } else {
            $item
        }
    }

    $rows = foreach ($file in ($files | Sort-Object FullName -Unique)) {
        $relative = $file.FullName.Substring($PSScriptRoot.Length).TrimStart([char[]]@('\', '/')).Replace('\', '/')
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
        "$relative`:$hash"
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($rows -join "`n"))
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') }
    finally { $sha.Dispose() }
}

function Invoke-Checked([string] $Step, [scriptblock] $Command) {
    Write-Host $Step -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit code $LASTEXITCODE)." }
}

$backendFingerprint = Get-TreeFingerprint @(
    'package.json', 'package-lock.json', 'post-install.sh', 'patches', 'tsconfig.json',
    'self-hosting/backend', 'packages/backend', 'packages/shared'
)
$frontendFingerprint = Get-TreeFingerprint @(
    'package.json', 'package-lock.json', 'post-install.sh', 'patches', 'tsconfig.json',
    'self-hosting/frontend', 'packages/frontend', 'packages/landing', 'packages/shared'
)

$previous = if (Test-Path -LiteralPath $STATE_FILE) {
    Get-Content -LiteralPath $STATE_FILE -Raw | ConvertFrom-Json
} else { [pscustomobject]@{} }

$buildBackend = $previous.backend -ne $backendFingerprint
$buildFrontend = $previous.frontend -ne $frontendFingerprint
$imagesToShip = [System.Collections.Generic.List[string]]::new()
$servicesToRestart = [System.Collections.Generic.List[string]]::new()

if ($buildBackend) {
    Invoke-Checked 'Building backend build stage for ARM64...' {
        docker buildx build --platform linux/arm64 --target build-stage -f self-hosting/backend/Dockerfile .
    }
    Invoke-Checked 'Building backend image for ARM64...' {
        docker buildx build --platform linux/arm64 -f self-hosting/backend/Dockerfile -t $BACKEND_IMAGE --load .
    }
    $imagesToShip.Add($BACKEND_IMAGE)
    $servicesToRestart.Add('backend')
} else {
    Write-Host 'Backend unchanged; skipping backend build.' -ForegroundColor DarkGray
}

if ($buildFrontend) {
    Invoke-Checked 'Building frontend image for ARM64...' {
        docker buildx build --platform linux/arm64 -f self-hosting/frontend/Dockerfile -t $FRONTEND_IMAGE --load .
    }
    $imagesToShip.Add($FRONTEND_IMAGE)
    $servicesToRestart.Add('frontend')
} else {
    Write-Host 'Frontend unchanged; skipping frontend build.' -ForegroundColor DarkGray
}

if ($imagesToShip.Count -eq 0) {
    Write-Host 'No backend or frontend changes detected; nothing to deploy.' -ForegroundColor Green
    exit 0
}

try {
    Invoke-Checked 'Exporting changed images...' {
        docker save -o $TAR_FILE $imagesToShip.ToArray()
    }
    Invoke-Checked 'Copying images to the Raspberry Pi...' {
        scp $TAR_FILE "${PI_USER}@${PI_HOST}:/tmp/$TAR_FILE"
    }

    $serviceList = $servicesToRestart -join ' '
    $remoteCommand = "trap 'rm -f /tmp/$TAR_FILE' EXIT; docker load -i /tmp/$TAR_FILE && cd $PI_COMPOSE_DIR && docker compose up -d --no-deps --force-recreate $serviceList"
    Invoke-Checked 'Loading changed images and restarting changed services...' {
        ssh "${PI_USER}@${PI_HOST}" $remoteCommand
    }

    @{ backend = $backendFingerprint; frontend = $frontendFingerprint } |
        ConvertTo-Json | Set-Content -LiteralPath $STATE_FILE -Encoding utf8
    Write-Host "Deploy complete. Updated: $serviceList" -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $TAR_FILE) {
        Remove-Item -LiteralPath $TAR_FILE -Force
    }
}
