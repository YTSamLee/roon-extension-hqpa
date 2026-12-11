// roon-transport.js
'use strict';

const state = require('./roon-state');
const { createZoneManager } = require('./zone-manager');
const { subscriptionManager } = require('./subscription-manager');

const zoneManager = createZoneManager({ state });

const SERVICE = 'com.roonlabs.transport:2';

let transport = null;
let zonesSubscription = null;
let generation = 0;
let coreId = null;
let zones = new Map();

const queues = new Map();
let selectedQueueZoneId = null;
const DEFAULT_QUEUE_MAX_ITEMS = 100;
const queueListeners = new Set();


// -----------------------------------------------------------------------------
// Queue state and notifications
// -----------------------------------------------------------------------------

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function snapshotQueue(record) {
  if (!record) return null;
  const { subscription, ...snapshot } = record;
  return clone(snapshot);
}

function getQueueSnapshot() {
  const selected = selectedQueueZoneId ? queues.get(selectedQueueZoneId) : null;
  return snapshotQueue(selected);
}

function getQueueSnapshots() {
  return Object.fromEntries([...queues].map(([zoneId, record]) => [zoneId, snapshotQueue(record)]));
}

function onQueueChange(listener) {
  if (typeof listener !== 'function') {
    throw new TypeError('Queue listener must be a function');
  }

  queueListeners.add(listener);

  return () => queueListeners.delete(listener);
}

function emitQueue(record = null) {
  const value = record ? snapshotQueue(record) : getQueueSnapshot();

  for (const listener of queueListeners) {
    try {
      listener({ zoneId: record?.zoneId || selectedQueueZoneId, queue: value, queues: getQueueSnapshots() });
    } catch (error) {
      console.error('[roon:queue] listener error:', error.message);
    }
  }

  return value;
}


// -----------------------------------------------------------------------------
// Subscription cleanup
// -----------------------------------------------------------------------------

// This function is only used for deliberate cleanup while the Core connection
// is expected to be usable. Unexpected disconnect paths must use local cleanup.
function unsubscribe(subscription) {
  if (!subscription || typeof subscription.unsubscribe !== 'function') {
    return;
  }

  try {
    subscription.unsubscribe(() => {});
  } catch (error) {
    console.error('[roon:transport] unsubscribe error:', error.message);
  }
}

function releaseQueue(zoneId, { unsubscribe: shouldUnsubscribe = true, reason = 'queue-released' } = {}) {
  const record = queues.get(zoneId);
  if (!record) return false;

  // 先从索引移除，使迟到回调失效。
  queues.delete(zoneId);
  if (selectedQueueZoneId === zoneId) selectedQueueZoneId = null;

  const managed = subscriptionManager.release(`queue:${zoneId}`, {
    unsubscribe: shouldUnsubscribe,
    reason
  });

  if (!managed && record.subscription && shouldUnsubscribe) {
    unsubscribe(record.subscription);
  }

  state.removeQueue(zoneId, reason);
  emitQueue(record);
  return true;
}

function releaseAllQueues({ unsubscribe: shouldUnsubscribe = true, reason = 'queues-released' } = {}) {
  for (const zoneId of [...queues.keys()]) {
    releaseQueue(zoneId, { unsubscribe: shouldUnsubscribe, reason });
  }
  selectedQueueZoneId = null;
}

function reconcileQueueSubscriptions() {
  if (!transport || !coreId) return;

  const currentZoneIds = new Set(zones.keys());
  for (const zoneId of queues.keys()) {
    if (!currentZoneIds.has(zoneId)) {
      releaseQueue(zoneId, { unsubscribe: true, reason: 'zone-removed' });
    }
  }

  for (const zoneId of currentZoneIds) {
    if (!queues.has(zoneId)) {
      try {
        subscribeQueue(zoneId, DEFAULT_QUEUE_MAX_ITEMS);
      } catch (error) {
        console.error(`[roon:queue] subscription failed for Zone ${zoneId}:`, error.message);
      }
    }
  }
}

function detach({ unsubscribe: shouldUnsubscribe = true } = {}) {
  // Invalidate all callbacks before releasing references or sending requests.
  generation++;

  const subscription = zonesSubscription;
  zonesSubscription = null;
  const previousCoreId = coreId;
  transport = null;

  // Queue subscriptions must be released before the Zones subscription.
  releaseAllQueues({ unsubscribe: shouldUnsubscribe, reason: shouldUnsubscribe ? 'core-detached' : 'core-disconnected' });

  zones.clear();
  zoneManager.clear({ reason: 'transport-detached' });
  coreId = null;

  // When the Core is already offline, local cleanup is sufficient. The Core
  // will release its subscriptions when the underlying connection is closed.
  if (previousCoreId) {
    subscriptionManager.releaseCore(previousCoreId, {
      unsubscribe: shouldUnsubscribe,
      reason: shouldUnsubscribe ? 'core-detached' : 'core-disconnected'
    });
  } else if (subscription && shouldUnsubscribe) {
    unsubscribe(subscription);
  }
}


