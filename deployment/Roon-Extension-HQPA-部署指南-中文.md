# Roon Extension HQPA — 二进制发布与部署指南

**支持平台：** Linux x64、Linux ARM64、macOS ARM64、Windows x64

Roon Extension HQPA 是一款独立运行的 Roon Extension，通过 HTTP/WebSocket Gateway 为 HQPlayer Assistant（HQPA）提供 Roon API 接口。

主要功能：

- Roon Core 自动发现、注册与连接管理
- 播放控制及实时播放状态
- 音乐浏览、专辑信息及图片访问
- Zone、Output 和播放队列管理
- HTTP API 与 WebSocket 实时状态推送

## 1. 下载文件

### 二进制安装包

| 平台 | 文件 |
|---|---|
| Linux x64 | `roon-extension-hqpa-linux-x64.tar.gz` |
| Linux ARM64 | `roon-extension-hqpa-linux-arm64.tar.gz` |
| macOS ARM64 | `roon-extension-hqpa-macos-arm64.tar.gz` |
| Windows x64 | `roon-extension-hqpa-win-x64.zip` |

### 安装与卸载脚本

| 平台 | 安装脚本 | 卸载脚本 |
|---|---|---|
| Linux | `install-roon-extension-hqpa-linux.sh` | `uninstall-roon-extension-hqpa-linux.sh` |
| macOS | `install-roon-extension-hqpa-macos.sh` | `uninstall-roon-extension-hqpa-macos.sh` |
| Windows | `install-roon-extension-hqpa-windows.ps1` | `uninstall-roon-extension-hqpa-windows.ps1` |

将对应平台的二进制安装包与安装、卸载脚本放在同一目录。压缩包内应直接包含可执行文件，不带额外父目录。

## 2. 安装部署

### Linux x64 / ARM64

执行：

```bash
chmod +x install-roon-extension-hqpa-linux.sh uninstall-roon-extension-hqpa-linux.sh
sudo ./install-roon-extension-hqpa-linux.sh
```

安装程序自动检测 CPU 架构并选择对应的可执行文件。

- 安装目录：`/opt/roon-extension-hqpa`
- 服务管理：systemd
- 服务名称：`roon-extension-hqpa.service`
- 默认端口：`9333`

### macOS ARM64

执行：

```bash
chmod +x install-roon-extension-hqpa-macos.sh uninstall-roon-extension-hqpa-macos.sh
sudo ./install-roon-extension-hqpa-macos.sh
```

- 安装目录：`/opt/roon-extension-hqpa`
- 服务管理：LaunchDaemon
- 服务名称：`com.roon-extension-hqpa.gateway`
- 默认端口：`9333`

### Windows x64

以管理员身份打开 PowerShell，执行：

```powershell
Set-ExecutionPolicy -Scope Process Bypass -Force
.\install-roon-extension-hqpa-windows.ps1
```

如果 Windows 阻止运行下载的脚本，可先执行：

```powershell
Unblock-File .\install-roon-extension-hqpa-windows.ps1
Unblock-File .\uninstall-roon-extension-hqpa-windows.ps1
```

安装程序自动完成：

- 使用 PowerShell 内置的 `Expand-Archive` 解压 ZIP
- 安装至 `C:\RoonExtensionHQPA`
- 从官方 GitHub Release 下载并校验 WinSW v2.15.0
- 注册 Windows 服务 `RoonExtensionHQPA`

## 3. 服务管理

安装完成后，Gateway 作为后台服务运行。

### Linux

```bash
# 查看状态
sudo systemctl status roon-extension-hqpa

# 启动、停止、重启
sudo systemctl start roon-extension-hqpa
sudo systemctl stop roon-extension-hqpa
sudo systemctl restart roon-extension-hqpa

# 查看实时日志
sudo journalctl -u roon-extension-hqpa -f
```

### macOS

```bash
# 查看状态
sudo launchctl print system/com.roon-extension-hqpa.gateway

# 启动或重启
sudo launchctl kickstart -k system/com.roon-extension-hqpa.gateway

# 停止
sudo launchctl bootout system/com.roon-extension-hqpa.gateway
```

日志位置：

- `/opt/roon-extension-hqpa/logs/gateway.log`
- `/opt/roon-extension-hqpa/logs/gateway-error.log`

### Windows

在管理员 PowerShell 中执行：

```powershell
# 查看状态
Get-Service RoonExtensionHQPA

# 启动、停止、重启
Start-Service RoonExtensionHQPA
Stop-Service RoonExtensionHQPA
Restart-Service RoonExtensionHQPA
```

日志位置：

`C:\RoonExtensionHQPA\logs\`

## 4. 升级与卸载

### 升级

将新版二进制安装包放在对应安装脚本旁边，重新执行该平台的安装命令。

安装程序停止现有服务并替换可执行文件。正常升级时，保留现有 `config.json`，以维持原有 Roon 配对信息。

**如果 Roon Core 发生变化，应清理原有 `config.json`，再启动 Extension，以便重新建立配对关系。**

### 卸载

执行对应平台的卸载脚本：

| 平台 | 卸载命令 |
|---|---|
| Linux | `sudo ./uninstall-roon-extension-hqpa-linux.sh` |
| macOS | `sudo ./uninstall-roon-extension-hqpa-macos.sh` |
| Windows | 管理员 PowerShell 运行 `.\uninstall-roon-extension-hqpa-windows.ps1` |

卸载程序提供三种选择：

1. 删除服务及可执行文件，保留配置和配对信息
2. 完全删除安装目录及所有数据（需要确认）
3. 取消卸载，不进行任何修改

## 5. Gateway 网络配置

默认配置：

| 配置项 | 默认值 |
|---|---|
| 监听地址 | `0.0.0.0` |
| HTTP 端口 | `9333` |
| HTTP API | `http://<Gateway-IP>:9333` |
| WebSocket | `ws://<Gateway-IP>:9333/ws/state` |

`<Gateway-IP>` 是运行 Roon Extension HQPA 的主机 IP，不一定与 Roon Core IP 相同。

如果主机启用了防火墙，需要允许可信局域网内的 TCP `9333` 端口访问，并允许 Roon Core 自动发现所需的网络通信。

## 6. Roon 与 HQPA 配置

Gateway 启动后：

1. 打开 Roon 应用程序。
2. 进入 **Settings → Extensions**。
3. 找到并启用 **Roon Extension for HQPlayer Assistant**。
4. 在 HQPA 中配置 Gateway 地址：

```bash
--roon-extension-address=<Gateway-IP>:9333
```

说明：

- `Gateway-IP` 是运行 Roon Extension HQPA 的主机 IP，而不是必须填写 Roon Core IP。
- Roon Core 通过自动发现连接，无需手动指定 Core 地址。
- Gateway、Roon Core 和 HQPA 可以运行在不同机器上，只要网络互通即可。

### config.json 配对信息

`config.json` 保存 Roon Extension 的配对信息，由 Extension 运行时在安装目录（工作目录）中创建和维护。

- **首次安装：** Extension 自动创建 `config.json`。
- **正常升级：** 保留现有 `config.json`，维持原有配对关系。
- **Roon Core 发生变化：** 清理原有 `config.json`，重新启动 Extension，并在 Roon 的 **Settings → Extensions** 中完成重新启用和配对。
- **完全卸载：** 可选择删除安装目录及配对信息。

不要将某台机器专属的 `config.json` 放入公开发布包。

所有平台均提供独立可执行文件，无需安装 Node.js 或 npm。

## 项目仓库

[GitHub — Roon Extension HQPA](https://github.com/YTSamLee/roon-extension-hqpa)
