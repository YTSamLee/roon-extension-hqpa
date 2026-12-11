/**
 * roon/roon-state.js
 */

'use strict';

const { eventBus: defaultEventBus, EventName } = require('./event-bus');

function createRoonState(options = {}) {
  const bus = options.eventBus || defaultEventBus;
  const listeners = new Set();
  const state = {
    cores: [],
    activeCoreId: null,
    pendingCoreId: null,
    connection: { status: 'disconnected', switching: false, error: null },
    zones: [],
    outputs: [],
    queues: {},
    lastSnapshotAt: null
  };

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  function getSnapshot() { return clone(state); }
  function getCore(coreId) { return state.cores.find(item => item.coreId === coreId) || null; }

  function emit(change = {}) {
    state.lastSnapshotAt = new Date().toISOString();
    const snapshot = getSnapshot();
    const payload = { ...change, snapshot, timestamp: state.lastSnapshotAt };
    for (const listener of [...listeners]) {
      try { listener(snapshot); }
      catch (error) { console.error('[roon-state] listener error:', error.message); }
    }
    bus.emit(EventName.STATE_CHANGED, payload);
    return snapshot;
  }

  function onStateChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function upsertCore(core, extra = {}) {
    if (!core || !core.core_id) throw new TypeError('A valid Roon Core with core_id is required');
    const record = {
      coreId: core.core_id,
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
        image: Boolean(extra.imageBaseUrl)
      },
      ...extra
    };
    const existing = getCore(core.core_id);
    if (existing) {
      Object.assign(existing, record);
      bus.emit(EventName.CORE_UPDATED, { core: clone(existing) });
    } else {
      state.cores.push(record);
      bus.emit(EventName.CORE_ADDED, { core: clone(record) });
    }
    return emit({ type: 'core:upsert', coreId: core.core_id });
  }

  function updateCore(coreId, patch = {}) {
    const core = getCore(coreId);
    if (!core) return getSnapshot();
    Object.assign(core, patch);
    bus.emit(EventName.CORE_UPDATED, { core: clone(core) });
    return emit({ type: 'core:update', coreId });
  }

  function clearQueues(reason = 'state-cleared') {
    const previous = Object.keys(state.queues);
    state.queues = {};
    for (const zoneId of previous) bus.emit(EventName.QUEUE_UNSUBSCRIBED, { zoneId, reason });
  }

  function clearZoneState(reason = 'zones-cleared') {
    const previous = state.zones;
    state.zones = [];
    state.outputs = [];
    clearQueues(reason);
    for (const zone of previous) bus.emit(EventName.ZONE_REMOVED, { zoneId: zone.zone_id, zone: clone(zone), reason });
  }

  function removeCore(coreId) {
    const existing = getCore(coreId);
    state.cores = state.cores.filter(item => item.coreId !== coreId);
    if (state.pendingCoreId === coreId) {
      state.pendingCoreId = null;
      state.connection.switching = false;
      state.connection.status = state.activeCoreId ? 'connected' : 'disconnected';
    }
    if (state.activeCoreId === coreId) {
      bus.emit(EventName.CORE_DEACTIVATED, { coreId, reason: 'removed' });
      state.activeCoreId = null;
      clearZoneState('core-removed');
      state.connection = { status: 'disconnected', switching: false, error: null };
      bus.emit(EventName.CORE_DISCONNECTED, { coreId, reason: 'removed' });
    }
    if (existing) bus.emit(EventName.CORE_REMOVED, { core: clone(existing) });
    return emit({ type: 'core:remove', coreId });
  }

  function beginSwitch(coreId) {
    if (typeof coreId !== 'string' || !coreId.trim()) throw new TypeError('coreId must be a non-empty string');
    const previousCoreId = state.activeCoreId;
    state.pendingCoreId = coreId;
    state.connection = { status: 'switching', switching: true, error: null };
    clearZoneState('core-switching');
    bus.emit(EventName.CORE_SWITCHING, { previousCoreId, coreId });
    if (previousCoreId && previousCoreId !== coreId) bus.emit(EventName.CORE_DEACTIVATED, { coreId: previousCoreId, reason: 'switching' });
    return emit({ type: 'core:switching', coreId, previousCoreId });
  }

  function setSwitching(value, pendingCoreId = null) {
    if (value) return beginSwitch(pendingCoreId);
    state.pendingCoreId = null;
    state.connection.switching = false;
    state.connection.status = state.activeCoreId ? 'connected' : 'disconnected';
    return emit({ type: 'core:switch-settled' });
  }

  function setActiveCore(coreId) {
    if (!getCore(coreId)?.connected) throw new Error(`Core is not available: ${coreId}`);
    const previousCoreId = state.activeCoreId;
    state.activeCoreId = coreId;
    state.pendingCoreId = null;
    state.connection = { status: 'connected', switching: false, error: null };
    if (previousCoreId !== coreId) bus.emit(EventName.CORE_ACTIVATED, { coreId, previousCoreId });
    if (previousCoreId && previousCoreId !== coreId) bus.emit(EventName.CORE_DISCONNECTED, { coreId: previousCoreId, reason: 'replaced' });
    return emit({ type: 'core:active', coreId, previousCoreId });
  }

  function clearActiveCore(error = null) {
    const previousCoreId = state.activeCoreId;
    state.activeCoreId = null;
    state.pendingCoreId = null;
    state.connection = { status: 'disconnected', switching: false, error: error ? String(error) : null };
    if (previousCoreId) {
      bus.emit(EventName.CORE_DEACTIVATED, { coreId: previousCoreId, reason: 'cleared' });
      bus.emit(EventName.CORE_DISCONNECTED, { coreId: previousCoreId, error: error ? String(error) : null });
    }
    clearZoneState('core-disconnected');
    return emit({ type: 'core:clear', coreId: previousCoreId });
  }

  function failSwitch(error, activeCoreId = state.activeCoreId) {
    state.pendingCoreId = null;
    state.activeCoreId = getCore(activeCoreId)?.connected ? activeCoreId : null;
    state.connection = { status: state.activeCoreId ? 'connected' : 'disconnected', switching: false, error: error ? String(error) : null };
    if (!state.activeCoreId) clearZoneState('switch-failed');
    return emit({ type: 'core:switch-failed', error: error ? String(error) : null });
  }

  function setZones(zones) {
    const next = Array.isArray(zones) ? clone(zones) : [];
    const oldById = new Map(state.zones.map(zone => [zone.zone_id, zone]));
    const nextById = new Map(next.filter(zone => zone?.zone_id).map(zone => [zone.zone_id, zone]));
    for (const [zoneId, oldZone] of oldById) {
      if (!nextById.has(zoneId)) {
        bus.emit(EventName.ZONE_REMOVED, { zoneId, zone: clone(oldZone) });
        delete state.queues[zoneId];
        bus.emit(EventName.QUEUE_UNSUBSCRIBED, { zoneId, reason: 'zone-removed' });
      }
    }
    for (const [zoneId, zone] of nextById) {
      const oldZone = oldById.get(zoneId);
      if (!oldZone) bus.emit(EventName.ZONE_ADDED, { zoneId, zone: clone(zone) });
      else if (JSON.stringify(oldZone) !== JSON.stringify(zone)) bus.emit(EventName.ZONE_UPDATED, { zoneId, zone: clone(zone), previous: clone(oldZone) });
    }
    state.zones = next;
    state.outputs = next.flatMap(zone => Array.isArray(zone?.outputs) ? zone.outputs : []);
    return emit({ type: 'zones:replace', zoneIds: [...nextById.keys()] });
  }

  function setOutputs(outputs) {
    state.outputs = clone(Array.isArray(outputs) ? outputs : []);
    return emit({ type: 'outputs:replace' });
  }

  function getQueue(zoneId) { return clone(state.queues[zoneId] || null); }
  function getQueues() { return clone(state.queues); }

  function setQueue(zoneId, queue) {
    if (typeof zoneId !== 'string' || !zoneId.trim()) throw new TypeError('zoneId must be a non-empty string');
    if (!queue || typeof queue !== 'object' || Array.isArray(queue)) throw new TypeError('queue must be an object');
    const previous = state.queues[zoneId] || null;
    state.queues[zoneId] = { ...clone(queue), zoneId, updatedAt: new Date().toISOString() };
    const event = previous ? EventName.QUEUE_UPDATED : EventName.QUEUE_SUBSCRIBED;
    bus.emit(event, { zoneId, queue: clone(state.queues[zoneId]), previous: clone(previous) });
    return emit({ type: 'queue:set', zoneId });
  }

  function removeQueue(zoneId, reason = 'unsubscribed') {
    const previous = state.queues[zoneId];
    if (!previous) return getSnapshot();
    delete state.queues[zoneId];
    bus.emit(EventName.QUEUE_UNSUBSCRIBED, { zoneId, queue: clone(previous), reason });
    return emit({ type: 'queue:remove', zoneId });
  }

  function setError(error) {
    state.connection.error = error ? String(error) : null;
    return emit({ type: 'connection:error' });
  }

  function reset() {
    state.cores = [];
    clearActiveCore();
    clearQueues('reset');
    return emit({ type: 'state:reset' });
  }

  return {
    getSnapshot, onStateChange, upsertCore, updateCore, removeCore,
    beginSwitch, setSwitching, setActiveCore, clearActiveCore, failSwitch,
    setZones, setOutputs, setQueue, getQueue, getQueues, removeQueue,
    setError, reset
  };
}

const defaultState = createRoonState();
module.exports = { ...defaultState, createRoonState };
