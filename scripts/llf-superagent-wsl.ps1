param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]] $ForwardArgs
)

# Run the upstream Unix service script in the dedicated WSL distro and keep that distro alive.
# Examples:
#   pwsh -NoProfile -File scripts/llf-superagent-wsl.ps1 status
#   pwsh -NoProfile -File scripts/llf-superagent-wsl.ps1 --respect-stop restart
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$distro = if ($env:DSH_LLF_SUPERAGENT_WSL_DISTRO) { $env:DSH_LLF_SUPERAGENT_WSL_DISTRO } else { 'Ubuntu-26.04' }
$wslExe = Join-Path $env:SystemRoot 'System32\wsl.exe'
$artifacts = Join-Path $root '.artifacts'
New-Item -ItemType Directory -Force -Path $artifacts | Out-Null

$keepPidFile = Join-Path $artifacts 'wsl-keepalive.pid'
$keepAlive = $false
if (Test-Path -LiteralPath $keepPidFile) {
  $keepId = 0
  if ([int]::TryParse((Get-Content -LiteralPath $keepPidFile -ErrorAction SilentlyContinue | Select-Object -First 1), [ref]$keepId)) {
    $keepAlive = $null -ne (Get-Process -Id $keepId -ErrorAction SilentlyContinue)
  }
}
if (-not $keepAlive) {
  $keeper = Start-Process -FilePath $wslExe -ArgumentList @('-d', $distro, '-u', 'root', '--', 'sleep', 'infinity') -WindowStyle Hidden -PassThru
  Set-Content -LiteralPath $keepPidFile -Value $keeper.Id -Encoding ascii
}

$drive = $root.Substring(0, 1).ToLowerInvariant()
$linuxRoot = '/mnt/' + $drive + ($root.Substring(2) -replace '\\', '/')
$argsForWsl = @('-d', $distro, '-u', 'root', '--', 'env', 'DSH_HOME=/root/.dsh-superagent',
  'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/root/.local/bin',
  'python3', "$linuxRoot/scripts/llf-superagent") + $ForwardArgs
& $wslExe @argsForWsl
exit $LASTEXITCODE