// -----------------------------------------------------------------------------
// Core attachment and Zones subscription
// -----------------------------------------------------------------------------

function attach(core) {
  // Replacing an existing active adapter is a normal detach operation.
  detach();

  const currentGeneration = generation;
  const service = core?.services?.RoonApiTransport;

  if (!service) {
    throw new Error('Roon Transport service is unavailable');
  }

  // The official subscribe_zones() wrapper does not expose its subscription
  // handle. Use the SDK helper so HQPA can release it during Core switching.
  const moo = core.moo;

  if (typeof moo?._subscribe_helper !== 'function') {
    throw new Error('Unsupported Roon SDK: missing subscription helper');
  }

  transport = service;
  coreId = core.core_id || null;

  try {
    const subscription = moo._subscribe_helper(
      SERVICE,
      'zones',
      (response, data) => {
        if (currentGeneration !== generation) {
          return;
        }

        try {
          if (response === 'Subscribed') {
            if (!Array.isArray(data?.zones)) {
              throw new Error('Invalid Zones subscription snapshot');
            }

            zoneManager.setSnapshot(data.zones, { coreId });
            zones = new Map(zoneManager.getZones().map(zone => [zone.zone_id, zone]));
            reconcileQueueSubscriptions();

          } else if (response === 'Changed') {
            const removed = data?.zones_removed ?? [];
            const added = data?.zones_added ?? [];
            const changed = data?.zones_changed ?? [];
            const seekChanged = data?.zones_seek_changed ?? [];

            if (
              !Array.isArray(removed) ||
              !Array.isArray(added) ||
              !Array.isArray(changed) ||
              !Array.isArray(seekChanged)
            ) {
              throw new Error('Invalid Zones change payload');
            }

            zoneManager.applyChanges({
              zones_removed: removed,
              zones_added: added,
              zones_changed: changed,
              zones_seek_changed: seekChanged
            });
            zones = new Map(zoneManager.getZones().map(zone => [zone.zone_id, zone]));
            reconcileQueueSubscriptions();

          } else {
            const error = `Zones subscription ended: ${response || 'NetworkError'}`;

            // The subscription has ended or the Core connection is unavailable.
            // Do not send unsubscribe over a connection that may already be closed.
            detach({ unsubscribe: false });
            zoneManager.clear({ reason: 'subscription-ended' });
            state.setError(error);

            return;
          }

          // Zone Manager 已同步 State Store。

        } catch (error) {
          const message = `Zones subscription error: ${error.message}`;

          // Malformed data or a failed subscription must not trigger another
          // MOO request from the callback. The connection lifecycle owns cleanup.
          detach({ unsubscribe: false });
          zoneManager.clear({ reason: 'subscription-error' });
          state.setError(message);
        }
      }
    );

    if (typeof subscription?.unsubscribe !== 'function') {
      throw new Error('Zones subscription handle unavailable');
    }

    if (currentGeneration !== generation) {
      unsubscribe(subscription);
      return service;
    }

    subscriptionManager.register({
      id: 'zones',
      type: 'zones',
      coreId,
      generation: currentGeneration,
      subscription
    });
    zonesSubscription = subscription;

  } catch (error) {
    // Setup may have failed after the SDK started the request. Release local
    // references only; avoid a second request during an uncertain setup state.
    detach({ unsubscribe: false });

    throw error;
  }

  return service;
}


// -----------------------------------------------------------------------------
// Transport requests
// -----------------------------------------------------------------------------

function getTransport() {
  if (!transport) {
    throw new Error('Transport is not connected');
  }

  return transport;
}

function invoke(method, ...args) {
  const currentGeneration = generation;
  const service = getTransport();

  if (typeof service[method] !== 'function') {
    return Promise.reject(
      new Error(`Unsupported Transport method: ${method}`)
    );
  }

  return new Promise((resolve, reject) => {
    service[method](...args, error => {
      // Ignore results from a Core that has since been detached or replaced.
      if (currentGeneration !== generation) {
        reject(new Error('Roon Core changed during request'));
        return;
      }

      if (error) {
        reject(new Error(String(error)));
      } else {
        resolve(true);
      }
    });
  });
}

