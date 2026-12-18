#requires -Version 5.1
<#
Roon Extension HQPA - Windows x64 installer

Place beside:
  roon-extension-hqpa-win-x64.zip

Run in an elevated PowerShell window:
  .\install-roon-extension-hqpa-windows.ps1

Installs to C:\RoonExtensionHQPA.
Roon pairing data (config.json) is retained during upgrades.
#>

$ErrorActionPreference = 'Stop'

$InstallDir = 'C:\RoonExtensionHQPA'
$ArchiveName = 'roon-extension-hqpa-win-x64.zip'
$BinaryName = 'roon-extension-hqpa-win-x64.exe'
$ServiceId = 'RoonExtensionHQPA'
$ServiceDisplayName = 'Roon Extension HQPA Gateway'
$WrapperName = 'roon-extension-hqpa-service.exe'
$XmlName = 'roon-extension-hqpa-service.xml'
$WinSWVersion = '2.15.0'
$WinSWUrl = 'https://github.com/winsw/winsw/releases/download/v2.15.0/WinSW-x64.exe'
$WinSWSha256 = '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ArchivePath = Join-Path $ScriptDir $ArchiveName
$TempDir = Join-Path ([IO.Path]::GetTempPath()) ("RoonExtensionHQPA-" + [guid]::NewGuid().ToString('N'))

function Write-Info([string]$Message) { Write-Host "[Roon Extension HQPA] $Message" -ForegroundColor Cyan }
function Write-Warn([string]$Message) { Write-Host "[Roon Extension HQPA] WARNING: $Message" -ForegroundColor Yellow }
function Stop-Install([string]$Message) { throw $Message }

function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Test-ValidPort([string]$Value) {
    if ($Value -notmatch '^\d{1,5}$') { return $false }
    $n = [int]$Value
    return ($n -ge 1 -and $n -le 65535)
}
function Invoke-WinSW([string]$Path, [string[]]$Arguments) {
    & $Path @Arguments
    if ($LASTEXITCODE -ne 0) {
        Stop-Install "WinSW failed (exit code $LASTEXITCODE): $($Arguments -join ' ')"
    }
}
function Get-GatewaySettings {
    $settingsPath = Join-Path $InstallDir 'gateway.env'
    if (Test-Path -LiteralPath $settingsPath -PathType Leaf) {
        $hostLine = Get-Content -LiteralPath $settingsPath | Where-Object { $_ -match '^HQPA_GATEWAY_HOST=' } | Select-Object -Last 1
        $portLine = Get-Content -LiteralPath $settingsPath | Where-Object { $_ -match '^HQPA_GATEWAY_PORT=' } | Select-Object -Last 1
        $hostValue = if ($hostLine) { ($hostLine -split '=', 2)[1] } else { '0.0.0.0' }
        $portValue = if ($portLine) { ($portLine -split '=', 2)[1] } else { '9333' }
        if ($hostValue -notin @('0.0.0.0', '127.0.0.1')) { Stop-Install "Invalid HQPA_GATEWAY_HOST in $settingsPath." }
        if (-not (Test-ValidPort $portValue)) { Stop-Install "Invalid HQPA_GATEWAY_PORT in $settingsPath." }
        Write-Info "Preserving existing Gateway settings (port $portValue)."
        return @{ Host = $hostValue; Port = $portValue }
    }

    do {
        $portValue = Read-Host 'Gateway HTTP/WebSocket port [9333]'
        if ([string]::IsNullOrWhiteSpace($portValue)) { $portValue = '9333' }
        if (-not (Test-ValidPort $portValue)) { Write-Warn 'Enter a port from 1 to 65535.' }
    } while (-not (Test-ValidPort $portValue))

    Set-Content -LiteralPath $settingsPath -Value @(
        'HQPA_GATEWAY_HOST=0.0.0.0'
        "HQPA_GATEWAY_PORT=$portValue"
    ) -Encoding ASCII
    return @{ Host = '0.0.0.0'; Port = $portValue }
}

