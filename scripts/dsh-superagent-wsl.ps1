param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]] $ForwardArgs
)

# Compatibility shim for monitors created before the llf-superagent rename.
# The legacy WSL deployment still uses the `superagent` profile; its health checks keep working through this old path.
& (Join-Path $PSScriptRoot 'llf-superagent-wsl.ps1') @ForwardArgs
exit $LASTEXITCODE
