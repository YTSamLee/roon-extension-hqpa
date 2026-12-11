// roon-gateway.js
'use strict';

const elements = {
  gatewayConnectionIndicator: document.getElementById('gateway-connection-indicator'),
  gatewayEndpoint: document.getElementById('gateway-endpoint'),

  coreCount: document.getElementById('core-count'),
  coreList: document.getElementById('core-list'),
  activeCoreStatus: document.getElementById('active-core-status'),
  activeCoreName: document.getElementById('active-core-name'),
  activeCoreId: document.getElementById('active-core-id'),
  activeCoreAddress: document.getElementById('active-core-address'),
  activeCoreImageUrl: document.getElementById('active-core-image-url'),
  activeCoreError: document.getElementById('active-core-error'),
  serviceTransport: document.getElementById('service-transport'),
  serviceBrowse: document.getElementById('service-browse'),
  serviceImage: document.getElementById('service-image'),
  serviceCoverHttp: document.getElementById('service-cover-http'),
  zoneCount: document.getElementById('zone-count'),
  zoneList: document.getElementById('zone-list'),
  queueStatus: document.getElementById('queue-status'),
  queueZone: document.getElementById('queue-zone'),
  queueMessage: document.getElementById('queue-message'),
  queueMeta: document.getElementById('queue-meta'),
  queueList: document.getElementById('queue-list'),
  snapshotTime: document.getElementById('snapshot-time'),
  stateRefresh: document.getElementById('state-refresh'),
  stateJson: document.getElementById('state-json')
};


let socket = null;
let connectionGeneration = 0;
let requestSerial = 0;

let latestState = null;
let latestQueues = {};

const zoneElements = new Map();
let zoneEmptyElement = elements.zoneList.firstElementChild;

let gatewayHttpUrl = null;
let gatewayWsUrl = null;

// 获取 Roon Extension Gateway 配置。
async function loadGatewayConfig() {
  const response = await fetch('/api/roon-extension', {
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new Error(`Failed to load Gateway config (HTTP ${response.status})`);
  }

  const config = await response.json();
  const extension = config.roonextension;

  if (!extension?.httpUrl || !extension?.wsUrl) {
    throw new Error('Invalid Roon Extension Gateway configuration');
  }

  return extension;
}

function normalizeGatewayWsUrl(value) {
  const url = new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol)) {
    throw new Error('WebSocket URL must use ws:// or wss://');
  }
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/ws/state';
  if (url.pathname !== '/ws/state') {
    throw new Error('WebSocket endpoint must end with /ws/state');
  }
  url.hash = '';
  return url.href;
}

function getHttpBaseUrl() {
  if (!gatewayHttpUrl) {
    throw new Error('Gateway HTTP URL is unavailable');
  }

  return gatewayHttpUrl;
}

function setBadge(element, label, status) {
  element.textContent = label;
  element.className = `status-badge status-${status}`;
}

function setConnectionStatus(status, detail = '') {
  const connected = status === 'connected';
  const icon = elements.gatewayConnectionIndicator;

  icon.className = connected
    ? 'bi bi-lightbulb-fill text-success'
    : 'bi bi-lightbulb-off-fill text-danger';

  icon.title = detail || (connected ? 'Connected' : 'Disconnected');
}

async function apiRequest(path, { method = 'GET', body } = {}) {
  const options = {
    method,
    cache: 'no-store',
    headers: {}
  };

  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify({ id: ++requestSerial, ...body });
  }

  const response = await fetch(`${getHttpBaseUrl()}${path}`, options);
  let payload;
  try {
    payload = await response.json();
  } catch (_) {
    throw new Error(`Gateway returned an invalid response (HTTP ${response.status})`);
  }

  if (!response.ok || payload.type === 'error') {
    throw new Error(payload.error || `Gateway request failed (HTTP ${response.status})`);
  }
  return payload.result;
}

function query(service, action, params = {}, coreId) {
  const body = { service, action, params };
  if (coreId) body.coreId = coreId;
  return apiRequest('/api/query', { method: 'POST', body });
}

function execute(service, action, params = {}, coreId) {
  const body = { service, action, params };
  if (coreId) body.coreId = coreId;
  return apiRequest('/api/execute', { method: 'POST', body });
}

async function refreshState() {
  const state = await apiRequest('/api/state');
  renderState(state);
  return state;
}

async function refreshQueues() {
  const queues = await apiRequest('/api/queues');

  latestQueues = queues && typeof queues === 'object' ? queues : {};

  renderSelectedQueue();
}