function control(zoneId, action) {
  return invoke('control', zoneId, action);
}

function changeVolume(outputId, how, value) {
  return invoke('change_volume', outputId, how, value);
}

// 修改指定 Zone 的播放设置。
function changeSettings(zoneId, settings) {
  const zone = zones.get(zoneId);
  if (!zone) throw new Error('Zone is not available');
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new TypeError('Invalid Zone settings');
  }
  return invoke('change_settings', zone, settings);
}

// 对指定 Output 执行静音或取消静音。
function muteOutput(outputId, how) {
  if (!['mute', 'unmute'].includes(how)) {
    throw new TypeError('Invalid mute action');
  }

  let output = null;
  for (const zone of zones.values()) {
    output = (zone.outputs || []).find(item => item.output_id === outputId) || null;
    if (output) break;
  }

  if (!output) throw new Error('Output is not available');
  return invoke('mute', output, how);
}

function seek(zoneId, how, seconds) {
  if (!zones.has(zoneId)) {
    throw new Error('Zone is not available');
  }

  const zone = zones.get(zoneId);

  if (!zone.is_seek_allowed) {
    throw new Error('Seek is not allowed for this Zone');
  }

  return invoke('seek', zoneId, how, seconds);
}

// 播放指定 Queue 项目。
function playFromHere(zoneId, queueItemId) {
  const service = getTransport();

  // 检查目标 Zone 是否存在。
  if (!zones.has(zoneId)) {
    throw new Error('Zone is not available');
  }

  // 检查 Queue Item ID 是否有效。
  if (
    typeof queueItemId !== 'number' &&
    (typeof queueItemId !== 'string' || !queueItemId.trim())
  ) {
    throw new TypeError('Invalid queue_item_id');
  }

  // 检查目标 Zone 是否已建立 Queue 订阅。
  const queue = queues.get(zoneId);
  if (!queue || queue.status !== 'subscribed') {
    throw new Error('Queue is not subscribed for this Zone');
  }

  // 检查目标歌曲是否仍存在于当前 Queue 中。
  const exists = queue.items.some(
    item => item.queue_item_id === queueItemId
  );

  if (!exists) {
    throw new Error('Queue item is not available');
  }

  // 保存当前 Core Session 代数，用于检测 Core 切换。
  const currentGeneration = generation;

  // 通过官方 SDK 发送播放命令，不等待 RPC 完成回调。
  // Roon Core 后续通过 Queue 和 Zone 订阅推送播放状态变化。
  service.play_from_here(zoneId, queueItemId);

  // 检查命令发送期间 Core Session 是否发生变化。
  if (currentGeneration !== generation) {
    throw new Error('Roon Core changed during request');
  }

  // 返回 true 表示命令已提交 SDK，不代表播放已确认成功。
  return true;
}

// playFromHereV1：使用官方 SDK Callback 等待 RPC 响应，保留用于对照。
function playFromHereV1(zoneId, queueItemId) {
  const service = getTransport();

  // 检查目标 Zone 是否存在。
  if (!zones.has(zoneId)) {
    throw new Error('Zone is not available');
  }

  // 检查 Queue Item ID 是否有效。
  if (
    typeof queueItemId !== 'number' &&
    (typeof queueItemId !== 'string' || !queueItemId.trim())
  ) {
    throw new TypeError('Invalid queue_item_id');
  }

  // 检查目标 Zone 是否已建立 Queue 订阅。
  const queue = queues.get(zoneId);
  if (!queue || queue.status !== 'subscribed') {
    throw new Error('Queue is not subscribed for this Zone');
  }

  // 检查目标歌曲是否仍存在于当前 Queue 中。
  const exists = queue.items.some(
    item => item.queue_item_id === queueItemId
  );

  if (!exists) {
    throw new Error('Queue item is not available');
  }

  // 保存当前 Core Session 代数。
  const currentGeneration = generation;

  // 发送播放命令，并等待 Roon RPC 回调。
  return new Promise((resolve, reject) => {
    service.play_from_here(
      zoneId,
      queueItemId,
      (response, body) => {
        // 检查请求期间 Core Session 是否发生变化。
        if (currentGeneration !== generation) {
          reject(new Error('Roon Core changed during request'));
          return;
        }

        // 检查 Roon RPC 是否返回成功。
        if (response?.name !== 'Success') {
          reject(
            new Error(response?.name || 'NetworkError')
          );
          return;
        }

        // RPC 返回成功。
        resolve(true);
      }
    );
  });
}

// -----------------------------------------------------------------------------
// Queue subscription
// -----------------------------------------------------------------------------

