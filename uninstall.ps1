param(
  [switch]$Agy,
  [switch]$Codex,
  [switch]$All,
  [switch]$PurgeData,
  [string]$CodexHome
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ArgsList = @((Join-Path $ScriptDir "scripts/uninstall.mjs"))
if ($All) { $ArgsList += "--all" }
elseif ($Codex) { $ArgsList += "--codex" }
elseif ($Agy) { $ArgsList += "--agy" }
if ($PurgeData) { $ArgsList += "--purge-data" }
if ($CodexHome) { $ArgsList += @("--codex-home", $CodexHome) }

node @ArgsList