function connect() {
  const url = gatewayWsUrl;

  if (!url) {
    setConnectionStatus('error', 'Gateway WebSocket URL unavailable');
    return;
  }

  connectionGeneration += 1;
  const currentGeneration = connectionGeneration;

  if (socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close();
    socket = null;
  }

  elements.gatewayEndpoint.textContent = url;
  setConnectionStatus('connecting', `Connecting to ${url}`);

  try {
    socket = new WebSocket(url);
  } catch (error) {
    setConnectionStatus('error', error.message);
    return;
  }

  const currentSocket = socket;

  currentSocket.addEventListener('open', () => {
    if (currentGeneration !== connectionGeneration) return;

    setConnectionStatus('connected', `Connected to ${url}`);

    refreshState().catch(error => {
      elements.gatewayConnectionIndicator.title =
        `Connected; HTTP State request failed: ${error.message}`;
    });

    refreshQueues().catch(error => {
      elements.queueMessage.textContent = error.message;
    });
  });

  currentSocket.addEventListener('message', event => {
    if (currentGeneration !== connectionGeneration) return;

    let message;

    try {
      message = JSON.parse(event.data);
    } catch (_) {
      return;
    }

    if (
      message.event === 'gateway.connected' ||
      message.event === 'roon.state'
    ) {
      renderState(message.data);
    } else if (message.event === 'roon.queues') {
      latestQueues = message.data && typeof message.data === 'object'
        ? message.data
        : {};

      renderSelectedQueue();
    }

  });

  currentSocket.addEventListener('error', () => {
    if (currentGeneration !== connectionGeneration) return;

    setConnectionStatus(
      'error',
      `WebSocket connection error. Check Gateway endpoint: ${url}`
    );
  });

  currentSocket.addEventListener('close', event => {
    if (currentGeneration !== connectionGeneration) return;

    setConnectionStatus(
      'disconnected',
      `Gateway WebSocket disconnected (${event.code}).`
    );
  });
}

function renderState(state) {
  if (!state || typeof state !== 'object') return;
  latestState = state;

  const cores = Array.isArray(state.cores) ? state.cores : [];
  const activeCoreId = state.activeCoreId || null;
  const activeCore = cores.find(core => core.coreId === activeCoreId) || null;
  const connection = state.connection || {};
  const zones = Array.isArray(state.zones) ? state.zones : [];

  elements.coreCount.textContent = `${cores.length} discovered`;
  renderCores(cores, activeCoreId, Boolean(connection.switching));

  elements.activeCoreName.textContent = activeCore ? activeCore.displayName : 'No active Core';
  elements.activeCoreId.textContent = activeCore ? activeCore.coreId : '—';
  elements.activeCoreAddress.textContent = activeCore?.host
    ? `SDK: ${activeCore.host}:${activeCore.port || '—'}`
    : 'Core SDK address unavailable';

  elements.activeCoreImageUrl.textContent = activeCore?.imageBaseUrl
    ? `Image URL: ${activeCore.imageBaseUrl || '—'}`
    : 'Core Image URL unavailable';


  setBadge(
    elements.activeCoreStatus,
    connection.switching ? 'Switching' : (activeCore ? 'Connected' : 'Disconnected'),
    connection.switching ? 'switching' : (activeCore ? 'connected' : 'disconnected')
  );

  elements.activeCoreError.hidden = !connection.error;
  elements.activeCoreError.textContent = connection.error || '';

  const services = activeCore?.services || {};

  renderService(elements.serviceTransport, services.transport);
  renderService(elements.serviceBrowse, services.browse);
  renderService(elements.serviceImage, services.image);

  // Image now means that the direct Core HTTP image URL is available.
  renderService(elements.serviceCoverHttp, Boolean(activeCore?.imageBaseUrl));

  elements.zoneCount.textContent = `${zones.length} zones`;
  renderZones(zones, activeCore);
  renderQueueZoneOptions(zones);
  elements.snapshotTime.textContent = state.lastSnapshotAt
    ? new Date(state.lastSnapshotAt).toLocaleTimeString()
    : '—';
  elements.stateJson.textContent = JSON.stringify(state, null, 2);
  renderSelectedQueue();
}

function renderService(element, available) {
  if (available === true) setBadge(element, 'Available', 'connected');
  else if (available === false) setBadge(element, 'Unavailable', 'error');
  else setBadge(element, 'Unknown', 'unknown');
}

