/**
 * roon/roon-client.js
 */

'use strict';


// -----------------------------------------------------------------------------
// 依赖
// -----------------------------------------------------------------------------

const os = require('node:os');
const net = require('node:net');

// -----------------------------------------------------------------------------
// 常量定义
// -----------------------------------------------------------------------------

const ROON_SOOD_SERVICE_ID =
  '00720724-5143-4a9b-abac-0e50cba674bb';

const EXTENSION_CONFIG = Object.freeze({
  extension_id: 'com.hqplayerassistant.gateway',
  display_name: 'roon-extension-hqpa',
  display_version: '2.0.0',
  publisher: 'Roon extension for HQPlayer Assistant',
  email: '563422071@qq.com',
  website: 'https://github.com/YTSamLee'
});

// -----------------------------------------------------------------------------
// 默认依赖
// -----------------------------------------------------------------------------

function loadDependencies(options) {
  return {
    RoonApi: options.RoonApi || require('node-roon-api'),
    RoonApiTransport: options.RoonApiTransport || require('node-roon-api-transport'),
    RoonApiBrowse: options.RoonApiBrowse || require('node-roon-api-browse'),
    RoonApiImage: options.RoonApiImage || require('node-roon-api-image'),
    registry: options.registry || require('./core-registry'),
    sessionModule: options.sessionModule || require('./core-session'),
    state: options.state || require('./roon-state'),
    transport: options.transport || require('./roon-transport'),
    browse: options.browse || require('./roon-browse'),
    os: options.os || os,
    net: options.net || net,
    logger: options.logger || console,
    env: options.env || process.env
  };
}


// -----------------------------------------------------------------------------
// Roon Client 工厂
// -----------------------------------------------------------------------------

