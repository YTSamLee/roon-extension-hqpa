# Roon Extension HQPA

[English](README.md) | [简体中文](README-中文.md)

一个通用型 Roon Extension，提供 HTTP/WebSocket Gateway，以及用于与 Roon API 交互的浏览器端 Web 示例。

项目将 Roon Core 通信与 Web 界面分离。Gateway 负责 Core 发现、注册、连接生命周期管理、Transport、Browse、图片访问、Zones、Queues 和状态更新。Web 示例通过 HTTP 和 WebSocket 与 Gateway 通信。

由 ChatGPT 协助开发。

## 组件

### Roon Extension 和 Gateway

Roon Extension 通过官方 Roon Node.js SDK 连接可用的 Roon Core，提供以下功能：

- 自动发现并注册 Roon Core。
- Core 连接及生命周期管理。
- Transport 控制和 Zone 管理。
- Zone Queue 订阅。
- Browse 浏览操作。
- Roon Image 服务访问。
- HTTP API 和 WebSocket 状态更新。

### Web 示例

Web 界面使用 HTML、CSS、JavaScript 和 Bootstrap 构建。

`web/` 目录包含一个独立 Web 服务器和四个浏览器端示例：

| 示例 | 说明 |
|---|---|
| **Roon Gateway** | 显示 Gateway 连接状态、已发现的 Core、当前活动 Core、可用服务、Zones、Queues 及 Gateway 状态。 |
| **Roon Playing** | 显示当前播放曲目及播放信息，并提供播放控制、音量调节、随机播放和重复播放设置。 |
| **Roon Albums** | 提供专辑浏览和选择功能。 |
| **Roon Album Details** | 显示专辑详情，支持播放单首曲目、播放整张专辑，以及将专辑或曲目添加到播放队列。 |

## 项目结构

- `gateway.js` — Gateway 入口文件。
- `gateway-http.js` — HTTP API。
- `gateway-ws.js` — WebSocket 接口。
- `roon/` — Roon SDK 集成及 Core 管理。
- `web/` — 独立 Web 服务器和浏览器端示例。

## 系统要求

- Node.js
- npm
- 网络中可访问的、正在运行的 Roon Core

## 部署示例

`deployment/` 目录提供了将 Roon Extension HQPA Gateway 作为独立服务运行的部署示例和可直接使用的安装资源。

目录内容包括：

- Linux x64、Linux ARM64、macOS ARM64 和 Windows x64 的预编译 Gateway 安装包。
- 各平台对应的安装和卸载脚本。
- 英文和中文部署指南。

使用这些资源可以直接安装 Gateway，无需手动搭建 Node.js 项目。选择适合当前平台的安装包和脚本，并按照 `deployment/` 目录中的对应部署指南操作即可。

如果希望从源码手动安装，请继续参考下方说明。

## 安装（从源码运行）

克隆仓库并安装依赖：

```bash
git clone https://github.com/YTSamLee/roon-extension-hqpa.git
cd roon-extension-hqpa
npm install
```

## 启动 Roon Extension

启动 Gateway：

```bash
npm start
```

Extension 启动并注册到 Roon 后，打开 **Roon > Settings > Extensions**，启用 **HQPlayer Assistant**。必须先在 Roon 中启用该 Extension，之后才能使用。

Gateway 默认监听端口 `9333`。

| 服务 | 地址 |
|---|---|
| HTTP API | `http://localhost:9333` |
| WebSocket | `ws://localhost:9333/ws/state` |

Extension 会自动发现可用的 Roon Core，并向其注册。

## 启动 Web 示例

先启动 Gateway。然后在项目目录中打开第二个终端，启动 Web 服务器：

```bash
node web/extension-web.js \
  --gateway-host=<Gateway IP> \
  --gateway-port=9333
```

将 `<Gateway IP>` 替换为浏览器客户端用于访问 Gateway 所在主机的 IP 地址或主机名。

Web 示例会在浏览器中通过 Gateway 的 HTTP API 和 WebSocket 端点（`/ws/state`）直接连接 Gateway。Web 服务器负责托管示例页面，但不会代理 Gateway 连接。

**重要：** Gateway 地址必须能从浏览器直接访问。如果从其他设备访问示例页面，不要使用 `127.0.0.1`，应使用 Gateway 所在主机的局域网 IP 地址或主机名。

Web 服务器默认监听端口 `9336`。

在浏览器中打开示例：

| 示例 | URL |
|---|---|
| Roon Gateway | `http://localhost:9336/roon-gateway` |
| Roon Playing | `http://localhost:9336/roon-playing` |
| Roon Albums | `http://localhost:9336/roon-albums` |
| Roon Album Details | `http://localhost:9336/roon-album-details` |

如果从其他设备访问 Web 示例，请将 `localhost` 替换为运行 Web 服务器的主机 IP 地址或主机名。

## 架构

```text
                  Roon Core
                      |
                Roon API / SDK
                      |
                HQPA Gateway
                   :9333
                  /     \\
             HTTP API  WebSocket
                  \\\\     /
               Browser pages
                      |
                 Web Server
                   :9336
                      |
                 Static files
```

Gateway 通过 Roon API 与 Roon Core 通信。Web 服务器托管浏览器端示例并提供静态资源。浏览器客户端通过 HTTP 和 WebSocket 直接与 Gateway 通信。

## 许可证

本仓库尚未指定许可证。
