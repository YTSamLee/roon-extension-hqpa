/**
 * roon/core-registry.js
 */

'use strict';


// -----------------------------------------------------------------------------
// 依赖
// -----------------------------------------------------------------------------

const { EventEmitter } = require('node:events');


// -----------------------------------------------------------------------------
// 常量定义
// -----------------------------------------------------------------------------

const EVENTS = Object.freeze({
  ADDED: 'core:added',
  UPDATED: 'core:updated',
  REPLACED: 'core:replaced',
  REMOVED: 'core:removed'
});

const ADDRESS_FIELDS = [
  'host',
  'port',
  'httpHost',
  'imageBaseUrl'
];


// -----------------------------------------------------------------------------
// 模块状态
// -----------------------------------------------------------------------------

// 使用 Core ID 作为 Key，保存已发现的 Core。
const cores = new Map();

// 用于通知 Core 注册信息变化。
const emitter = new EventEmitter();


// -----------------------------------------------------------------------------
// 内部辅助函数
// -----------------------------------------------------------------------------

// 验证 Roon Core 对象。
function validateCore(core) {
  if (
    !core ||
    typeof core.core_id !== 'string' ||
    !core.core_id.trim()
  ) {
    throw new TypeError('Invalid Roon Core');
  }
}

// 验证 Core 附加信息。
function validateMetadata(metadata) {
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    Array.isArray(metadata)
  ) {
    throw new TypeError('Invalid Core metadata');
  }
}

// 创建 Core 注册记录。
function createCoreRecord(core, metadata = {}, previous = null) {
  const now = new Date().toISOString();

  const record = {
    coreId: core.core_id,
    core,
    displayName: core.display_name || core.core_id,
    displayVersion: core.display_version || null,
    connected: true,

    host: null,
    port: null,
    httpHost: null,
    imageBaseUrl: null,

    services: {
      transport: Boolean(core.services?.RoonApiTransport),
      browse: Boolean(core.services?.RoonApiBrowse),
      image: Boolean(core.services?.RoonApiImage)
    },

    discoveredAt: previous?.discoveredAt || now,
    updatedAt: now
  };

  for (const field of ADDRESS_FIELDS) {
    record[field] = Object.hasOwn(metadata, field)
      ? metadata[field]
      : previous?.[field] ?? null;
  }

  return record;
}

// 创建公开记录副本，避免外部直接修改 Registry。
function createSnapshot(record) {
  if (!record) {
    return null;
  }

  return {
    ...record,
    services: { ...record.services }
  };
}


// -----------------------------------------------------------------------------
// Core 注册与更新
// -----------------------------------------------------------------------------

// 注册新 Core，或更新已经注册的 Core。
function registerCore(core, metadata = {}) {
  validateCore(core);
  validateMetadata(metadata);

  // 输出 Roon Core 返回的完整注册信息。
  /*
  console.log(
    '[roon:core-registry] Core registration:',
    JSON.stringify(core.registration, null, 2)
  );
  */
 
  const coreId = core.core_id;
  const previous = cores.get(coreId);

  const record = createCoreRecord(
    core,
    metadata,
    previous?.core === core ? previous : null
  );

  cores.set(coreId, record);

  if (!previous) {
    emitter.emit(EVENTS.ADDED, createSnapshot(record));
  } else if (previous.core !== core) {
    emitter.emit(EVENTS.REPLACED, {
      previous: createSnapshot(previous),
      current: createSnapshot(record)
    });
  } else {
    emitter.emit(EVENTS.UPDATED, createSnapshot(record));
  }

  return createSnapshot(record);
}

// 更新已注册 Core 的附加信息。
function updateCore(coreId, metadata = {}) {
  validateMetadata(metadata);

  const record = cores.get(coreId);

  if (!record) {
    return null;
  }

  for (const field of ADDRESS_FIELDS) {
    if (Object.hasOwn(metadata, field)) {
      record[field] = metadata[field];
    }
  }

  record.updatedAt = new Date().toISOString();

  emitter.emit(EVENTS.UPDATED, createSnapshot(record));

  return createSnapshot(record);
}


// -----------------------------------------------------------------------------
// Core 查询
// -----------------------------------------------------------------------------

// 获取指定 Core。
function getCore(coreId) {
  return createSnapshot(cores.get(coreId));
}

// 获取全部已注册 Core。
function getCores() {
  return [...cores.values()].map(createSnapshot);
}

// 判断指定 Core 是否已注册。
function hasCore(coreId) {
  return cores.has(coreId);
}

// 获取已注册 Core 数量。
function getCoreCount() {
  return cores.size;
}


// -----------------------------------------------------------------------------
// Core 删除
// -----------------------------------------------------------------------------

// 删除指定 Core；expectedCore 用于防止旧连接事件误删新连接。
function removeCore(coreId, expectedCore = null) {
  const record = cores.get(coreId);

  if (!record) {
    return false;
  }

  if (expectedCore && record.core !== expectedCore) {
    return false;
  }

  cores.delete(coreId);
  emitter.emit(EVENTS.REMOVED, createSnapshot(record));

  return true;
}

// 清空全部 Core 注册记录。
function clear() {
  for (const coreId of [...cores.keys()]) {
    removeCore(coreId);
  }
}


// -----------------------------------------------------------------------------
// 事件监听
// -----------------------------------------------------------------------------

// 注册事件监听器，并返回取消监听函数。
function on(event, listener) {
  if (typeof listener !== 'function') {
    throw new TypeError('Listener must be a function');
  }

  emitter.on(event, listener);

  return () => off(event, listener);
}

// 取消事件监听。
function off(event, listener) {
  emitter.off(event, listener);
}


// -----------------------------------------------------------------------------
// 模块导出
// -----------------------------------------------------------------------------

module.exports = {
  EVENTS,
  registerCore,
  updateCore,
  removeCore,
  clear,
  getCore,
  getCores,
  hasCore,
  getCoreCount,
  on,
  off
};
