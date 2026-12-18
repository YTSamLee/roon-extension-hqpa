# Roon Extension HQPA — Binary Releases & Deployment Guide

**Supported platforms:** Linux x64, Linux ARM64, macOS ARM64, Windows x64

Roon Extension HQPA is a standalone Roon Extension. It provides an HTTP/WebSocket Gateway that exposes Roon API functionality to HQPlayer Assistant (HQPA).

Key features:

- Automatic Roon Core discovery, registration, and connection management
- Playback control and real-time playback state
- Music browsing, album information, and image access
- Zone, Output, and playback queue management
- HTTP API and real-time WebSocket updates

## 1. Downloads

### Binary packages

| Platform    |                 Package                  |
|-------------|------------------------------------------|
| Linux x64   | `roon-extension-hqpa-linux-x64.tar.gz`   |
| Linux ARM64 | `roon-extension-hqpa-linux-arm64.tar.gz` |
| macOS ARM64 | `roon-extension-hqpa-macos-arm64.tar.gz` |
| Windows x64 | `roon-extension-hqpa-win-x64.zip`        |

### Installers and uninstallers

| Platform|             Installer                     |                    Uninstaller              |
|---------|-------------------------------------------|---------------------------------------------|
| Linux   | `install-roon-extension-hqpa-linux.sh`    | `uninstall-roon-extension-hqpa-linux.sh`    |
| macOS   | `install-roon-extension-hqpa-macos.sh`    | `uninstall-roon-extension-hqpa-macos.sh`    |
| Windows | `install-roon-extension-hqpa-windows.ps1` | `uninstall-roon-extension-hqpa-windows.ps1` |

Place the platform-specific binary package and its installer/uninstaller scripts in the same directory. Each archive must contain the executable at its root, without an additional parent directory.

## 2. Installation

### Linux x64 / ARM64

Run:

```bash
chmod +x install-roon-extension-hqpa-linux.sh uninstall-roon-extension-hqpa-linux.sh
sudo ./install-roon-extension-hqpa-linux.sh
```

The installer detects the CPU architecture and selects the matching executable automatically.

- Installation directory: `/opt/roon-extension-hqpa`
- Service manager: systemd
- Service name: `roon-extension-hqpa.service`
- Default port: `9333`

### macOS ARM64

Run:

```bash
chmod +x install-roon-extension-hqpa-macos.sh uninstall-roon-extension-hqpa-macos.sh
sudo ./install-roon-extension-hqpa-macos.sh
```

- Installation directory: `/opt/roon-extension-hqpa`
- Service manager: LaunchDaemon
- Service label: `com.roon-extension-hqpa.gateway`
- Default port: `9333`

### Windows x64

Open PowerShell as Administrator and run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass -Force
.\install-roon-extension-hqpa-windows.ps1
```

If Windows blocks the downloaded scripts, unblock them first:

```powershell
Unblock-File .\install-roon-extension-hqpa-windows.ps1
Unblock-File .\uninstall-roon-extension-hqpa-windows.ps1
```

The installer:

- Extracts the ZIP using PowerShell's built-in `Expand-Archive`
- Installs to `C:\RoonExtensionHQPA`
- Downloads and verifies WinSW v2.15.0 from its official GitHub release
- Registers the `RoonExtensionHQPA` Windows service

## 3. Service Management

After installation, the Gateway runs as a background service.

### Linux

```bash
# Check status
sudo systemctl status roon-extension-hqpa

# Start, stop, or restart
sudo systemctl start roon-extension-hqpa
sudo systemctl stop roon-extension-hqpa
sudo systemctl restart roon-extension-hqpa

# Follow live logs
sudo journalctl -u roon-extension-hqpa -f
```

### macOS

```bash
# Check status
sudo launchctl print system/com.roon-extension-hqpa.gateway

# Start or restart
sudo launchctl kickstart -k system/com.roon-extension-hqpa.gateway

# Stop
sudo launchctl bootout system/com.roon-extension-hqpa.gateway
```

Log files:

- `/opt/roon-extension-hqpa/logs/gateway.log`
- `/opt/roon-extension-hqpa/logs/gateway-error.log`

### Windows

Run the following commands in an elevated PowerShell window:

```powershell
# Check status
Get-Service RoonExtensionHQPA

# Start, stop, or restart
Start-Service RoonExtensionHQPA
Stop-Service RoonExtensionHQPA
Restart-Service RoonExtensionHQPA
```

Log directory:

`C:\RoonExtensionHQPA\logs\`

## 4. Upgrading and Uninstalling

### Upgrade

Place the new binary package beside the platform installer and run the installation command again.

The installer stops the existing service and replaces the executable. During a normal upgrade, the existing `config.json` is retained to preserve the Roon pairing information.

**If the Roon Core changes, remove the existing `config.json` before restarting the Extension so that it can establish a new pairing.**

### Uninstall

Run the platform-specific uninstaller:

| Platform|                       Command                                                    |
|---------|----------------------------------------------------------------------------------|
| Linux   | `sudo ./uninstall-roon-extension-hqpa-linux.sh`                                  |
| macOS   | `sudo ./uninstall-roon-extension-hqpa-macos.sh`                                  |
| Windows | Run `.\uninstall-roon-extension-hqpa-windows.ps1` in PowerShell as Administrator |

The uninstaller provides three options:

1. Remove the service and executable while preserving configuration and pairing data
2. Completely remove the installation directory and all data (confirmation required)
3. Cancel without making changes

## 5. Gateway Network Configuration

Default settings:

| Setting      | Default                           |
|--------------|-----------------------------------|
| Bind address | `0.0.0.0`                         |
| HTTP port    | `9333`                            |
| HTTP API     | `http://<Gateway-IP>:9333`        |
| WebSocket    | `ws://<Gateway-IP>:9333/ws/state` |

`<Gateway-IP>` is the IP address of the machine running Roon Extension HQPA. It does not have to be the Roon Core IP.

If a host firewall is enabled, allow TCP port `9333` from trusted devices on the local network. Also allow the network traffic required for automatic Roon Core discovery.

## 6. Roon and HQPA Configuration

After the Gateway starts:

1. Open the Roon application.
2. Go to **Settings → Extensions**.
3. Find and enable **Roon Extension for HQPlayer Assistant**.
4. Configure the Gateway address in HQPA:

```bash
--roon-extension-address=<Gateway-IP>:9333
```

Notes:

- `Gateway-IP` is the address of the machine running Roon Extension HQPA; it is not necessarily the Roon Core IP.
- Roon Core is discovered automatically. No Core address needs to be configured manually.
- The Gateway, Roon Core, and HQPA can run on separate machines, provided network connectivity is available between them.

### config.json and Roon Pairing

`config.json` stores Roon Extension pairing information. It is created and maintained by the Extension at runtime in its installation (working) directory.

- **First installation:** The Extension creates `config.json` automatically.
- **Normal upgrade:** Keep the existing `config.json` to preserve the current pairing.
- **Roon Core change:** Remove the existing `config.json`, restart the Extension, and complete the pairing again through **Roon → Settings → Extensions**.
- **Full uninstall:** Choose the option that removes the installation directory and pairing data.

Do not include a machine-specific `config.json` in the public release archive.

All platforms are distributed as standalone executables. Node.js and npm are not required.

## Project Repository

[GitHub — Roon Extension HQPA](https://github.com/YTSamLee/roon-extension-hqpa)
