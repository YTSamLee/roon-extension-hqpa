// extension-web.js
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');


// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

// 读取命令行参数。
// 支持格式：--name=value。
function getArg(name) {
  const prefix = `--${name}=`;
  const arg = process.argv.find(value => value.startsWith(prefix));

  return arg ? arg.slice(prefix.length) : null;
}

// Extension Web 监听地址。
// 优先级：命令行参数 > 环境变量 > 默认值。
// 0.0.0.0 表示监听所有 IPv4 网络接口。
const HOST =
  getArg('host') ||
  process.env.HQPA_EXTENSION_WEB_HOST ||
  '0.0.0.0';

// Extension Web 监听端口，默认 9336。
const PORT = Number(
  getArg('port') ||
  process.env.HQPA_EXTENSION_WEB_PORT ||
  9336
);

// Roon Gateway 主机地址。
// 必须通过命令行参数或环境变量提供。
const GATEWAY_HOST =
  getArg('gateway-host') ||
  process.env.HQPA_GATEWAY_HOST ||
  '';

// Roon Gateway 服务端口。
// 必须通过命令行参数或环境变量提供。
const GATEWAY_PORT = Number(
  getArg('gateway-port') ||
  process.env.HQPA_GATEWAY_PORT ||
  ''
);

// Gateway HTTP 和 WebSocket 地址。
const GATEWAY_HTTP_URL =
  `http://${GATEWAY_HOST}:${GATEWAY_PORT}`;

const GATEWAY_WS_URL =
  `ws://${GATEWAY_HOST}:${GATEWAY_PORT}/ws/state`;

// 前端静态资源目录。
const PUBLIC_DIR = path.join(__dirname, 'public');


// -----------------------------------------------------------------------------
// Page Routes
// -----------------------------------------------------------------------------

const PAGE_ROUTES = {
  '/roon-gateway': '/roon-gateway.html',
  '/roon-albums': '/roon-albums.html',
  '/roon-album-details': '/roon-album-details.html'
};


// -----------------------------------------------------------------------------
// MIME Types
// -----------------------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json'
};


// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

// 发送纯文本错误响应。
function sendError(res, status, message) {
  if (res.destroyed || res.writableEnded) return;

  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store'
  });

  res.end(message);
}


// 判断目标路径是否位于指定目录内。
function isInsideDirectory(directory, target) {
  return target === directory ||
    target.startsWith(directory + path.sep);
}


// -----------------------------------------------------------------------------
// API Handler
// -----------------------------------------------------------------------------

// 提供前端所需的 Gateway 连接配置。
function handleApi(req, res, pathname) {
  if (pathname !== '/api/roon-extension') {
    return false;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendError(res, 405, 'Method Not Allowed');
    return true;
  }

  const result = {
    roonextension: {
      host: GATEWAY_HOST,
      port: GATEWAY_PORT,
      httpUrl: GATEWAY_HTTP_URL,
      wsUrl: GATEWAY_WS_URL
    }
  };

  const body = JSON.stringify(result);

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  res.end(req.method === 'HEAD' ? undefined : body);

  return true;
}


// -----------------------------------------------------------------------------
// Static File Handler
// -----------------------------------------------------------------------------

