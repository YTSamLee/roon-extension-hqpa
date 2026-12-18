# Roon Extension HQPA

[English](README.md) | [简体中文](README-中文.md)

A general-purpose Roon Extension with an HTTP/WebSocket Gateway and
browser-based web examples for interacting with the Roon API.

The project separates Roon Core communication from the web interface.
The Gateway manages Core discovery, registration, connection lifecycle,
Transport, Browse, Image access, Zones, Queues, and state updates. The
web examples communicate with the Gateway over HTTP and WebSocket.

Developed with assistance from ChatGPT.

## Components

### Roon Extension and Gateway

The Roon Extension connects to available Roon Cores through the official
Roon Node.js SDK. It provides:

-   Automatic Roon Core discovery and registration.
-   Core connection and lifecycle management.
-   Transport control and Zone management.
-   Zone Queue subscriptions.
-   Browse operations.
-   Roon Image service access.
-   HTTP API and WebSocket state updates.

### Web examples

The web interfaces are built with HTML, CSS, JavaScript, and Bootstrap.

The `web/` directory contains a standalone web server and four
browser-based examples:

  -----------------------------------------------------------------------
  Example                             Description
  ----------------------------------- -----------------------------------
  **Roon Gateway**                    Displays Gateway connection status,
                                      discovered Cores, the active Core,
                                      available services, Zones, Queues,
                                      and Gateway state.

  **Roon Playing**                    Displays the currently playing
                                      track and playback information,
                                      with playback controls, volume
                                      adjustment, shuffle, and repeat
                                      settings.

  **Roon Albums**                     Provides album browsing and
                                      selection.

  **Roon Album Details**              Displays album details and supports
                                      playing individual tracks, playing
                                      entire albums, and adding albums or
                                      tracks to the playback queue.
  -----------------------------------------------------------------------

## Project Structure

-   `gateway.js` --- Gateway entry point.
-   `gateway-http.js` --- HTTP API.
-   `gateway-ws.js` --- WebSocket interface.
-   `roon/` --- Roon SDK integration and Core management.
-   `web/` --- Standalone web server and browser-based examples.

## Requirements

-   Node.js
-   npm
-   A running Roon Core accessible on the network

## Deployment Examples

The `deployment/` directory contains deployment examples and ready-to-use
installation resources for running Roon Extension HQPA Gateway as a
standalone background service.

It includes:

-   Prebuilt Gateway packages for Linux x64, Linux ARM64, macOS ARM64,
    and Windows x64.
-   Platform-specific installation and uninstallation scripts.
-   Deployment guides in English and Chinese.

These resources allow you to install the Gateway directly without
manually setting up a Node.js project. Select the package and scripts
for your platform, then follow the corresponding guide in
`deployment/`.

To install and run the project from source instead, continue with the
instructions below.

## Installation (from source)

Clone the repository and install the dependencies:

``` bash
git clone https://github.com/YTSamLee/roon-extension-hqpa.git
cd roon-extension-hqpa
npm install
```

## Start the Roon Extension

Start the Gateway:

``` bash
npm start
```

After the extension starts and registers with Roon, open **Roon >
Settings > Extensions** and enable **HQPlayer Assistant**. The
extension must be enabled in Roon before it can be used.

The Gateway listens on port `9333` by default.

  Service     Address
  ----------- --------------------------------
  HTTP API    `http://localhost:9333`
  WebSocket   `ws://localhost:9333/ws/state`

The extension discovers available Roon Cores and registers with them
automatically.

## Start the Web examples

Start the Gateway first. Then open a second terminal in the project directory and start the web server:

```bash
node web/extension-web.js \
  --gateway-host=<Gateway IP> \
  --gateway-port=9333
```

Replace `<Gateway IP>` with the IP address or hostname used by browser clients to reach the machine running the Gateway.

The web examples connect directly to the Gateway from the browser using its HTTP API and WebSocket endpoint (`/ws/state`). The web server hosts the example pages but does not proxy Gateway connections.

**Important:** The Gateway address must be reachable directly from the browser. Do not use `127.0.0.1` when accessing the examples from another device. Use the Gateway machine's LAN IP address or hostname instead.

The web server listens on port `9336` by default.


Open the examples in a browser:

| Example | URL |
|---|---|
| Roon Gateway | `http://localhost:9336/roon-gateway` |
| Roon Playing | `http://localhost:9336/roon-playing` |
| Roon Albums | `http://localhost:9336/roon-albums` |
| Roon Album Details | `http://localhost:9336/roon-album-details` |

If accessing the web examples from another device, replace `localhost` with the IP address or hostname of the machine running the web server.


## Architecture

``` text
                  Roon Core
                      |
                Roon API / SDK
                      |
               HQPA Gateway
                   :9333
                  /     \
             HTTP API  WebSocket
                  \     /
               Browser pages
                      |
                Web Server
                   :9336
                      |
                Static files
```


The Gateway communicates with Roon Core through the Roon API. The web server hosts the browser examples and serves static resources. Browser clients communicate directly with the Gateway through HTTP and WebSocket.


## License

No license has been specified for this repository yet.
