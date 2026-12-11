// gateway-http.js
'use strict';

const { getSnapshot } = require('./roon/roon-state');
const { getQueueSnapshots } = require('./roon/roon-transport');
const { handleQuery, handleExecute } = require('./roon/roon-client');
const imageAdapter = require('./roon/roon-image');

// =========================
// Constants
// =========================

const MAX_BODY = 256 * 1024;
const REQUEST_TIMEOUT = 20000;


// =========================
// CORS
// =========================

// Default accepts same-origin, localhost, private IP and LAN hostnames.
// Explicitly configure additional origins with HQPA_GATEWAY_ORIGINS.
function originAllowed(
  origin,
  host,
  configured = process.env.HQPA_GATEWAY_ORIGINS || ''
) {
  if (!origin) return true;

  try {
    const url = new URL(origin);

    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.origin !== origin
    ) {
      return false;
    }

    // Same host.
    if (url.host === host) return true;

    // Explicitly configured origins.
    const allowed = configured
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);

    if (allowed.includes(origin)) return true;

    const hostname = url.hostname;

    // Localhost.
    if (hostname === 'localhost' || hostname === '[::1]') {
      return true;
    }

    // Private IPv4 addresses.
    const parts = hostname.split('.').map(Number);

    if (
      parts.length === 4 &&
      /^\d+\.\d+\.\d+\.\d+$/.test(hostname) &&
      parts.every(n => n >= 0 && n <= 255)
    ) {
      return (
        parts[0] === 10 ||
        parts[0] === 127 ||
        (parts[0] === 192 && parts[1] === 168) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      );
    }

    // LAN hostnames.
    // Allow single-label hostnames and .local hostnames.
    if (
      !hostname.includes('.') ||
      hostname.toLowerCase().endsWith('.local')
    ) {
      return true;
    }

    return false;

  } catch (_) {
    return false;
  }
}


// =========================
// JSON Response
// =========================

function json(res, status, value) {
  if (res.destroyed || res.writableEnded || res.headersSent) return false;

  let body;

  try {
    // 必须先完成序列化，再发送响应头，避免序列化异常触发二次响应。
    body = JSON.stringify(value);
  } catch (error) {
    status = 500;
    body = JSON.stringify({
      type: 'error',
      error: 'Failed to serialize HTTP response'
    });
  }

  if (res.destroyed || res.writableEnded || res.headersSent) return false;

  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });

  res.end(body);
  return true;
}


// =========================
// JSON Request Body
// =========================

async function readJson(req) {
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      req.headers['content-type'] || ''
    )
  ) {
    throw Object.assign(
      new Error('Content-Type must be application/json'),
      { statusCode: 415 }
    );
  }

  if (Number(req.headers['content-length']) > MAX_BODY) {
    req.resume();

    throw Object.assign(
      new Error('Request body too large'),
      { statusCode: 413 }
    );
  }

  const chunks = await new Promise((resolve, reject) => {
    const buffers = [];
    let size = 0;
    let exceeded = false;

    req.on('data', chunk => {
      if (exceeded) return;

      size += chunk.length;

      if (size > MAX_BODY) {
        exceeded = true;
        buffers.length = 0;

        reject(
          Object.assign(
            new Error('Request body too large'),
            { statusCode: 413 }
          )
        );
      } else {
        buffers.push(chunk);
      }
    });

    req.once('end', () => {
      if (!exceeded) resolve(buffers);
    });

    req.once('error', reject);

    req.once('aborted', () => {
      reject(new Error('Request aborted'));
    });
  });

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (_) {
    throw Object.assign(
      new Error('Invalid JSON'),
      { statusCode: 400 }
    );
  }
}


// =========================
// Request Timeout
// =========================

// 执行请求并限制最大等待时间。
function withTimeout(operation) {
  let timer;

  return Promise.race([
    operation,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(
          Object.assign(
            new Error(
              'Roon request timed out; execution result may be unknown'
            ),
            { statusCode: 504 }
          )
        );
      }, REQUEST_TIMEOUT);
    })
  ]).finally(() => clearTimeout(timer));
}


// -----------------------------------------------------------------------------
// Image HTTP
// -----------------------------------------------------------------------------

