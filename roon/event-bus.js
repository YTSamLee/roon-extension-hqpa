/**
 * roon/event-bus.js
 */

'use strict';

const EventName = Object.freeze({
  CORE_ADDED: 'core:added',
  CORE_UPDATED: 'core:updated',
  CORE_REMOVED: 'core:removed',
  CORE_ACTIVATED: 'core:activated',
  CORE_DEACTIVATED: 'core:deactivated',
  CORE_DISCONNECTED: 'core:disconnected',
  CORE_RECONNECTED: 'core:reconnected',
  CORE_SWITCHING: 'core:switching',
  ZONE_ADDED: 'zone:added',
  ZONE_UPDATED: 'zone:updated',
  ZONE_REMOVED: 'zone:removed',
  ZONES_SNAPSHOT: 'zones:snapshot',
  ZONES_CHANGED: 'zones:changed',
  ZONES_CLEARED: 'zones:cleared',
  QUEUE_SUBSCRIBED: 'queue:subscribed',
  QUEUE_UPDATED: 'queue:updated',
  QUEUE_UNSUBSCRIBED: 'queue:unsubscribed',
  QUEUE_ERROR: 'queue:error',
  SUBSCRIPTION_REGISTERED: 'subscription:registered',
  SUBSCRIPTION_RELEASED: 'subscription:released',
  STATE_CHANGED: 'state:changed'
});

function createEventBus(options = {}) {
  const listeners = new Map();
  const onListenerError = options.onListenerError || (error => {
    console.error('[event-bus] listener error:', error.message);
  });

  function on(event, listener) {
    if (typeof event !== 'string' || !event.trim()) {
      throw new TypeError('event must be a non-empty string');
    }
    if (typeof listener !== 'function') {
      throw new TypeError('listener must be a function');
    }
    let bucket = listeners.get(event);
    if (!bucket) listeners.set(event, bucket = new Set());
    bucket.add(listener);
    return () => off(event, listener);
  }

  function once(event, listener) {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    let unsubscribe;
    const wrapped = (...args) => {
      unsubscribe();
      listener(...args);
    };
    unsubscribe = on(event, wrapped);
    return unsubscribe;
  }

  function off(event, listener) {
    const bucket = listeners.get(event);
    if (!bucket) return false;
    const removed = bucket.delete(listener);
    if (bucket.size === 0) listeners.delete(event);
    return removed;
  }

  function emit(event, payload) {
    const bucket = listeners.get(event);
    if (!bucket?.size) return false;
    for (const listener of [...bucket]) {
      try {
        listener(payload);
      } catch (error) {
        try { onListenerError(error, event, payload); } catch (_) {}
      }
    }
    return true;
  }

  function removeAllListeners(event) {
    if (event === undefined) listeners.clear();
    else listeners.delete(event);
  }

  function listenerCount(event) {
    return listeners.get(event)?.size || 0;
  }

  return { on, once, off, emit, removeAllListeners, listenerCount };
}

const eventBus = createEventBus();

module.exports = { EventName, createEventBus, eventBus };
