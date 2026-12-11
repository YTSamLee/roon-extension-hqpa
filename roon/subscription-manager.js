/**
 * roon/subscription-manager.js
 */

'use strict';

const { EventName, eventBus: defaultEventBus } = require('./event-bus');

function createSubscriptionManager(options = {}) {
  const bus = options.eventBus || defaultEventBus;
  const subscriptions = new Map();
  let disposed = false;

  function validateId(id) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new TypeError('subscription id must be a non-empty string');
    }
  }

  function register(record) {
    if (disposed) throw new Error('Subscription Manager is disposed');
    if (!record || typeof record !== 'object') throw new TypeError('subscription record is required');
    validateId(record.id);
    if (!record.subscription || typeof record.subscription.unsubscribe !== 'function') {
      throw new TypeError('A valid subscription handle is required');
    }
    if (subscriptions.has(record.id)) throw new Error(`Subscription already exists: ${record.id}`);

    const entry = {
      id: record.id,
      type: record.type || 'unknown',
      coreId: record.coreId || null,
      zoneId: record.zoneId || null,
      generation: record.generation ?? null,
      subscription: record.subscription,
      createdAt: new Date().toISOString()
    };
    subscriptions.set(entry.id, entry);
    bus.emit(EventName.SUBSCRIPTION_REGISTERED, snapshotEntry(entry));
    return snapshotEntry(entry);
  }

  function snapshotEntry(entry) {
    return {
      id: entry.id,
      type: entry.type,
      coreId: entry.coreId,
      zoneId: entry.zoneId,
      generation: entry.generation,
      createdAt: entry.createdAt
    };
  }

  function release(id, options = {}) {
    const entry = subscriptions.get(id);
    if (!entry) return false;
    subscriptions.delete(id);

    if (options.unsubscribe !== false) {
      try {
        entry.subscription.unsubscribe(() => {});
      } catch (error) {
        console.error('[roon:subscriptions] unsubscribe error:', error.message);
      }
    }

    bus.emit(EventName.SUBSCRIPTION_RELEASED, {
      ...snapshotEntry(entry),
      reason: options.reason || 'released',
      unsubscribed: options.unsubscribe !== false
    });
    return true;
  }

  function releaseWhere(predicate, options = {}) {
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    const ids = [...subscriptions.values()]
      .filter(entry => predicate(snapshotEntry(entry)))
      .map(entry => entry.id);
    for (const id of ids) release(id, options);
    return ids.length;
  }

  function releaseZone(coreId, zoneId, options = {}) {
    return releaseWhere(entry => entry.coreId === coreId && entry.zoneId === zoneId, options);
  }

  function releaseCore(coreId, options = {}) {
    return releaseWhere(entry => entry.coreId === coreId, options);
  }

  function releaseAll(options = {}) {
    return releaseWhere(() => true, options);
  }

  function get(id) {
    const entry = subscriptions.get(id);
    return entry ? snapshotEntry(entry) : null;
  }

  function list(filter = {}) {
    return [...subscriptions.values()]
      .filter(entry => filter.coreId === undefined || entry.coreId === filter.coreId)
      .filter(entry => filter.zoneId === undefined || entry.zoneId === filter.zoneId)
      .filter(entry => filter.type === undefined || entry.type === filter.type)
      .map(snapshotEntry);
  }

  function has(id) { return subscriptions.has(id); }
  function size() { return subscriptions.size; }

  function dispose(options = {}) {
    if (disposed) return;
    releaseAll({ ...options, reason: options.reason || 'manager-disposed' });
    disposed = true;
  }

  return { register, release, releaseZone, releaseCore, releaseAll, get, list, has, size, dispose };
}

const subscriptionManager = createSubscriptionManager();
module.exports = { createSubscriptionManager, subscriptionManager };