// 每个 Zone 独立订阅 Queue；该订阅由 Gateway 管理，不依赖 Web 客户端。
function subscribeQueue(zoneId, maxItems = DEFAULT_QUEUE_MAX_ITEMS) {
  const service = getTransport();
  if (!zones.has(zoneId)) throw new Error('Zone is not available');
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 500) {
    throw new Error('max_item_count must be 1–500');
  }

  const existing = queues.get(zoneId);
  if (existing && existing.maxItems === maxItems && existing.status !== 'error') {
    return clone(existing);
  }
  if (existing) releaseQueue(zoneId, { reason: 'queue-replaced' });

  const currentGeneration = generation;
  const record = {
    coreId, zoneId, maxItems, status: 'subscribing', items: [], error: null,
    updatedAt: new Date().toISOString(), subscription: null
  };
  queues.set(zoneId, record);
  state.setQueue(zoneId, { coreId, zoneId, status: 'subscribing', items: [], error: null });
  emitQueue(record);

  let terminalResponse = false;
  let subscription;
  try {
    subscription = service.subscribe_queue(zoneId, maxItems, (response, data) => {
    if (currentGeneration !== generation || queues.get(zoneId) !== record) return;

    if (response !== 'Subscribed' && response !== 'Changed') {
      terminalResponse = true;
      record.status = 'error';
      record.error = `Queue response: ${response || 'NetworkError'}`;
      record.items = [];
      state.setQueue(zoneId, { coreId, zoneId, status: 'error', items: [], error: record.error });
      subscriptionManager.release(`queue:${zoneId}`, { unsubscribe: false, reason: 'subscription-ended' });
      emitQueue(record);
      return;
    }

    try {
      if (response === 'Subscribed') {
        if (!Array.isArray(data?.items)) throw new Error('Invalid Queue subscription snapshot');
        record.items = data.items.slice(0, maxItems);
        record.status = 'subscribed';
        record.error = null;
      } else if (Array.isArray(data?.items)) {
        record.items = data.items.slice(0, maxItems);
      } else if (Array.isArray(data?.changes)) {
        const next = record.items.slice();
        for (const change of data.changes) {
          const { operation, index } = change || {};
          if (!Number.isInteger(index) || index < 0 || index > next.length) throw new Error('Invalid Queue change index');
          if (operation === 'insert' && Array.isArray(change.items)) next.splice(index, 0, ...change.items);
          else if (operation === 'remove' && Number.isInteger(change.count) && change.count >= 0 && index + change.count <= next.length) next.splice(index, change.count);
          else throw new Error(`Unsupported Queue change: ${operation}`);
        }
        record.items = next.slice(0, maxItems);
      } else {
        throw new Error('Invalid Queue change payload');
      }
      record.updatedAt = new Date().toISOString();
      state.setQueue(zoneId, { coreId, zoneId, status: record.status, items: record.items, error: null });
    } catch (error) {
      record.status = 'error';
      record.error = error.message;
      record.items = [];
      state.setQueue(zoneId, { coreId, zoneId, status: 'error', items: [], error: error.message });
    }
    emitQueue(record);
    });
  } catch (error) {
    record.status = 'error';
    record.error = error.message;
    record.updatedAt = new Date().toISOString();
    state.setQueue(zoneId, { coreId, zoneId, status: 'error', items: [], error: error.message });
    emitQueue(record);
    throw error;
  }

  if (typeof subscription?.unsubscribe !== 'function') {
    queues.delete(zoneId);
    state.removeQueue(zoneId, 'invalid-subscription-handle');
    throw new Error('Queue subscription handle unavailable');
  }

  record.subscription = subscription;
  if (!terminalResponse && queues.get(zoneId) === record) {
    subscriptionManager.register({
      id: `queue:${zoneId}`, type: 'queue', coreId, zoneId,
      generation: currentGeneration, subscription
    });
  }
  return snapshotQueue(record);
}

function getQueueStatus() {
  return Object.fromEntries([...queues].map(([zoneId, record]) => [zoneId, {
    zoneId, coreId: record.coreId, status: record.status,
    itemCount: record.items.length, error: record.error, updatedAt: record.updatedAt
  }]));
}

function getQueueSubscriptionCount() {
  return [...queues.values()].filter(record => record.status !== 'error').length;
}



// -----------------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------------

module.exports = {
  attach,
  detach,
  getTransport,
  control,
  changeVolume,
  changeSettings,
  muteOutput,
  seek,
  getQueueSnapshot,
  getQueueSnapshots,
  getQueueStatus,
  getQueueSubscriptionCount,
  onQueueChange,
  getSubscriptions: () => subscriptionManager.list(),

  playFromHere,
};