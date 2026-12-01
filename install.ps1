param(
  [switch]$Agy,
  [switch]$Codex,
  [switch]$All,
  [switch]$Rebuild,
  [string]$Target = "",
  [string]$DataDir = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ArgsList = @((Join-Path $ScriptDir "scripts/install.mjs"))
if ($All) { $ArgsList += "--all" }
elseif ($Codex) { $ArgsList += "--codex" }
elseif ($Agy) { $ArgsList += "--agy" }
if ($Rebuild) { $ArgsList += "--rebuild" }
if ($Target) { $ArgsList += "--target"; $ArgsList += $Target }
if ($DataDir) { $ArgsList += "--data-dir"; $ArgsList += $DataDir }

node @ArgsList