// 创建 Roon SDK 客户端；依赖注入用于隔离测试和验证生命周期行为。
function createRoonClient(options = {}) {
  const dependencies = loadDependencies(options);

  const {
    RoonApi,
    RoonApiTransport,
    RoonApiBrowse,
    RoonApiImage,
    registry,
    sessionModule,
    state,
    transport,
    browse,
    os: operatingSystem,
    net: network,
    logger,
    env
  } = dependencies;

  if (typeof RoonApi !== 'function') {
    throw new TypeError('RoonApi constructor is required');
  }

  if (!registry || typeof registry.registerCore !== 'function') {
    throw new TypeError('A valid Core Registry is required');
  }

  if (!sessionModule || typeof sessionModule.createCoreSession !== 'function') {
    throw new TypeError('A valid Core Session module is required');
  }

  if (!state || typeof state.getSnapshot !== 'function') {
    throw new TypeError('A valid Roon State module is required');
  }

  if (!transport || typeof transport.getQueueSnapshot !== 'function') {
    throw new TypeError('A valid Transport adapter is required');
  }

  if (!browse || typeof browse.browseList !== 'function') {
    throw new TypeError('A valid Browse adapter is required');
  }

  // ---------------------------------------------------------------------------
  // 客户端状态
  // ---------------------------------------------------------------------------

  const coreHttpHosts = new WeakMap();
  const session = sessionModule.createCoreSession({
    registry,
    state,
    transport,
    browse,
    image: options.image || require('./roon-image')
  });

  let roonInstance = null;
  let stopping = false;
  let clientGeneration = 0;
  let autoSelectionQueued = false;
  let autoSelectionRequested = false;
  let autoSelectionPromise = Promise.resolve();

  // ---------------------------------------------------------------------------
  // Core 地址处理
  // ---------------------------------------------------------------------------

  // 判断是否为 IPv4 回环地址。
  function isLoopbackHost(host) {
    return host === 'localhost' ||
      (typeof host === 'string' &&
        network.isIPv4(host) &&
        host.startsWith('127.'));
  }

  // 获取本机唯一的非回环 IPv4 地址；多网卡时不猜测出口地址。
  function getLocalHttpHost() {
    const addresses = new Set();

    for (const interfaces of Object.values(operatingSystem.networkInterfaces() || {})) {
      for (const item of interfaces || []) {
        const isIPv4 = item.family === 'IPv4' || item.family === 4;

        if (isIPv4 && !item.internal && network.isIPv4(item.address)) {
          addresses.add(item.address);
        }
      }
    }

    return addresses.size === 1 ? [...addresses][0] : null;
  }

  // 解析 SDK 连接地址和独立的 HTTP 图片访问地址。
  function getCoreAddress(core, httpHost = null) {
    const endpoint = core?.moo?.transport;

    const host = typeof endpoint?.host === 'string'
      ? endpoint.host.trim()
      : '';

    const port = Number(endpoint?.port);

    // SOOD Discovery 地址优先，确保使用实际发现的 Core 网络地址。
    const discoveredHost =
      typeof httpHost === 'string' &&
      network.isIPv4(httpHost.trim()) &&
      !isLoopbackHost(httpHost.trim())
        ? httpHost.trim()
        : '';

    // SOOD 不可用时，回退到 SDK 提供的有效非回环 IPv4。
    const sdkHost =
      network.isIPv4(host) && !isLoopbackHost(host)
        ? host
        : '';

    // SDK 仅返回 Loopback 时，尝试使用本机唯一 IPv4；多网卡不作猜测。
    const localHost = isLoopbackHost(host)
      ? getLocalHttpHost()
      : '';

    const resolvedHttpHost = discoveredHost || sdkHost || localHost || '';

    const validPort =
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65535;

    const address = {
      host: host || null,
      port: validPort ? port : null,
      httpHost: resolvedHttpHost || null,
      imageBaseUrl: null
    };

    if (!validPort || !resolvedHttpHost) {
      return address;
    }

    address.imageBaseUrl =
      `http://${resolvedHttpHost}:${port}/api/image/`;

    return address;
  }

  // ---------------------------------------------------------------------------
  // Core Registry 同步
  // ---------------------------------------------------------------------------

  // 将 Registry 记录同步到现有 JSON 状态快照，保持 V1 HTTP / WebSocket 数据结构。
  function syncCoreState(record) {
    if (!record?.core) {
      return;
    }

    state.upsertCore(record.core, {
      host: record.host,
      port: record.port,
      httpHost: record.httpHost,
      imageBaseUrl: record.imageBaseUrl
    });
  }

  // Registry 新增、更新或连接对象替换时同步公开状态。
  function onRegistryChanged(record) {
    syncCoreState(record);
  }

  // Core 删除时更新公开状态；Session 自身监听同一事件并释放业务服务。
  function onRegistryRemoved(record) {
    state.removeCore(record.coreId);
  }

  const removeRegistryListeners = [
    registry.on(registry.EVENTS?.ADDED || 'core:added', onRegistryChanged),
    registry.on(registry.EVENTS?.UPDATED || 'core:updated', onRegistryChanged),
    registry.on(registry.EVENTS?.REPLACED || 'core:replaced', event => {
      syncCoreState(event.current);
    }),
    registry.on(registry.EVENTS?.REMOVED || 'core:removed', onRegistryRemoved)
  ].filter(listener => typeof listener === 'function');

  // ---------------------------------------------------------------------------
  // SOOD 地址捕获
  // ---------------------------------------------------------------------------

  // 捕获 SDK 发现消息中的 IPv4 地址，供 Core HTTP 服务访问使用。
  function watchSoodAddresses(instance, generation) {
    const sood = instance?._sood;

    if (!sood || typeof sood.on !== 'function') {
      logger.warn('[roon] SOOD address capture unavailable');
      return;
    }

    sood.on('message', message => {
      if (stopping || generation !== clientGeneration) {
        return;
      }

      if (
        message?.props?.service_id !== ROON_SOOD_SERVICE_ID ||
        !message.props.unique_id
      ) {
        return;
      }

      const moo = instance._sood_conns?.[message.props.unique_id];

      const httpHost = typeof message.from?.ip === 'string'
        ? message.from.ip.trim()
        : '';

      if (!moo || !network.isIPv4(httpHost) || isLoopbackHost(httpHost)) {
        return;
      }

      // 保存最新的 Core IPv4。
      // 即使 Core 对象尚未注册，也可以供后续 onCoreFound 使用。
      coreHttpHosts.set(moo, httpHost);

      const core = moo.core;

      if (!core) {
        return;
      }

      const current = registry.getCore(core.core_id);

      // 只更新当前有效的 SDK Core 连接对象。
      if (
        current?.core !== core ||
        current.httpHost === httpHost
      ) {
        return;
      }

      registry.updateCore(
        core.core_id,
        getCoreAddress(core, httpHost)
      );
    });
  }

  // ---------------------------------------------------------------------------
  // Core 自动选择
  // ---------------------------------------------------------------------------

  // 在当前 Active Core 不存在时，依次尝试已发现的 Core。
  function scheduleAutomaticSelection() {
    if (stopping) {
      return autoSelectionPromise;
    }

    if (autoSelectionQueued) {
      autoSelectionRequested = true;
      return autoSelectionPromise;
    }

    const generation = clientGeneration;
    autoSelectionQueued = true;
    autoSelectionRequested = false;

    autoSelectionPromise = Promise.resolve().then(async () => {
      if (stopping || generation !== clientGeneration || session.isActive()) {
        return session.getSessionState();
      }

      let lastError = null;

      for (const record of registry.getCores()) {
        if (stopping || generation !== clientGeneration) {
          break;
        }

        try {
          return await session.activateCore(record.coreId);
        } catch (error) {
          lastError = error;
        }
      }

      if (lastError) {
        throw lastError;
      }

      return session.getSessionState();
    }).catch(error => {
      if (!stopping && generation === clientGeneration) {
        logger.error('[roon] automatic Core activation failed:', error.message);
        state.setError?.(error.message);
      }

      return null;
    }).finally(() => {
      if (generation === clientGeneration) {
        autoSelectionQueued = false;

        if (autoSelectionRequested && !stopping) {
          autoSelectionRequested = false;
          scheduleAutomaticSelection();
        }
      }
    });

    return autoSelectionPromise;
  }

  // ---------------------------------------------------------------------------
  // Core 发现与断开事件
  // ---------------------------------------------------------------------------

  // 注册新发现的 Core；相同 Core ID 的连接对象被替换时重新激活该 Core。
  function onCoreFound(core, generation) {
    if (stopping || generation !== clientGeneration || !core?.core_id) {
      return;
    }

    const previous = registry.getCore(core.core_id);
    const replacedActiveCore = Boolean(
      previous &&
      previous.core !== core &&
      session.getSessionState().activeCoreId === core.core_id
    );

    const httpHost = coreHttpHosts.get(core.moo) || null;
    const record = registry.registerCore(core, getCoreAddress(core, httpHost));

    logger.log(
      `[roon] Core discovered: ${record.displayName} (${record.coreId}) ` +
      `${record.host || '?'}:${record.port || '?'}`
    );

    if (replacedActiveCore) {
      session.activateCore(core.core_id).catch(error => {
        logger.error('[roon] Core reactivation failed:', error.message);
        scheduleAutomaticSelection();
      });
      return;
    }

    scheduleAutomaticSelection();
  }

  // 删除指定 SDK 连接对象；迟到的旧连接断开事件不会删除新连接。
  function onCoreLost(core, generation) {
    if (stopping || generation !== clientGeneration || !core?.core_id) {
      return;
    }

    const wasActiveCore = session.getSessionState().activeCoreId === core.core_id;
    const removed = registry.removeCore(core.core_id, core);
    if (!removed) {
      return;
    }

    logger.log(`[roon] Core lost: ${core.display_name} (${core.core_id})`);

    if (wasActiveCore) {
      // Registry 删除事件已先触发 Session 清理；自动选择排在其后执行。
      scheduleAutomaticSelection();
    }
  }

  // ---------------------------------------------------------------------------
  // SDK 生命周期
  // ---------------------------------------------------------------------------

  // 初始化官方 SDK、注册服务并启动 Core Discovery。
  function startRoonClient() {
    if (roonInstance) {
      return roonInstance;
    }

    stopping = false;
    autoSelectionQueued = false;

    const generation = ++clientGeneration;

    roonInstance = new RoonApi({
      ...EXTENSION_CONFIG,
      core_found: core => onCoreFound(core, generation),
      core_lost: core => onCoreLost(core, generation),
      moo_onerror: moo => {
        if (generation !== clientGeneration || stopping) {
          return;
        }

        const core = moo?.core;
        logger.error(
          '[roon] Core connection error:',
          core ? `${core.display_name} (${core.core_id})` : 'unknown Core'
        );
      }
    });

    roonInstance.init_services({
      required_services: [
        RoonApiTransport,
        RoonApiBrowse,
        RoonApiImage
      ]
    });

    // 先注册 SOOD 监听。
    watchSoodAddresses(roonInstance, generation);

    // 再启动 Core Discovery。
    roonInstance.start_discovery();

    logger.log('[roon] discovery started');

    return roonInstance;
  }

  // 停止 Discovery、释放 Active Session、清理 Registry 并断开 SDK 连接。
  async function stopRoonClient() {
    if (!roonInstance || stopping) {
      return;
    }

    stopping = true;
    clientGeneration++;

    const instance = roonInstance;
    roonInstance = null;

    try {
      instance.stop_discovery?.();
    } catch (error) {
      logger.error('[roon] stop discovery error:', error.message);
    }

    try {
      await session.deactivateCore({
        unsubscribe: false,
        reason: 'Roon client stopped'
      });
    } catch (error) {
      logger.error('[roon] Session cleanup error:', error.message);
    }

    registry.clear();
    state.reset?.();

    try {
      instance.disconnect_all?.();
    } catch (error) {
      logger.error('[roon] disconnect error:', error.message);
    }

    autoSelectionQueued = false;
    autoSelectionRequested = false;
    stopping = false;
  }

  // ---------------------------------------------------------------------------
  // Active Core 接口
  // ---------------------------------------------------------------------------

  // 主动切换 Active Core。
  async function selectCore(coreId) {
    if (typeof coreId !== 'string' || !coreId.trim()) {
      throw new TypeError('core_id must be a non-empty string');
    }

    if (stopping) {
      throw new Error('Roon client is stopping');
    }

    // Session 内部状态包含原始 SDK Core 对象，不能直接作为 HTTP 响应返回。
    await session.activateCore(coreId);

    // 只返回经过 State Store 清理的公开快照。
    return state.getSnapshot();
  }

  // 获取所有已发现 Core 的公开状态。
  function getCoreList() {
    return state.getSnapshot().cores;
  }

  // 获取当前 Active Core 的原始 SDK 对象，保持 V1 调用语义。
  function getActiveCore() {
    return session.getActiveCore()?.core || null;
  }

  // 获取指定 Core 的网络地址。
  function getCoreAddressPublic(coreOrId, httpHost = null) {
    if (typeof coreOrId !== 'string') {
      return getCoreAddress(coreOrId, httpHost);
    }

    const record = registry.getCore(coreOrId);
    return record ? {
      host: record.host,
      port: record.port,
      httpHost: record.httpHost,
      imageBaseUrl: record.imageBaseUrl
    } : null;
  }

  // ---------------------------------------------------------------------------
  // 请求验证与路由
  // ---------------------------------------------------------------------------

  // 验证 Gateway 请求结构。
  function validateMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new TypeError('Expected JSON object');
    }

    const { service, action, params = {}, coreId } = message;

    if (
      typeof service !== 'string' ||
      typeof action !== 'string' ||
      !params ||
      typeof params !== 'object' ||
      Array.isArray(params)
    ) {
      throw new TypeError('Expected service, action and params object');
    }

    if (coreId !== undefined && (typeof coreId !== 'string' || !coreId.trim())) {
      throw new TypeError('coreId must be a non-empty string');
    }

    return { service, action, params, coreId };
  }

  // 确认存在 Active Core，并验证请求指定的 Core ID。
  function requireActive(expectedCoreId) {
    const active = session.getActiveCore();

    if (!active || !active.core) {
      throw Object.assign(new Error('No active Roon Core'), { statusCode: 503 });
    }

    if (expectedCoreId !== undefined && expectedCoreId !== active.coreId) {
      throw Object.assign(new Error('Active Roon Core changed'), { statusCode: 409 });
    }

    return active.core;
  }

  // 验证非空字符串参数。
  function requiredString(value, name) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError(`${name} must be a non-empty string`);
    }

    return value;
  }

  // 创建统一的不支持操作错误。
  function unsupported(serviceName, action, channel) {
    return Object.assign(
      new Error(`Unsupported ${channel}: ${serviceName}.${action}`),
      { statusCode: 400 }
    );
  }

  // 处理只读查询请求。
  async function handleQuery(message) {
    const { service, action, params, coreId } = validateMessage(message);

    if (service === 'state' && action === 'get') {
      return state.getSnapshot();
    }

    if (service === 'core' && action === 'list') {
      return getCoreList();
    }

    if (service === 'core' && action === 'getActive') {
      return getCoreList().find(core => core.coreId === session.getActiveCore()?.coreId) || null;
    }

    if (service === 'queue' && action === 'get') {
      return transport.getQueueSnapshot();
    }

    if (service === 'browse' && ['browse', 'load'].includes(action)) {
      requireActive(coreId);
      return action === 'browse'
        ? browse.browseList(params)
        : browse.loadList(params);
    }

    throw unsupported(service, action, 'query');
  }

  // 处理控制和执行请求。
  async function handleExecute(message) {
    const { service, action, params, coreId } = validateMessage(message);

    if (service === 'core' && action === 'select') {
      return selectCore(params.core_id);
    }

    if (service === 'queue' && action === 'play_from_here') {
      requireActive(coreId);
      return transport.playFromHere(
        requiredString(params.zone_id, 'zone_id'),
        params.queue_item_id
      );
    }

    if (service === 'transport' && action === 'control') {
      requireActive(coreId);

      if (!['play', 'pause', 'playpause', 'stop', 'previous', 'next'].includes(params.control)) {
        throw new TypeError('Invalid control');
      }

      return transport.control(
        requiredString(params.zone_id, 'zone_id'),
        params.control
      );
    }

    if (service === 'transport' && action === 'seek') {
      requireActive(coreId);

      if (
        !['absolute', 'relative'].includes(params.how) ||
        !Number.isFinite(params.seconds) ||
        (params.how === 'absolute' && params.seconds < 0)
      ) {
        throw new TypeError('Invalid seek arguments');
      }

      return transport.seek(
        requiredString(params.zone_id, 'zone_id'),
        params.how,
        params.seconds
      );
    }

    if (service === 'transport' && action === 'change_volume') {
      requireActive(coreId);

      if (
        !['absolute', 'relative', 'relative_step'].includes(params.how) ||
        !Number.isFinite(params.value)
      ) {
        throw new TypeError('Invalid volume arguments');
      }

      return transport.changeVolume(
        requiredString(params.output_id, 'output_id'),
        params.how,
        params.value
      );
    }

    if (service === 'transport' && action === 'change_settings') {
      requireActive(coreId);

      const zoneId = requiredString(params.zone_id, 'zone_id');
      const settings = params.settings;
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new TypeError('Invalid Zone settings');
      }

      const keys = Object.keys(settings);
      if (!keys.length || keys.some(key => !['shuffle', 'loop', 'auto_radio'].includes(key))) {
        throw new TypeError('Invalid Zone settings');
      }
      if ('shuffle' in settings && typeof settings.shuffle !== 'boolean') {
        throw new TypeError('shuffle must be a boolean');
      }
      if ('auto_radio' in settings && typeof settings.auto_radio !== 'boolean') {
        throw new TypeError('auto_radio must be a boolean');
      }
      if ('loop' in settings && !['disabled', 'loop', 'loop_one'].includes(settings.loop)) {
        throw new TypeError('Invalid loop setting');
      }

      return transport.changeSettings(zoneId, settings);
    }

    if (service === 'transport' && action === 'mute') {
      requireActive(coreId);
      const how = params.how;
      if (!['mute', 'unmute'].includes(how)) {
        throw new TypeError('Invalid mute action');
      }
      return transport.muteOutput(
        requiredString(params.output_id, 'output_id'),
        how
      );
    }

    if (service === 'browse' && action === 'browse') {
      requireActive(coreId);
      return browse.browseList(params);
    }

    throw unsupported(service, action, 'execute');
  }

  // ---------------------------------------------------------------------------
  // 资源释放
  // ---------------------------------------------------------------------------

  // 释放客户端事件监听和 Session 管理器。
  async function dispose() {
    await stopRoonClient();

    for (const removeListener of removeRegistryListeners) {
      removeListener();
    }

    await session.dispose();
  }

  // ---------------------------------------------------------------------------
  // 对外接口
  // ---------------------------------------------------------------------------

  return {
    startRoonClient,
    stopRoonClient,
    selectCore,
    getCoreList,
    getActiveCore,
    getCoreAddress: getCoreAddressPublic,
    handleQuery,
    handleExecute,
    getSessionState: session.getSessionState,
    dispose
  };
}


// -----------------------------------------------------------------------------
// 默认客户端实例
// -----------------------------------------------------------------------------

let defaultClient = null;

// 首次调用时创建默认客户端，测试时可直接使用工厂注入依赖。
function getDefaultClient() {
  if (!defaultClient) {
    defaultClient = createRoonClient();
  }

  return defaultClient;
}


// -----------------------------------------------------------------------------
// 模块导出
// -----------------------------------------------------------------------------

module.exports = {
  createRoonClient,

  startRoonClient: (...args) => getDefaultClient().startRoonClient(...args),
  stopRoonClient: (...args) => getDefaultClient().stopRoonClient(...args),
  selectCore: (...args) => getDefaultClient().selectCore(...args),
  getCoreList: (...args) => getDefaultClient().getCoreList(...args),
  getActiveCore: (...args) => getDefaultClient().getActiveCore(...args),
  getCoreAddress: (...args) => getDefaultClient().getCoreAddress(...args),
  handleQuery: (...args) => getDefaultClient().handleQuery(...args),
  handleExecute: (...args) => getDefaultClient().handleExecute(...args)
};
