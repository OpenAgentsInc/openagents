# Firm reason: 5 (Windows Service / Scheduled Task OS service installer for native openagents-environment fleet daemon).
<#
.SYNOPSIS
  Installs, inspects, or uninstalls the OpenAgents Zero-VNC Fleet Environment Host Daemon on Windows.
.EXAMPLE
  .\install-host-service.ps1 -Action Install -Origin https://openagents.com -Token $env:OA_DESKTOP_TOKEN -Workspaces "C:\work\openagents"
  .\install-host-service.ps1 -Action Install -DryRun
#>
[CmdletBinding()]
param(
  [ValidateSet("Install", "Uninstall", "Status")]
  [string]$Action = "Install",
  [string]$BinaryPath = "",
  [int]$Port = 47109,
  [string]$Origin = $env:OA_DESKTOP_ORIGIN,
  [string]$Token = $env:OA_DESKTOP_TOKEN,
  [string]$Label = $env:COMPUTERNAME,
  [string]$Workspaces = $env:OA_DESKTOP_WORKSPACES,
  [string]$ServiceName = "OpenAgentsEnvironmentHost",
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$EnvDir = Join-Path (Join-Path $env:USERPROFILE ".openagents") "environment"
$LogDir = Join-Path $EnvDir "logs"
if ([string]::IsNullOrWhiteSpace($BinaryPath)) {
  $BinaryPath = Join-Path (Join-Path (Join-Path $EnvDir "bin") "current") "openagents-host.exe"
}
$Arguments = "supervise --no-relay --tailnet-listen --tailnet-port $Port"
$FleetConfigPath = Join-Path $EnvDir "fleet.json"

function Write-FleetConfig {
  if ([string]::IsNullOrWhiteSpace($Origin) -and [string]::IsNullOrWhiteSpace($Token) -and [string]::IsNullOrWhiteSpace($Workspaces)) {
    return
  }
  $wsList = @()
  if (-not [string]::IsNullOrWhiteSpace($Workspaces)) {
    $wsList = $Workspaces.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }
  } else {
    $wsList = @($env:USERPROFILE)
  }
  $cfg = [ordered]@{
    origin = if ([string]::IsNullOrWhiteSpace($Origin)) { "https://openagents.com" } else { $Origin.TrimEnd("/") }
    token = $Token
    label = if ([string]::IsNullOrWhiteSpace($Label)) { "windows-host" } else { $Label }
    workspaces = $wsList
  }
  if ($DryRun) {
    Write-Output "# [dry-run] Would write fleet configuration to $FleetConfigPath"
    return
  }
  New-Item -ItemType Directory -Force -Path $EnvDir | Out-Null
  $cfg | ConvertTo-Json -Depth 4 | Set-Content -Path $FleetConfigPath -Encoding UTF8
}

switch ($Action) {
  "Install" {
    Write-FleetConfig
    $cmdLine = "`"$BinaryPath`" $Arguments"
    if ($DryRun) {
      Write-Output "# [dry-run] Windows Service / Scheduled Task specification"
      Write-Output "ServiceName: $ServiceName"
      Write-Output "BinaryPathName: $cmdLine"
      Write-Output "StartMode: Automatic"
      Write-Output "LogFile: $(Join-Path $LogDir 'host.log')"
      Write-Output "Recovery: restart/2000/restart/2000/restart/5000"
      exit 0
    }
    if (-not (Test-Path $BinaryPath)) {
      throw "openagents-host binary not found at: $BinaryPath"
    }
    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($isAdmin) {
      if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
        Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
        sc.exe delete $ServiceName | Out-Null
        Start-Sleep -Seconds 1
      }
      New-Service -Name $ServiceName -BinaryPathName $cmdLine -DisplayName "OpenAgents Environment Host Daemon" -StartupType Automatic | Out-Null
      sc.exe failure $ServiceName reset= 86400 actions= restart/2000/restart/2000/restart/5000 | Out-Null
      Start-Service -Name $ServiceName
      Write-Output "Installed and started Windows Service: $ServiceName"
    } else {
      $taskAction = New-ScheduledTaskAction -Execute $BinaryPath -Argument $Arguments
      $taskTrigger = New-ScheduledTaskTrigger -AtLogOn
      $taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
      Register-ScheduledTask -TaskName $ServiceName -Action $taskAction -Trigger $taskTrigger -Settings $taskSettings -Force | Out-Null
      Start-ScheduledTask -TaskName $ServiceName
      Write-Output "Installed and started user Scheduled Task: $ServiceName"
    }
  }
  "Uninstall" {
    if ($DryRun) {
      Write-Output "# [dry-run] Would stop and remove Windows Service / Scheduled Task: $ServiceName"
      exit 0
    }
    if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
      Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
      sc.exe delete $ServiceName | Out-Null
    }
    if (Get-ScheduledTask -TaskName $ServiceName -ErrorAction SilentlyContinue) {
      Stop-ScheduledTask -TaskName $ServiceName -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $ServiceName -Confirm:$false
    }
    Write-Output "Uninstalled $ServiceName"
  }
  "Status" {
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc) {
      Write-Output "service: $($svc.Name) status=$($svc.Status)"
    } else {
      $task = Get-ScheduledTask -TaskName $ServiceName -ErrorAction SilentlyContinue
      if ($task) {
        Write-Output "task: $($task.TaskName) state=$($task.State)"
      } else {
        Write-Output "service: $ServiceName (not installed)"
      }
    }
  }
}
