/**
 * roon/core-session.js
 */

'use strict';


// -----------------------------------------------------------------------------
// 依赖
// -----------------------------------------------------------------------------

const { EventEmitter } = require('node:events');
const { EventName, eventBus: defaultEventBus } = require('./event-bus');



// -----------------------------------------------------------------------------
// 常量定义
// -----------------------------------------------------------------------------

const EVENTS = Object.freeze({
  SWITCHING: 'session:switching',
  ACTIVE: 'session:active',
  INACTIVE: 'session:inactive',
  ERROR: 'session:error',
  DISCONNECTED: 'session:disconnected',
  RECONNECTED: 'session:reconnected'
});


// -----------------------------------------------------------------------------
// Core Session 工厂
// -----------------------------------------------------------------------------

// 创建独立的 Active Core Session 管理器，允许测试时注入 Registry 和服务适配器。
function createCoreSession(options = {}) {
  const registry = options.registry || require('./core-registry');
  const state = options.state || require('./roon-state');
  const transport = options.transport || require('./roon-transport');
  const browse = options.browse || require('./roon-browse');
  const image = options.image || require('./roon-image');
  const eventBus = options.eventBus || defaultEventBus;
  if (!registry || typeof registry.getCore !== 'function') {
    throw new TypeError('A valid Core Registry is required');
  }

  if (!transport || typeof transport.attach !== 'function' || typeof transport.detach !== 'function') {
    throw new TypeError('A valid Transport adapter is required');
  }

  if (!browse || typeof browse.attach !== 'function' || typeof browse.detach !== 'function') {
    throw new TypeError('A valid Browse adapter is required');
  }

  if (!image || typeof image.attach !== 'function' || typeof image.detach !== 'function') {
    throw new TypeError('A valid Image adapter is required');
  }

  // ---------------------------------------------------------------------------
  // Session 状态
  // ---------------------------------------------------------------------------

  const emitter = new EventEmitter();

  let activeRecord = null;
  let generation = 0;
  let operationQueue = Promise.resolve();
  let disposed = false;


  // ---------------------------------------------------------------------------
  // 内部辅助函数
  // ---------------------------------------------------------------------------

  // 获取 Registry 中最新的 Core 记录，并确认 SDK 连接对象没有被替换。
  function isRegistered(record) {
    if (!record) {
      return false;
    }

    const current = registry.getCore(record.coreId);

    return Boolean(
      current &&
      current.connected !== false &&
      current.core === record.core
    );
  }

  // 判断指定 Session 是否仍然有效。
  function isCurrent(sessionGeneration, coreId = null) {
    if (disposed || sessionGeneration !== generation || !activeRecord) {
      return false;
    }

    return coreId === null || activeRecord.coreId === coreId;
  }

  // 更新外部状态快照；状态模块不参与 Session 的资源管理。
  function updateState(method, ...args) {
    if (typeof state?.[method] === 'function') {
      return state[method](...args);
    }

    return null;
  }

  // 分别释放服务，避免一个 Adapter 的清理异常阻断另一个 Adapter。
  function detachServices({ unsubscribe = true } = {}) {
    const errors = [];

    try {
      transport.detach({ unsubscribe });
    } catch (error) {
      errors.push(error);
      console.error('[roon:session] Transport detach failed:', error.message);
    }

    try {
      browse.detach();
    } catch (error) {
      errors.push(error);
      console.error('[roon:session] Browse detach failed:', error.message);
    }

    try {
      image.detach();
    } catch (error) {
      errors.push(error);
      console.error('[roon:session] Image detach failed:', error.message);
    }

    return errors;
  }

  // 将切换操作放入队列，确保同一时间只执行一次 Session 切换。
  function enqueue(operation) {
    const result = operationQueue.then(() => {
      if (disposed) {
        throw new Error('Core Session is disposed');
      }

      return operation();
    });

    operationQueue = result.catch(() => {});

    return result;
  }


  // ---------------------------------------------------------------------------
  // Session 生命周期
  // ---------------------------------------------------------------------------

  // 释放当前 Active Core，并使旧 Session 的异步回调失效。
  function deactivateCurrent({ unsubscribe = true, reason = null, disconnected = false } = {}) {
    if (!activeRecord) {
      return null;
    }

    const previous = activeRecord;

    generation++;
    activeRecord = null;

    detachServices({ unsubscribe });
    updateState('clearActiveCore', reason);

    const snapshot = {
      coreId: previous.coreId,
      generation,
      reason
    };

    emitter.emit(EVENTS.INACTIVE, snapshot);
    eventBus.emit(disconnected ? EventName.CORE_DISCONNECTED : EventName.CORE_DEACTIVATED, snapshot);
    if (disconnected) emitter.emit(EVENTS.DISCONNECTED, snapshot);

    return snapshot;
  }

  // 激活指定 Core，并在失败时尝试恢复之前仍然可用的 Core。
  function activateCore(coreId) {
    if (typeof coreId !== 'string' || !coreId.trim()) {
      return Promise.reject(new TypeError('coreId must be a non-empty string'));
    }

    return enqueue(async () => {
      const target = registry.getCore(coreId);

      if (!target || target.connected === false || !target.core) {
        throw new Error(`Roon Core is not available: ${coreId}`);
      }

      if (activeRecord?.coreId === coreId && activeRecord.core === target.core) {
        return getSessionState();
      }

      const previous = activeRecord;
      const previousIsAvailable = isRegistered(previous);
      const nextGeneration = ++generation;

      updateState('beginSwitch', coreId);
      const switching = {
        fromCoreId: previous?.coreId || null,
        toCoreId: coreId,
        generation: nextGeneration
      };
      emitter.emit(EVENTS.SWITCHING, switching);
      eventBus.emit(EventName.CORE_SWITCHING, switching);

      // 切换前释放旧服务；旧 Core 仍连接时可以正常取消订阅。
      activeRecord = null;

      if (previous) {
        detachServices({ unsubscribe: previousIsAvailable });
        const deactivated = {
          coreId: previous.coreId,
          generation: nextGeneration,
          reason: `Active Core switched to ${coreId}`
        };
        emitter.emit(EVENTS.INACTIVE, deactivated);
        eventBus.emit(EventName.CORE_DEACTIVATED, deactivated);
      }

      try {
        await transport.attach(target.core);
        await browse.attach(target.core);
        image.attach(target.core);

        // 初始化期间 Core 可能断开或被同 ID 的新连接对象替换。
        if (disposed || !isRegistered(target)) {
          throw new Error(`Roon Core disconnected during activation: ${coreId}`);
        }

        activeRecord = target;
        updateState('setActiveCore', coreId);

        const snapshot = getSessionState();

        emitter.emit(EVENTS.ACTIVE, snapshot);
        eventBus.emit(EventName.CORE_ACTIVATED, snapshot);

        if (previous?.coreId === coreId && previous.core !== target.core) {
          const reconnected = { ...snapshot, replacedConnection: true };
          emitter.emit(EVENTS.RECONNECTED, reconnected);
          eventBus.emit(EventName.CORE_RECONNECTED, reconnected);
        }

        return snapshot;

      } catch (error) {
        // 目标 Core 已失效时只清理本地引用，不再向失效连接发送取消订阅请求。
        detachServices({ unsubscribe: isRegistered(target) });
        updateState('setZones', []);

        // 仅当旧 Core 仍是原连接对象时，才尝试恢复旧 Session。
        if (previous && previousIsAvailable && isRegistered(previous) && !disposed) {
          try {
            await transport.attach(previous.core);
            await browse.attach(previous.core);
            image.attach(previous.core);

            if (!isRegistered(previous)) {
              throw new Error(`Previous Roon Core disconnected during restore: ${previous.coreId}`);
            }

            activeRecord = previous;
            updateState('failSwitch', error.message, previous.coreId);

            const restored = getSessionState();
            emitter.emit(EVENTS.ACTIVE, restored);
            eventBus.emit(EventName.CORE_ACTIVATED, { ...restored, restored: true });

          } catch (restoreError) {
            detachServices({ unsubscribe: isRegistered(previous) });
            activeRecord = null;

            const message = `${error.message}; previous Core restore failed: ${restoreError.message}`;
            updateState('clearActiveCore', message);

          }

        } else {
          activeRecord = null;
          updateState('clearActiveCore', error.message);
        }

        emitter.emit(EVENTS.ERROR, {
          coreId,
          generation,
          error: error.message
        });

        throw error;
      }
    });
  }

  // 释放当前 Session；Core 已断开时应传入 unsubscribe: false。
  function deactivateCore({ unsubscribe = true, reason = null, disconnected = false } = {}) {
    return enqueue(() => deactivateCurrent({ unsubscribe, reason, disconnected }));
  }

  // 返回当前 Active Core 的公开记录。
  function getActiveCore() {
    if (!activeRecord) {
      return null;
    }

    const current = registry.getCore(activeRecord.coreId);

    // 同一 Core ID 的 SDK 连接对象被替换后，旧 Session 在新连接完成激活前不可视为 Active。
    return current?.core === activeRecord.core ? current : null;
  }

  // 返回当前 Session 状态。
  function getSessionState() {
    return {
      activeCoreId: activeRecord?.coreId || null,
      activeCore: getActiveCore(),
      generation,
      active: Boolean(activeRecord),
      disposed
    };
  }

  // 判断当前是否存在 Active Core。
  function isActive() {
    return Boolean(activeRecord);
  }

  // 释放 Session 管理器及其事件监听。
  async function dispose() {
    if (disposed) {
      return;
    }

    await enqueue(() => {
      deactivateCurrent({
        unsubscribe: isRegistered(activeRecord),
        reason: 'Core Session disposed'
      });

      detachRegistryListener();
      disposed = true;
      emitter.removeAllListeners();
    }).catch(error => {
      detachRegistryListener();
      disposed = true;
      emitter.removeAllListeners();
      throw error;
    });
  }


  // ---------------------------------------------------------------------------
  // Registry 事件处理
  // ---------------------------------------------------------------------------

  // Active Core 从 Registry 删除时，释放对应 Session，不触发备用 Core 选择。
  const unsubscribeRegistry = typeof registry.on === 'function'
    ? registry.on(registry.EVENTS?.REMOVED || 'core:removed', record => {
      if (activeRecord?.coreId !== record?.coreId) {
        return;
      }

      deactivateCore({
        unsubscribe: false,
        disconnected: true,
        reason: `Active Core disconnected: ${record.displayName || record.coreId}`
      }).catch(error => {
        console.error('[roon:session] Core cleanup failed:', error.message);
      });
    })
    : null;

  // 释放 Registry 事件监听；供上层关闭 Gateway 时调用。
  function detachRegistryListener() {
    if (typeof unsubscribeRegistry === 'function') {
      unsubscribeRegistry();
    }
  }

  // 监听 Session 生命周期事件。
  function on(event, listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('Listener must be a function');
    }

    emitter.on(event, listener);

    return () => off(event, listener);
  }

  // 取消 Session 生命周期事件监听。
  function off(event, listener) {
    emitter.off(event, listener);
  }


  // ---------------------------------------------------------------------------
  // 对外接口
  // ---------------------------------------------------------------------------

  return {
    EVENTS,
    activateCore,
    deactivateCore,
    getActiveCore,
    getSessionState,
    isActive,
    getGeneration: () => generation,
    isCurrent,
    on,
    off,
    detachRegistryListener,
    dispose
  };
}