async function handleRequest(req, res) {
  let pathname;

  try {
    pathname = decodeURIComponent(
      new URL(req.url, 'http://localhost').pathname
    );
  } catch (_) {
    return sendError(res, 400, 'Bad Request');
  }

  // API 路由。
  if (handleApi(req, res, pathname)) {
    return;
  }

  // 静态文件仅允许 GET 和 HEAD。
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return sendError(res, 405, 'Method Not Allowed');
  }

  // 拒绝无效路径字符。
  if (pathname.includes('\0') || pathname.includes('\\')) {
    return sendError(res, 400, 'Bad Request');
  }

  // 规范化尾部斜杠。
  pathname = pathname.replace(/\/+$/, '') || '/';

  // 根路径默认跳转到 Roon Gateway 页面。
  if (pathname === '/') {
    res.writeHead(302, {
      Location: '/roon-gateway',
      'Cache-Control': 'no-store'
    });

    return res.end();
  }

  // 解析预定义页面路由。
  if (PAGE_ROUTES[pathname]) {
    pathname = PAGE_ROUTES[pathname];
  }

  // 禁止访问隐藏文件。
  if (pathname.split('/').some(part => part.startsWith('.'))) {
    return sendError(res, 404, 'Not Found');
  }

  let filePath = path.resolve(PUBLIC_DIR, '.' + pathname);

  // 防止路径穿越。
  if (!isInsideDirectory(PUBLIC_DIR, filePath)) {
    return sendError(res, 403, 'Forbidden');
  }

  try {
    let stat;

    try {
      stat = await fs.promises.stat(filePath);
    } catch (_) {
      // 支持不带扩展名的 HTML 路由。
      if (!path.extname(filePath)) {
        filePath += '.html';
        stat = await fs.promises.stat(filePath);
      } else {
        throw _;
      }
    }

    // 目录默认查找 index.html。
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = await fs.promises.stat(filePath);
    }

    if (!stat.isFile()) {
      return sendError(res, 404, 'Not Found');
    }

    // 防止通过符号链接访问 public/ 目录以外的文件。
    const realPath = await fs.promises.realpath(filePath);
    const realPublicDir = await fs.promises.realpath(PUBLIC_DIR);

    if (!isInsideDirectory(realPublicDir, realPath)) {
      return sendError(res, 403, 'Forbidden');
    }

    const ext = path.extname(realPath).toLowerCase();

    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      // 开发阶段禁止缓存页面和脚本，避免 HTML 与 JS 版本不一致。
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });

    if (req.method === 'HEAD') {
      return res.end();
    }

    const stream = fs.createReadStream(realPath);

    stream.on('error', error => {
      console.error('[extension-web] file error:', error.message);

      if (!res.headersSent) {
        sendError(res, 500, 'Internal Server Error');
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);

  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return sendError(res, 404, 'Not Found');
    }

    console.error('[extension-web] request error:', error.message);

    return sendError(res, 500, 'Internal Server Error');
  }
}


// -----------------------------------------------------------------------------
// Server
// -----------------------------------------------------------------------------

function startExtensionWeb() {
  // 验证 Extension Web 监听端口。
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error('Invalid extension web port');
  }

  // Gateway Host 和 Port 必须同时提供。
  if (!GATEWAY_HOST) {
    throw new Error('Gateway host is required');
  }

  if (!Number.isInteger(GATEWAY_PORT) ||
      GATEWAY_PORT < 1 ||
      GATEWAY_PORT > 65535) {
    throw new Error('Invalid gateway port');
  }

  // 检查前端静态资源目录。
  if (!fs.existsSync(PUBLIC_DIR)) {
    throw new Error(`Public directory not found: ${PUBLIC_DIR}`);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(error => {
      console.error('[extension-web] handler error:', error.message);
      sendError(res, 500, 'Internal Server Error');
    });
  });

  server.on('error', error => {
    console.error('[extension-web] server error:', error.message);
  });

  server.listen(PORT, HOST, () => {
    console.log(
      `[extension-web] listening on http://${HOST}:${PORT}`
    );

    console.log(
      `[extension-web] Gateway HTTP: ${GATEWAY_HTTP_URL}`
    );

    console.log(
      `[extension-web] Gateway WS: ${GATEWAY_WS_URL}`
    );
  });

  return server;
}


// -----------------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------------

module.exports = {
  startExtensionWeb
};


// -----------------------------------------------------------------------------
// Standalone Execution
// -----------------------------------------------------------------------------

if (require.main === module) {
  startExtensionWeb();
}


/*
启动方式：

1. 指定 Gateway 地址：

   node web/extension-web.js \
     --gateway-host=172.20.10.3 \
     --gateway-port=9333

2. 完整指定 Web 和 Gateway 配置：

   node web/extension-web.js \
     --host=0.0.0.0 \
     --port=9336 \
     --gateway-host=172.20.10.3 \
     --gateway-port=9333


命令行参数：

   --host           Extension Web 监听地址，默认 0.0.0.0
   --port           Extension Web 监听端口，默认 9336
   --gateway-host   Roon Gateway 主机 IP 或域名，必填
   --gateway-port   Roon Gateway 端口，必填

环境变量：

   HQPA_EXTENSION_WEB_HOST
   HQPA_EXTENSION_WEB_PORT
   HQPA_GATEWAY_HOST
   HQPA_GATEWAY_PORT

配置优先级：

   命令行参数 > 环境变量 > 默认值

配置接口：

   GET /api/config

   返回 Gateway HTTP 和 WebSocket 连接地址。

服务地址：

   Extension Web:
   http://<host>:<port>

   Gateway HTTP:
   http://<gateway-host>:<gateway-port>

   Gateway WebSocket:
   ws://<gateway-host>:<gateway-port>/ws/state

说明：

   Extension Web 提供前端页面、静态资源和 Gateway 配置。
   Roon Gateway 独立提供 HTTP API 和 WebSocket 服务。
   Gateway Host 必须使用客户端可以访问的 IP 或主机名。
   不可使用 0.0.0.0 作为客户端连接地址。
*/