function renderCores(cores, activeCoreId, switching) {
  elements.coreList.replaceChildren();

  if (!cores.length) {
    const empty = document.createElement('div');
    empty.className = 'list-group-item text-body-secondary';
    empty.textContent = 'No Roon Core discovered yet.';
    elements.coreList.append(empty);
    return;
  }

  for (const core of cores) {
    const item = document.createElement('div');
    item.className = 'list-group-item core-item';

    const main = document.createElement('div');
    main.className = 'core-item-main';

    const titleRow = document.createElement('div');
    titleRow.className = 'd-flex align-items-center gap-2 flex-wrap';

    const name = document.createElement('span');
    name.className = 'fw-semibold';
    name.textContent = core.displayName || 'Unnamed Core';
    titleRow.append(name);

    const isActive = core.coreId === activeCoreId;
    const badge = document.createElement('span');
    badge.className = `status-badge status-${isActive ? 'active' : (core.connected ? 'available' : 'disconnected')}`;
    badge.textContent = isActive ? 'Active' : (core.connected ? 'Available' : 'Disconnected');
    titleRow.append(badge);

    const id = document.createElement('div');
    id.className = 'core-id';
    id.textContent = `${core.coreId || ''}${core.displayVersion ? ` · ${core.displayVersion}` : ''}`;

    const address = document.createElement('div');
    address.className = 'core-id';
    address.textContent = core.host ? `${core.host}:${core.port || '—'}` : 'HTTP address unavailable';

    main.append(titleRow, id, address);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-sm btn-outline-primary';
    button.textContent = isActive ? 'Current Core' : 'Switch Core';
    button.disabled = isActive || !core.connected || switching;
    button.addEventListener('click', () => switchCore(core.coreId, core.displayName));

    item.append(main, button);
    elements.coreList.append(item);
  }
}

function getNowPlayingText(zone) {
  const now = zone?.now_playing || {};
  const lines = now.three_line || now.two_line || now.one_line || {};
  return [lines.line1, lines.line2, lines.line3].filter(Boolean).join(' · ') || 'Nothing playing';
}

function getCoverUrl(imageBaseUrl, imageKey) {
  if (!imageBaseUrl || !imageKey) return null;

  try {
    const url = new URL(
      encodeURIComponent(imageKey),
      imageBaseUrl
    );

    url.search = new URLSearchParams({
      scale: 'fit',
      width: '96',
      height: '96'
    }).toString();

    return url.href;

  } catch (_) {
    return null;
  }
}

function createZoneElement() {
  const item = document.createElement('div');
  item.className = 'list-group-item zone-item';

  const cover = document.createElement('img');
  cover.className = 'zone-cover d-none';
  cover.alt = 'Album cover';
  cover.loading = 'lazy';

  cover.addEventListener('error', () => {
    cover.classList.add('d-none');
  });

  const content = document.createElement('div');
  content.className = 'zone-item-content';

  const title = document.createElement('div');
  title.className = 'zone-item-title';

  const stateLine = document.createElement('div');
  stateLine.className = 'small text-body-secondary';

  const track = document.createElement('div');
  track.className = 'zone-track';

  content.append(title, stateLine, track);
  item.append(cover, content);

  return {
    item,
    cover,
    content,
    title,
    stateLine,
    track
  };
}

function renderZones(zones, activeCore) {
  const currentZoneIds = new Set(
    zones.map(zone => zone.zone_id)
  );

  // 移除已经不存在的 Zone。
  for (const [zoneId, entry] of zoneElements) {
    if (!currentZoneIds.has(zoneId)) {
      entry.item.remove();
      zoneElements.delete(zoneId);
    }
  }

  // 没有 Zone 时显示提示。
  if (!zones.length) {
    for (const entry of zoneElements.values()) {
      entry.item.remove();
    }

    if (!zoneEmptyElement) {
      zoneEmptyElement = document.createElement('div');
      zoneEmptyElement.className =
        'list-group-item text-body-secondary';
      zoneEmptyElement.textContent =
        'No Zone data for the active Core.';
    }

    elements.zoneList.replaceChildren(zoneEmptyElement);
    return;
  }

  // 有 Zone 时移除空状态提示。
  if (zoneEmptyElement) {
    zoneEmptyElement.remove();
  }

  zones.forEach((zone, index) => {
    const zoneId = zone.zone_id;

    // 获取或创建 Zone DOM。
    let entry = zoneElements.get(zoneId);

    if (!entry) {
      entry = createZoneElement();
      zoneElements.set(zoneId, entry);
    }

    const {
      item,
      cover,
      title,
      stateLine,
      track
    } = entry;

    // 更新 Zone 名称。
    title.textContent =
      zone.display_name || 'Unnamed Zone';

    // 更新播放状态。
    stateLine.textContent =
      `State: ${zone.state || 'unknown'} · Queue remaining: ${zone.queue_items_remaining ?? '—'}`;

    // 更新当前曲目信息。
    track.textContent = getNowPlayingText(zone);

    // 只有封面 URL 发生变化时才重新加载图片。
    const imageUrl = getCoverUrl(
      activeCore?.imageBaseUrl,
      zone.now_playing?.image_key
    );

    if (cover.dataset.src !== (imageUrl || '')) {
      if (imageUrl) {
        cover.dataset.src = imageUrl;
        cover.src = imageUrl;
        cover.classList.remove('d-none');
      } else {
        cover.removeAttribute('src');
        delete cover.dataset.src;
        cover.classList.add('d-none');
      }
    }

    // 保持 Zone 的显示顺序。
    const current = elements.zoneList.children[index];

    if (current !== item) {
      elements.zoneList.insertBefore(
        item,
        current || null
      );
    }
  });
}

