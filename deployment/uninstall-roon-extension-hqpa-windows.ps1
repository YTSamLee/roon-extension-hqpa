#requires -Version 5.1
<#
Roon Extension HQPA - Windows x64 uninstaller

Run in an elevated PowerShell window:
  .\uninstall-roon-extension-hqpa-windows.ps1

Option 1 preserves config.json (Roon pairing data), gateway.env, logs, and
other files. Option 2 deletes the complete C:\RoonExtensionHQPA directory.
#>

$ErrorActionPreference = 'Stop'

$InstallDir = 'C:\RoonExtensionHQPA'
$ServiceId = 'RoonExtensionHQPA'
$WrapperName = 'roon-extension-hqpa-service.exe'
$WrapperXml = 'roon-extension-hqpa-service.xml'
$BinaryName = 'roon-extension-hqpa-win-x64.exe'

function Write-Info([string]$Message) { Write-Host "[Roon Extension HQPA] $Message" -ForegroundColor Cyan }
function Write-Warn([string]$Message) { Write-Host "[Roon Extension HQPA] WARNING: $Message" -ForegroundColor Yellow }
function Stop-Uninstall([string]$Message) { throw $Message }
function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

try {
    Write-Host ''
    Write-Host 'Roon Extension HQPA Windows Uninstaller'
    Write-Host "Installation directory: $InstallDir"
    Write-Host "Windows service:        $ServiceId"
    Write-Host ''

    if (-not (Test-IsAdministrator)) { Stop-Uninstall 'Administrator privileges are required.' }
    if (Test-Path -LiteralPath $InstallDir) {
        $item = Get-Item -LiteralPath $InstallDir -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            Stop-Uninstall "$InstallDir is a reparse point or symbolic link. Refusing to modify it."
        }
    }

    Write-Host '  1) Remove service and executable; preserve config.json and other data (default)'
    Write-Host "  2) Remove the entire $InstallDir directory, including Roon pairing data"
    Write-Host '  3) Cancel without making changes'
    Write-Host ''
    $choice = Read-Host 'Selection [1]'
    if ([string]::IsNullOrWhiteSpace($choice)) { $choice = '1' }

    switch ($choice) {
        '1' { $RemoveAll = $false }
        '2' {
            $confirm = Read-Host "Type 'DELETE C:\RoonExtensionHQPA' to confirm complete removal"
            if ($confirm -cne 'DELETE C:\RoonExtensionHQPA') {
                Write-Info 'Confirmation did not match. No changes were made.'
                exit 0
            }
            $RemoveAll = $true
        }
        '3' { Write-Info 'Cancelled. No changes were made.'; exit 0 }
        default { Stop-Uninstall 'Invalid selection. No changes were made.' }
    }

    $wrapper = Join-Path $InstallDir $WrapperName
    $service = Get-Service -Name $ServiceId -ErrorAction SilentlyContinue
    if ($service) {
        Write-Info 'Stopping Windows service...'
        if ($service.Status -ne 'Stopped') {
            Stop-Service -Name $ServiceId -Force
            (Get-Service -Name $ServiceId).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(45))
        }

        if (Test-Path -LiteralPath $wrapper -PathType Leaf) {
            & $wrapper uninstall
            if ($LASTEXITCODE -ne 0) { Stop-Uninstall "WinSW uninstall failed (exit code $LASTEXITCODE)." }
        }
        else {
            & sc.exe delete $ServiceId | Out-Null
            if ($LASTEXITCODE -ne 0) { Stop-Uninstall "sc.exe delete failed (exit code $LASTEXITCODE)." }
        }

        $deadline = (Get-Date).AddSeconds(20)
        do {
            Start-Sleep -Milliseconds 500
            $service = Get-Service -Name $ServiceId -ErrorAction SilentlyContinue
        } while ($service -and (Get-Date) -lt $deadline)
        if ($service) { Stop-Uninstall "Service $ServiceId is still registered or pending deletion." }
    }
    else {
        Write-Info 'Windows service is not registered.'
    }

    if (Test-Path -LiteralPath $InstallDir -PathType Container) {
        if ($RemoveAll) {
            Remove-Item -LiteralPath $InstallDir -Recurse -Force
            Write-Info "Removed the complete $InstallDir directory, including config.json."
        }
        else {
            foreach ($file in @(
                (Join-Path $InstallDir $BinaryName),
                $wrapper,
                (Join-Path $InstallDir $WrapperXml)
            )) {
                if (Test-Path -LiteralPath $file -PathType Leaf) {
                    Remove-Item -LiteralPath $file -Force
                }
            }
            Write-Info 'Removed executable and service wrapper.'
            Write-Info "Preserved config.json, gateway.env, logs, and all other files in $InstallDir."
        }
    }

    Write-Host ''
    Write-Info 'Windows service uninstallation completed.'
}
catch {
    Write-Host ''
    Write-Host "[Roon Extension HQPA] ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