try {
    Write-Host ''
    Write-Host 'Roon Extension HQPA Windows x64 Installer'
    Write-Host "Target directory: $InstallDir"
    Write-Host ''

    if (-not (Test-IsAdministrator)) {
        Stop-Install 'Administrator privileges are required. Open PowerShell as Administrator.'
    }
    if (-not [Environment]::Is64BitOperatingSystem) {
        Stop-Install 'This installer requires 64-bit Windows.'
    }
    $nativeArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($nativeArch -ne 'AMD64') { Stop-Install "Windows x64 is required. Detected: $nativeArch" }
    if (-not (Test-Path -LiteralPath $ArchivePath -PathType Leaf)) {
        Stop-Install "Package not found beside the installer: $ArchivePath"
    }
    if (Test-Path -LiteralPath $InstallDir) {
        $item = Get-Item -LiteralPath $InstallDir -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            Stop-Install "$InstallDir is a reparse point or symbolic link."
        }
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        $found = $false
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName.Contains('/') -or $entry.FullName.Contains('\') -or
                [IO.Path]::IsPathRooted($entry.FullName) -or $entry.FullName -match '(^|[\\/])\.\.([\\/]|$)') {
                Stop-Install "Unexpected path in ZIP package: $($entry.FullName). The archive must contain flat files only."
            }
            if ($entry.FullName -eq $BinaryName) { $found = $true }
        }
        if (-not $found) { Stop-Install "The ZIP does not contain $BinaryName at its root." }
    }
    finally { $zip.Dispose() }

    New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
    $StageDir = Join-Path $TempDir 'package'
    New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $StageDir -Force
    $StagedBinary = Join-Path $StageDir $BinaryName
    if (-not (Test-Path -LiteralPath $StagedBinary -PathType Leaf)) { Stop-Install "Missing extracted executable: $BinaryName" }

    $CurrentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $WrapperPath = Join-Path $InstallDir $WrapperName
    $WrapperDownload = Join-Path $TempDir $WrapperName
    $ExistingService = Get-Service -Name $ServiceId -ErrorAction SilentlyContinue

    if ($ExistingService -and -not (Test-Path -LiteralPath $WrapperPath -PathType Leaf)) {
        Stop-Install "Service $ServiceId exists but its WinSW executable is missing. Resolve the existing service before upgrading."
    }

    $UseExistingWrapper = $false
    if (Test-Path -LiteralPath $WrapperPath -PathType Leaf) {
        $hash = (Get-FileHash -LiteralPath $WrapperPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($hash -eq $WinSWSha256) { $UseExistingWrapper = $true }
    }
    if (-not $UseExistingWrapper) {
        Write-Info "Downloading WinSW v$WinSWVersion..."
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $WinSWUrl -OutFile $WrapperDownload -UseBasicParsing
        $downloadHash = (Get-FileHash -LiteralPath $WrapperDownload -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($downloadHash -ne $WinSWSha256) { Stop-Install 'WinSW SHA-256 verification failed.' }
    }

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $InstallDir 'logs') -Force | Out-Null

    # Keep the service process under the installing user, not LocalSystem.
    & icacls.exe $InstallDir /inheritance:e /grant:r `
        "${CurrentUser}:(OI)(CI)M" '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' /T /C | Out-Null
    if ($LASTEXITCODE -ne 0) { Stop-Install "Could not configure permissions on $InstallDir." }

    if ($ExistingService) {
        Write-Info 'Stopping existing service before upgrade...'
        if ($ExistingService.Status -ne 'Stopped') {
            Stop-Service -Name $ServiceId -Force
            (Get-Service -Name $ServiceId).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(45))
        }
    }

    Copy-Item -LiteralPath $StagedBinary -Destination (Join-Path $InstallDir $BinaryName) -Force
    if (-not $UseExistingWrapper) { Copy-Item -LiteralPath $WrapperDownload -Destination $WrapperPath -Force }

    $gateway = Get-GatewaySettings
    $xmlUser = [System.Security.SecurityElement]::Escape($CurrentUser)
    $xmlHost = [System.Security.SecurityElement]::Escape($gateway.Host)
    $xmlPort = [System.Security.SecurityElement]::Escape($gateway.Port)

    $xml = @"
<?xml version="1.0" encoding="utf-8"?>
<service>
  <id>$ServiceId</id>
  <name>$ServiceDisplayName</name>
  <description>Roon Extension HQPA Gateway</description>
  <executable>%BASE%\$BinaryName</executable>
  <workingdirectory>%BASE%</workingdirectory>
  <env name="HQPA_GATEWAY_HOST" value="$xmlHost" />
  <env name="HQPA_GATEWAY_PORT" value="$xmlPort" />
  <startmode>Automatic</startmode>
  <stoptimeout>15 sec</stoptimeout>
  <onfailure action="restart" delay="5 sec" />
  <logpath>%BASE%\logs</logpath>
  <log mode="roll" />
  <hidewindow>true</hidewindow>
  <serviceaccount>
    <username>$xmlUser</username>
    <prompt>console</prompt>
    <allowservicelogon>true</allowservicelogon>
  </serviceaccount>
</service>
"@
    Set-Content -LiteralPath (Join-Path $InstallDir $XmlName) -Value $xml -Encoding UTF8

    if (-not $ExistingService) {
        Write-Host ''
        Write-Host "WinSW will prompt for the service account password. Use: $CurrentUser" -ForegroundColor Yellow
        Write-Host 'Enter the Windows account password, not the Windows Hello PIN.'
        Invoke-WinSW -Path $WrapperPath -Arguments @('install')
    }

    Invoke-WinSW -Path $WrapperPath -Arguments @('start')

    $deadline = (Get-Date).AddSeconds(30)
    do {
        Start-Sleep -Seconds 2
        $service = Get-Service -Name $ServiceId -ErrorAction SilentlyContinue
        if ($service -and $service.Status -eq 'Running') { break }
    } while ((Get-Date) -lt $deadline)
    if (-not $service -or $service.Status -ne 'Running') { Stop-Install 'The Windows service did not reach Running state. Check C:\RoonExtensionHQPA\logs.' }

    Write-Host ''
    Write-Info 'Installation/upgrade completed.'
    Write-Host "Service:       $ServiceDisplayName ($ServiceId)"
    Write-Host "Run as:        $CurrentUser"
    Write-Host "Install path:  $InstallDir"
    Write-Host "HTTP:          http://<Gateway-IP>:$($gateway.Port)"
    Write-Host "WebSocket:     ws://<Gateway-IP>:$($gateway.Port)/ws/state"
    Write-Host "Pairing data:  $InstallDir\config.json"
    Write-Host "Service logs:  $InstallDir\logs"
    Write-Host ''
    Write-Host 'Commands:'
    Write-Host '  Get-Service RoonExtensionHQPA'
    Write-Host '  Start-Service RoonExtensionHQPA'
    Write-Host '  Stop-Service RoonExtensionHQPA'
    Write-Host '  Restart-Service RoonExtensionHQPA'
}
catch {
    Write-Host ''
    Write-Host "[Roon Extension HQPA] ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
finally {
    if (Test-Path -LiteralPath $TempDir) {
        Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