function renderQueueZoneOptions(zones) {
  const previous = elements.queueZone.value;
  elements.queueZone.replaceChildren();

  if (!zones.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No Zone available';
    elements.queueZone.append(option);
    return;
  }

  for (const zone of zones) {
    const option = document.createElement('option');
    option.value = zone.zone_id;
    option.textContent = zone.display_name || zone.zone_id;
    elements.queueZone.append(option);
  }

  if (zones.some(zone => zone.zone_id === previous)) {
    elements.queueZone.value = previous;
  }
}

function renderSelectedQueue() {
  const zoneId = elements.queueZone.value;
  const queue = zoneId ? latestQueues[zoneId] : null;

  renderQueue(queue, zoneId);
}

function renderQueue(queue, zoneId) {
  elements.queueList.replaceChildren();
  elements.queueMessage.textContent = '';

  if (!zoneId) {
    setBadge(elements.queueStatus, 'Unavailable', 'unknown');
    elements.queueMeta.textContent = '';
    appendQueueMessage('No Zone available.');
    return;
  }

  const status = queue?.status || 'pending';
  const statusClass = status === 'subscribed' ? 'connected'
    : status === 'error' ? 'error'
      : status === 'pending' || status === 'subscribing' ? 'switching' : 'unknown';
  setBadge(elements.queueStatus, status === 'subscribing' ? 'Pending' : status, statusClass);

  const items = Array.isArray(queue?.items) ? queue.items : [];
  elements.queueMeta.textContent = `${items.length} items · Zone: ${zoneId} · Core: ${queue?.coreId || '—'}`;

  if (queue?.error) {
    elements.queueMessage.textContent = queue.error;
  }

  if (!queue || status !== 'subscribed' && status !== 'error') {
    appendQueueMessage(status === 'error' ? 'Queue subscription failed.' : 'Waiting for automatic Queue subscription…');
    return;
  }

  if (!items.length) {
    appendQueueMessage('No Queue items returned.');
    return;
  }

  items.forEach((entry, index) => {
    const item = document.createElement('div');
    item.className = 'list-group-item queue-item';
    const number = document.createElement('span');
    number.className = 'queue-item-number text-body-secondary';
    number.textContent = String(index + 1).padStart(2, '0');
    const details = document.createElement('div');
    details.className = 'queue-item-details';
    const lines = entry.three_line || entry.two_line || entry.one_line || {};
    const title = document.createElement('div');
    title.className = 'fw-semibold';
    title.textContent = lines.line1 || entry.title || entry.name || entry.track?.title || `Queue item ${index + 1}`;
    const subtitle = document.createElement('div');
    subtitle.className = 'small text-body-secondary';
    subtitle.textContent = [lines.line2, lines.line3].filter(Boolean).join(' · ');
    details.append(title);
    if (subtitle.textContent) details.append(subtitle);
    item.append(number, details);
    elements.queueList.append(item);
  });
}

function appendQueueMessage(message) {
  const empty = document.createElement('div');
  empty.className = 'list-group-item text-body-secondary';
  empty.textContent = message;
  elements.queueList.append(empty);
}

async function switchCore(coreId, displayName) {
  if (!window.confirm(`Switch the active Roon Core to ${displayName || coreId}?`)) return;

  elements.activeCoreError.hidden = true;
  try {
    await execute('core', 'select', { core_id: coreId });
    await refreshState();
  } catch (error) {
    elements.activeCoreError.textContent = error.message;
    elements.activeCoreError.hidden = false;
  }
}

async function init() {
  
  elements.stateRefresh.addEventListener('click', () => {
    refreshState().catch(error => {
      elements.gatewayConnectionIndicator.title = error.message;
    });
  });

  elements.queueZone.addEventListener('change', renderSelectedQueue);

  try {
    const config = await loadGatewayConfig();

    gatewayHttpUrl = config.httpUrl;
    gatewayWsUrl = normalizeGatewayWsUrl(config.wsUrl);

    connect();
  } catch (error) {
    setConnectionStatus('error', error.message);
    elements.gatewayEndpoint.textContent = `Gateway configuration unavailable: ${error.message}`;
    console.error('[roon-gateway] initialization failed:', error);
  }
}

init();
