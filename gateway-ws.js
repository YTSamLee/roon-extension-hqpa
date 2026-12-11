// gateway-ws.js
'use strict';

const WebSocket = require('ws');

const { getSnapshot, onStateChange } = require('./roon/roon-state');
const { getQueueSnapshot, getQueueSnapshots, onQueueChange } = require('./roon/roon-transport');
const { originAllowed } = require('./gateway-http');


// =========================
// Constants
// =========================

const MAX_BUFFERED = 1024 * 1024;


// =========================
// WebSocket Server
// =========================

function startGatewayWs({ server } = {}) {
  if (!server) {
    throw new TypeError('HTTP server required');
  }

  const ws = new WebSocket.Server({
    noServer: true,
    maxPayload: 1024
  });


  // =========================
  // HTTP Upgrade
  // =========================

  function upgrade(req, socket, head) {
    let path;

    try {
      path = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      socket.destroy();
      return;
    }

    if (
      path !== '/ws/state' ||
      !originAllowed(req.headers.origin, req.headers.host)
    ) {
      socket.end(
        `HTTP/1.1 ${path === '/ws/state' ? '403 Forbidden' : '404 Not Found'}\r\nConnection: close\r\n\r\n`
      );

      return;
    }

    ws.handleUpgrade(req, socket, head, client => {
      ws.emit('connection', client, req);
    });
  }

  server.on('upgrade', upgrade);


  // =========================
  // Send / Broadcast
  // =========================

  function send(client, payload) {
    if (client.readyState !== WebSocket.OPEN) return;

    if (client.bufferedAmount > MAX_BUFFERED) {
      client.terminate();
      return;
    }

    client.send(payload, error => {
      if (error) client.terminate();
    });
  }

  function broadcast(event, data) {
    const payload = JSON.stringify({ event, data });

    for (const client of ws.clients) {
      send(client, payload);
    }
  }


  // =========================
  // Client Connection
  // =========================

  ws.on('connection', client => {
    client.on('error', error => {
      console.error('[hqpa-gateway:ws] client error:', error.message);
    });

    client.isAlive = true;

    client.on('pong', () => {
      client.isAlive = true;
    });

    // Initial State snapshot.
    send(client, JSON.stringify({
      event: 'gateway.connected',
      data: getSnapshot()
    }));

    // Initial snapshots: retain the legacy selected Queue and expose all Zone Queues.
    send(client, JSON.stringify({ event: 'roon.queue', data: getQueueSnapshot() }));
    send(client, JSON.stringify({ event: 'roon.queues', data: getQueueSnapshots() }));

    // State socket is read-only. No application requests accepted.
    client.on('message', () => {
      client.close(1008, 'Use HTTP Query/Execute');
    });
  });


  // =========================
  // State / Queue Subscriptions
  // =========================

  const offState = onStateChange(value => {
    broadcast('roon.state', value);
  });

  const offQueue = onQueueChange(value => {
    broadcast('roon.queue', value.queue);
    broadcast('roon.queues', value.queues);
  });


  // =========================
  // Heartbeat
  // =========================

  const heartbeat = setInterval(() => {
    for (const client of ws.clients) {
      if (!client.isAlive) {
        client.terminate();
        continue;
      }

      client.isAlive = false;

      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, 30000);

  heartbeat.unref();


  // =========================
  // Server Events / Cleanup
  // =========================

  ws.on('close', () => {
    clearInterval(heartbeat);

    offState();
    offQueue();

    server.off('upgrade', upgrade);
  });

  ws.on('error', error => {
    console.error('[hqpa-gateway:ws] server error:', error.message);
  });

  return ws;
}


// =========================
// Exports
// =========================

module.exports = {
  startGatewayWs
};