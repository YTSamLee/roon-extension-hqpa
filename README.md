# Roon Extension HQPA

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

## Installation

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

After the extension starts and registers with Roon, open **Roon \>
Settings \> Extensions** and enable **HQPlayer Assistant**. The
extension must be enabled in Roon before it can be used.

The Gateway listens on port `9333` by default.

  Service     Address
  ----------- --------------------------------
  HTTP API    `http://localhost:9333`
  WebSocket   `ws://localhost:9333/ws/state`

The extension discovers available Roon Cores and registers with them
automatically.

## Start the Web examples

Start the Gateway first. Then open a second terminal in the project
directory and start the web server:

``` bash
node web/extension-web.js \
  --gateway-host=<Gateway IP> \
  --gateway-port=9333
```

Replace `<Gateway IP>` with the IP address of the machine running the
Gateway. The web server uses this address to connect to the Gateway. Do
not use `127.0.0.1` unless the web server and Gateway are running on the
same machine.

The web server listens on port `9336` by default.

Open the examples in a browser:

  Example              URL
  -------------------- --------------------------------------------
  Roon Gateway         `http://localhost:9336/roon-gateway`
  Roon Playing         `http://localhost:9336/roon-playing`
  Roon Albums          `http://localhost:9336/roon-albums`
  Roon Album Details   `http://localhost:9336/roon-album-details`

If accessing the web examples from another device, replace `localhost`
in the browser URL with the IP address of the machine running the web
server.

## Architecture

``` text
                 Roon Core
                     |
               Roon API / SDK
                     |
              HQPA Gateway
                  :9333
                /       \\
           HTTP API   WebSocket
                \\       /
               Web server
                  :9336
                     |
               Browser pages
          ┌──────────┼──────────┐
       Gateway    Playing    Albums
                              |
                         Album Details
```

The Gateway is responsible for communication with Roon Core. The web
server hosts the browser examples, which obtain Roon data through the
Gateway.

## License

No license has been specified for this repository yet.