// 获取 Roon 图片并返回二进制数据。
async function handleImage(req, res, url) {
  const prefix = '/api/image/';

  let imageKey;

  try {
    imageKey = decodeURIComponent(
      url.pathname.slice(prefix.length)
    );
  } catch (_) {
    return json(res, 400, {
      type: 'error',
      error: 'Invalid image key'
    });
  }

  if (!imageKey || imageKey.length > 4096) {
    return json(res, 400, {
      type: 'error',
      error: 'Invalid image key'
    });
  }

  const params = url.searchParams;

  const options = {};

  const scale = params.get('scale');
  const width = params.get('width');
  const height = params.get('height');
  const format = params.get('format');

  if (scale !== null) {
    if (!['fit', 'fill', 'stretch'].includes(scale)) {
      return json(res, 400, {
        type: 'error',
        error: 'Invalid image scale'
      });
    }

    options.scale = scale;
  }

  if (width !== null || height !== null) {
    const w = Number(width);
    const h = Number(height);

    if (
      !Number.isInteger(w) ||
      !Number.isInteger(h) ||
      w < 1 || w > 4096 ||
      h < 1 || h > 4096
    ) {
      return json(res, 400, {
        type: 'error',
        error: 'Invalid image dimensions'
      });
    }

    options.width = w;
    options.height = h;
  }

  if (scale && (!width || !height)) {
    return json(res, 400, {
      type: 'error',
      error: 'Image scale requires width and height'
    });
  }

  if (format !== null) {
    if (!['image/jpeg', 'image/png'].includes(format)) {
      return json(res, 400, {
        type: 'error',
        error: 'Invalid image format'
      });
    }

    options.format = format;
  }

  const result = await withTimeout(
    imageAdapter.getImage(imageKey, options)
  );

  if (
    !Buffer.isBuffer(result.buffer) ||
    !['image/jpeg', 'image/png'].includes(result.contentType)
  ) {
    throw Object.assign(
      new Error('Invalid image response from Roon'),
      { statusCode: 502 }
    );
  }

  if (res.destroyed || res.writableEnded) return;

  res.writeHead(200, {
    'Content-Type': result.contentType,
    'Content-Length': result.buffer.length,
    'Cache-Control': 'private, max-age=3600',   // 1 小时内直接使用缓存
    //'Cache-Control': 'private, no-cache',     // 每次重新验证
    'X-Content-Type-Options': 'nosniff'
  });

  res.end(result.buffer);
}

// =========================
// HTTP Request Handler
// =========================

async function handleHttp(req, res) {
  try {
    const origin = req.headers.origin;

    // CORS.
    res.setHeader('Vary', 'Origin');

    if (!originAllowed(origin, req.headers.host)) {
      return json(res, 403, {
        type: 'error',
        error: 'Origin not allowed'
      });
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }

    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, OPTIONS'
    );

    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type'
    );


    // Validate request path.
    const path = new URL(req.url, 'http://localhost').pathname;

    if (
      ![
        '/api/state',
        '/api/query',
        '/api/execute',
        '/api/queues'
      ].includes(path) &&
      !path.startsWith('/api/image/')
    ) {
      return json(res, 404, {
        type: 'error',
        error: 'Not found'
      });
    }


    // CORS preflight.
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }


    // Validate request method.
    const method = (
      ['/api/state', '/api/queues'].includes(path) ||
      path.startsWith('/api/image/')
    )
      ? 'GET'
      : 'POST';

    if (req.method !== method) {
      res.setHeader('Allow', `${method}, OPTIONS`);

      return json(res, 405, {
        type: 'error',
        error: 'Method not allowed'
      });
    }


    // State snapshot.
    if (path === '/api/state') {
      return json(res, 200, {
        type: 'response',
        result: getSnapshot()
      });
    }


    // 所有 Zone 的 Queue 快照。
    if (path === '/api/queues') {
      return json(res, 200, { type: 'response', result: getQueueSnapshots() });
    }

    // Roon Image。
    if (path.startsWith('/api/image/')) {
      return await handleImage(req, res, new URL(req.url, 'http://localhost'));
    }

    // Query / Execute.
    const message = await readJson(req);

    const handler = path === '/api/query'
      ? handleQuery
      : handleExecute;

    const result = await withTimeout(handler(message));

    return json(res, 200, {
      id: message.id ?? null,
      type: 'response',
      result: result ?? null
    });

  } catch (error) {
    // 响应头已经发送时不能再写入 JSON 错误响应。
    if (res.headersSent) {
      if (!res.destroyed && !res.writableEnded) {
        res.destroy(error);
      }
      return;
    }

    return json(
      res,
      error.statusCode || (error instanceof TypeError ? 400 : 502),
      {
        type: 'error',
        error: error.message
      }
    );
  }
}


// =========================
// Exports
// =========================

module.exports = {
  handleHttp,
  originAllowed,
  json
};