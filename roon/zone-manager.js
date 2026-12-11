/**
 * roon/zone-manager.js
 */

'use strict';

const { EventName, eventBus: defaultEventBus } = require('./event-bus');

function createZoneManager(options = {}) {
  const state = options.state || require('./roon-state');
  const bus = options.eventBus || defaultEventBus;
  const zones = new Map();
  let coreId = null;
  let generation = 0;

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  function getZone(zoneId) {
    return clone(zones.get(zoneId) || null);
  }

  function getZones() {
    return clone([...zones.values()]);
  }

  function getContext() {
    return { coreId, generation, count: zones.size };
  }

  // 将 Roon Zone 快照作为当前 Active Core 的权威状态。
  function setSnapshot(nextZones, options = {}) {
    if (!Array.isArray(nextZones)) {
      throw new TypeError('Zones snapshot must be an array');
    }

    const next = new Map();
    for (const zone of nextZones) {
      if (!zone || typeof zone.zone_id !== 'string' || !zone.zone_id.trim()) {
        throw new TypeError('Every Zone must have a valid zone_id');
      }
      next.set(zone.zone_id, clone(zone));
    }

    zones.clear();
    for (const [zoneId, zone] of next) zones.set(zoneId, zone);
    if (options.coreId !== undefined) coreId = options.coreId;
    generation++;
    state.setZones(getZones());
    bus.emit(EventName.ZONES_SNAPSHOT, { ...getContext(), zones: getZones() });
    return getZones();
  }

  // 应用 Roon Changed 消息中的增删改及轻量 seek 更新。
  function applyChanges(changes = {}) {
    const removed = changes.zones_removed ?? [];
    const added = changes.zones_added ?? [];
    const updated = changes.zones_changed ?? [];
    const seekChanged = changes.zones_seek_changed ?? [];

    if (![removed, added, updated, seekChanged].every(Array.isArray)) {
      throw new TypeError('Invalid Zones change payload');
    }

    const removedIds = [];
    for (const item of removed) {
      const zoneId = typeof item === 'string' ? item : item?.zone_id;
      if (typeof zoneId === 'string' && zones.delete(zoneId)) removedIds.push(zoneId);
    }

    const addedIds = [];
    const updatedIds = [];
    for (const zone of added) {
      if (!zone || typeof zone.zone_id !== 'string' || !zone.zone_id.trim()) {
        throw new TypeError('Invalid added Zone');
      }
      const existed = zones.has(zone.zone_id);
      zones.set(zone.zone_id, clone(zone));
      (existed ? updatedIds : addedIds).push(zone.zone_id);
    }

    for (const zone of updated) {
      if (!zone || typeof zone.zone_id !== 'string' || !zone.zone_id.trim()) {
        throw new TypeError('Invalid updated Zone');
      }
      const existed = zones.has(zone.zone_id);
      zones.set(zone.zone_id, clone(zone));
      (existed ? updatedIds : addedIds).push(zone.zone_id);
    }

    for (const change of seekChanged) {
      const zone = zones.get(change?.zone_id);
      if (!zone) continue;
      if (change.seek_position !== undefined) {
        zone.now_playing = zone.now_playing || {};
        zone.now_playing.seek_position = change.seek_position;
      }
      if (change.queue_time_remaining !== undefined) {
        zone.queue_time_remaining = change.queue_time_remaining;
      }
    }

    state.setZones(getZones());
    const payload = {
      ...getContext(),
      added: [...new Set(addedIds)],
      updated: [...new Set(updatedIds)],
      removed: removedIds,
      zones: getZones()
    };
    bus.emit(EventName.ZONES_CHANGED, payload);
    return payload;
  }

  // 释放当前 Core 的 Zone 状态；旧代回调由 generation 隔离。
  function clear(options = {}) {
    const previousCoreId = coreId;
    const previousGeneration = generation;
    const previousZones = getZones();
    zones.clear();
    coreId = options.coreId ?? null;
    generation++;
    state.setZones([]);
    bus.emit(EventName.ZONES_CLEARED, {
      coreId: previousCoreId,
      nextCoreId: coreId,
      generation: previousGeneration,
      zones: previousZones,
      reason: options.reason || 'cleared'
    });
    return getZones();
  }

  return { setSnapshot, applyChanges, clear, getZone, getZones, getContext };
}

module.exports = { createZoneManager };