// -----------------------------------------------------------------------------
// 默认 Session 实例
// -----------------------------------------------------------------------------

let defaultSession = null;

// 首次调用默认接口时再加载 V1 Adapter，便于独立注入依赖进行单元测试。
function getDefaultSession() {
  if (!defaultSession) {
    defaultSession = createCoreSession();
  }

  return defaultSession;
}


// -----------------------------------------------------------------------------
// 模块导出
// -----------------------------------------------------------------------------

module.exports = {
  EVENTS,
  createCoreSession,

  activateCore: (...args) => getDefaultSession().activateCore(...args),
  deactivateCore: (...args) => getDefaultSession().deactivateCore(...args),
  getActiveCore: (...args) => getDefaultSession().getActiveCore(...args),
  getSessionState: (...args) => getDefaultSession().getSessionState(...args),
  isActive: (...args) => getDefaultSession().isActive(...args),
  getGeneration: (...args) => getDefaultSession().getGeneration(...args),
  isCurrent: (...args) => getDefaultSession().isCurrent(...args),
  on: (...args) => getDefaultSession().on(...args),
  off: (...args) => getDefaultSession().off(...args),
  detachRegistryListener: (...args) => getDefaultSession().detachRegistryListener(...args),
  dispose: (...args) => getDefaultSession().dispose(...args)
};
