// gateway.js
'use strict';

const http = require('node:http');

const { startRoonClient, stopRoonClient } = require('./roon/roon-client');
const { handleHttp } = require('./gateway-http');
const { startGatewayWs } = require('./gateway-ws');

const HOST = process.env.HQPA_GATEWAY_HOST || '0.0.0.0';
const PORT = Number(process.env.HQPA_GATEWAY_PORT || 9333);


// -----------------------------------------------------------------------------
// Gateway startup
// -----------------------------------------------------------------------------

async function main() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error('Invalid HQPA_GATEWAY_PORT');
  }

  const server = http.createServer(
    {
      requestTimeout: 30000,
      headersTimeout: 15000
    },
    handleHttp
  );

  const ws = startGatewayWs({ server });

  let closing = false;


  // ---------------------------------------------------------------------------
  // Graceful shutdown
  // ---------------------------------------------------------------------------

  function shutdown(exitCode = 0) {
    if (closing) {
      return;
    }

    closing = true;

    console.log('[hqpa-gateway] shutting down');

    const timer = setTimeout(() => process.exit(exitCode), 3000);
    timer.unref();

    try {
      stopRoonClient();
    } catch (error) {
      console.error('[hqpa-gateway] shutdown error:', error.message);
    }

    for (const client of ws.clients) {
      client.terminate();
    }

    ws.close();

    server.close(() => {
      clearTimeout(timer);
      process.exit(exitCode);
    });

    server.closeAllConnections?.();
  }


  // ---------------------------------------------------------------------------
  // Process signals and server errors
  // ---------------------------------------------------------------------------

  process.once('SIGINT', () => shutdown());
  process.once('SIGTERM', () => shutdown());

  server.on('error', error => {
    console.error('[hqpa-gateway] server error:', error.message);
    shutdown(1);
  });


  // ---------------------------------------------------------------------------
  // HTTP and WebSocket server
  // ---------------------------------------------------------------------------

  server.listen(PORT, HOST, () => {
    console.log(`[hqpa-gateway:http] listening on http://${HOST}:${PORT}`);
    console.log(`[hqpa-gateway:ws] listening on ws://${HOST}:${PORT}/ws/state`);

    try {
      startRoonClient();
    } catch (error) {
      console.error('[hqpa-gateway] Roon startup failed:', error.message);
      shutdown(1);
    }
  });
}


// -----------------------------------------------------------------------------
// Entry point
// -----------------------------------------------------------------------------

main().catch(error => {
  console.error('[hqpa-gateway] startup failed:', error.message);
  process.exitCode = 1;
});