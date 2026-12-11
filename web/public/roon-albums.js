// roon-albums.js
'use strict';

const elements = {
  gatewayConnectionIndicator: document.getElementById('gateway-connection-indicator'),
  gatewayEndpoint: document.getElementById('gateway-endpoint'),

  activeCoreStatus: document.getElementById('active-core-status'),
  activeCoreName: document.getElementById('active-core-name'),
  activeCoreDetails: document.getElementById('active-core-details'),
  libraryMessage: document.getElementById('library-message'),
  refreshButton: document.getElementById('refresh-button'),
  albumFilter: document.getElementById('album-filter'),
  pageSize: document.getElementById('page-size'),
  albumCount: document.getElementById('album-count'),
  resultSummary: document.getElementById('result-summary'),
  coverWarning: document.getElementById('cover-warning'),
  albumGrid: document.getElementById('album-grid'),
  paginationTop: document.getElementById('pagination-top'),
  paginationBottom: document.getElementById('pagination-bottom')
};


const DEFAULT_PAGE_SIZE = 50;
const REQUEST_TIMEOUT = 20000;

// 封面获取方式：'sdk' 或 'http'
const coverMethod = 'http';
const coverFromHTTP = coverMethod === 'http';

let socket = null;
let socketGeneration = 0;
let requestSerial = 0;
let gatewayHttpUrl = null;
let gatewayWsUrl = null;
let latestState = null;
let activeCore = null;
let boundCoreId = null;
let browseSessionKey = null;
let albumList = null;
let pageItems = [];
let currentPage = 1;
let pageSize = DEFAULT_PAGE_SIZE;
let loading = false;
let loadGeneration = 0;

// 获取 Roon Extension Gateway 配置。
async function loadGatewayConfig() {
  const response = await fetch('/api/roon-extension', {
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new Error(
      `Failed to load Gateway config (HTTP ${response.status})`
    );
  }

  const config = await response.json();
  const extension = config.roonextension;

  if (!extension?.httpUrl || !extension?.wsUrl) {
    throw new Error('Invalid Roon Extension Gateway configuration');
  }

  const httpUrl = new URL(extension.httpUrl);

  if (!['http:', 'https:'].includes(httpUrl.protocol)) {
    throw new Error('Gateway HTTP URL must use http:// or https://');
  }

  return extension;
}

// 校验 Gateway WebSocket 地址。
function normalizeGatewayWsUrl(value) {
  const url = new URL(value);

  if (!['ws:', 'wss:'].includes(url.protocol)) {
    throw new Error('WebSocket URL must use ws:// or wss://');
  }

  if (url.pathname !== '/ws/state') {
    throw new Error('WebSocket endpoint must end with /ws/state');
  }

  url.hash = '';
  return url.href;
}

// 获取 Gateway HTTP 基础地址。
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

function setConnectionStatus(label, status) {
  const indicator = elements.gatewayConnectionIndicator;

  const connected = status === 'connected';

  indicator.className = connected
    ? 'bi bi-lightbulb-fill text-success'
    : 'bi bi-lightbulb-off-fill text-danger';

  indicator.title = label;
  indicator.setAttribute('aria-label', label);
}

function newBrowseSessionKey() {
  const token = window.crypto && typeof window.crypto.randomUUID === 'function'
    ? window.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `hqpa-albums-${token}`;
}

async function apiRequest(path, body) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const options = {
      method: body === undefined ? 'GET' : 'POST',
      cache: 'no-store',
      signal: controller.signal,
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
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Gateway request timed out.');
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function query(service, action, params = {}, coreId) {
  const body = { service, action, params };
  if (coreId) body.coreId = coreId;
  return apiRequest('/api/query', body);
}

function setMessage(message, isError = false) {
  elements.libraryMessage.textContent = message || '';
  elements.libraryMessage.classList.toggle('text-danger', Boolean(isError));
  elements.libraryMessage.classList.toggle('text-body-secondary', !isError);
}

function connect() {
  const url = gatewayWsUrl;

  if (!url) {
    setConnectionStatus('Error', 'error');
    setMessage('Gateway WebSocket URL is unavailable.', true);
    return;
  }

  socketGeneration += 1;
  const currentGeneration = socketGeneration;

  if (socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close();
    socket = null;
  }

  activeCore = null;
  boundCoreId = null;
  latestState = null;
  loading = false;
  loadGeneration += 1;
  elements.gatewayEndpoint.textContent = url;

  setConnectionStatus('Connecting', 'switching');
  setMessage('Connecting to Roon Gateway…');
  resetLibrary('Waiting for Gateway state…');

  try {
    socket = new WebSocket(url);
  } catch (error) {
    setConnectionStatus('Error', 'error');
    setMessage(error.message, true);
    return;
  }

  socket.addEventListener('open', async () => {
    if (currentGeneration !== socketGeneration) return;
    setConnectionStatus('Connected', 'connected');
    setMessage('Connected. Waiting for Active Core…');
    try {
      const snapshot = await apiRequest('/api/state');
      if (currentGeneration === socketGeneration) renderState(snapshot);
    } catch (error) {
      if (currentGeneration === socketGeneration) setMessage(error.message, true);
    }
  });

  socket.addEventListener('message', event => {
    if (currentGeneration !== socketGeneration) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (_) {
      return;
    }

    if (message.event === 'gateway.connected' || message.event === 'roon.state') {
      renderState(message.data);
    }
  });

  socket.addEventListener('error', () => {
    if (currentGeneration !== socketGeneration) return;
    setConnectionStatus('Error', 'error');
    setMessage(`WebSocket connection error. Check Gateway endpoint: ${url}`, true);
  });

  socket.addEventListener('close', () => {
    if (currentGeneration !== socketGeneration) return;
    setConnectionStatus('Disconnected', 'disconnected');
    activeCore = null;
    boundCoreId = null;
    resetLibrary('Gateway disconnected.');
    setMessage('Gateway WebSocket disconnected.', true);
  });
}

function renderState(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  latestState = snapshot;

  const cores = Array.isArray(snapshot.cores) ? snapshot.cores : [];
  const connection = snapshot.connection || {};
  const nextCore = cores.find(core => core.coreId === snapshot.activeCoreId) || null;
  const ready = Boolean(
    nextCore &&
    nextCore.connected &&
    connection.status === 'connected' &&
    !connection.switching
  );

  if (connection.switching) {
    setBadge(elements.activeCoreStatus, 'Switching', 'switching');
    elements.activeCoreName.textContent = nextCore?.displayName || 'Switching Core…';
    elements.activeCoreDetails.textContent = 'Waiting for the new Core connection';
    if (boundCoreId !== null) {
      boundCoreId = null;
      activeCore = null;
      resetLibrary('Switching Active Core…');
    }
    setConnectionStatus('Connected', 'connected');
    setMessage('Switching Active Core…');
    return;
  }

  if (!ready) {
    activeCore = null;
    if (boundCoreId !== null) {
      boundCoreId = null;
      resetLibrary('No Active Core.');
    }
    elements.activeCoreName.textContent = 'No active Core';
    elements.activeCoreDetails.textContent = connection.error || '—';
    setBadge(elements.activeCoreStatus, 'Disconnected', 'disconnected');
    setConnectionStatus('Connected', 'connected');
    setMessage(connection.error || 'Waiting for an Active Core.');
    return;
  }

  activeCore = nextCore;
  elements.activeCoreName.textContent = nextCore.displayName || 'Roon Core';
  elements.activeCoreDetails.textContent = [
    nextCore.host || 'Host unavailable',
    nextCore.port ? `HTTP ${nextCore.port}` : null,
    nextCore.displayVersion || null
  ].filter(Boolean).join(' · ');
  setBadge(elements.activeCoreStatus, 'Connected', 'connected');
  setConnectionStatus('Connected', 'connected');
  const coverBaseUrl = coverFromHTTP
    ? nextCore.imageBaseUrl
    : gatewayHttpUrl;

  elements.coverWarning.hidden = !(
    window.location.protocol === 'https:' &&
    coverBaseUrl?.startsWith('http:')
  );

  if (!nextCore.services?.browse) {
    if (boundCoreId !== nextCore.coreId) {
      boundCoreId = nextCore.coreId;
      resetLibrary('Browse service is unavailable on the Active Core.');
    }
    setMessage('Browse service is unavailable on the Active Core.', true);
    return;
  }

  if (boundCoreId !== nextCore.coreId) {
    // Invalidate any pending Browse request from the previously active Core.
    loadGeneration += 1;
    loading = false;
    boundCoreId = nextCore.coreId;
    browseSessionKey = newBrowseSessionKey();
    albumList = null;
    currentPage = 1;
    pageItems = [];
    elements.albumFilter.value = '';
    setMessage(`Loading albums from ${nextCore.displayName || 'Active Core'}…`);
    loadPage(1, true).catch(showError);
  }
}

function resetLibrary(message) {
  loadGeneration += 1;
  loading = false;
  albumList = null;
  pageItems = [];
  currentPage = 1;
  browseSessionKey = null;
  elements.albumGrid.replaceChildren(createEmpty(message));
  elements.albumCount.textContent = '—';
  elements.resultSummary.textContent = message;
  elements.refreshButton.disabled = true;
  elements.albumFilter.disabled = true;
  elements.pageSize.disabled = true;
  renderPagination();
}

function createEmpty(message) {
  const empty = document.createElement('div');
  empty.className = 'album-empty';
  empty.textContent = message;
  return empty;
}

async function initializeBrowseSession(coreId, token) {
  const result = await query('browse', 'browse', {
    hierarchy: 'albums',
    pop_all: true,
    set_display_offset: 0,
    multi_session_key: browseSessionKey
  }, coreId);

  if (token !== loadGeneration) return false;
  if (result?.action === 'message') {
    throw new Error(result.message || 'Roon Browse returned a message.');
  }
  if (result?.action !== 'list' || !result.list) {
    throw new Error(`Unexpected Roon Browse response: ${JSON.stringify(result)}`);
  }

  albumList = result.list;
  return true;
}

async function loadPage(page = 1, resetRoot = false) {
  if (loading) return;
  if (!activeCore || !boundCoreId || !browseSessionKey) {
    throw new Error('No Active Core with Browse service.');
  }

  const coreId = activeCore.coreId;
  const token = ++loadGeneration;
  loading = true;
  updateControls();
  setMessage(resetRoot ? 'Loading Roon album list…' : `Loading page ${page}…`);

  try {
    if (resetRoot || !albumList) {
      albumList = null;
      const initialized = await initializeBrowseSession(coreId, token);
      if (!initialized || token !== loadGeneration) return;
    }

    const total = Number(albumList.count);
    const totalPages = Number.isFinite(total) && total >= 0
      ? Math.max(1, Math.ceil(total / pageSize))
      : null;
    const targetPage = totalPages ? Math.min(Math.max(1, page), totalPages) : Math.max(1, page);
    const offset = (targetPage - 1) * pageSize;

    const params = {
      hierarchy: 'albums',
      offset,
      count: pageSize,
      multi_session_key: browseSessionKey
    };
    if (Number.isInteger(albumList.level)) params.level = albumList.level;

    const result = await query('browse', 'load', params, coreId);
    if (token !== loadGeneration) return;

    if (!result || !Array.isArray(result.items)) {
      throw new Error(`Unexpected Roon Browse load response: ${JSON.stringify(result)}`);
    }

    if (result.list) albumList = result.list;
    pageItems = result.items;
    currentPage = targetPage;

    renderAlbums();
    setMessage(`Loaded albums from ${activeCore.displayName || 'Active Core'}.`);
  } catch (error) {
    if (token === loadGeneration) {
      pageItems = [];
      renderAlbums();
      showError(error);
    }
    throw error;
  } finally {
    if (token === loadGeneration) {
      loading = false;
      updateControls();
      renderPagination();
    }
  }
}

function getFilteredItems() {
  const filter = elements.albumFilter.value.trim().toLocaleLowerCase();
  if (!filter) return pageItems;
  return pageItems.filter(album => {
    const text = `${album.title || ''} ${album.subtitle || ''}`.toLocaleLowerCase();
    return text.includes(filter);
  });
}

function renderAlbums() {
  const filtered = getFilteredItems();
  elements.albumGrid.replaceChildren();

  if (!filtered.length) {
    const message = pageItems.length
      ? 'No albums on this page match the filter.'
      : (Number(albumList?.count) === 0 ? 'No albums found in this Core.' : 'No albums returned for this page.');
    elements.albumGrid.append(createEmpty(message));
  } else {
    for (const album of filtered) elements.albumGrid.append(createAlbumCard(album));
  }

  const total = Number(albumList?.count);
  const hasTotal = Number.isFinite(total) && total >= 0;
  const totalPages = hasTotal ? Math.max(1, Math.ceil(total / pageSize)) : null;
  const start = pageItems.length ? (currentPage - 1) * pageSize + 1 : 0;
  const end = pageItems.length ? start + pageItems.length - 1 : 0;
  elements.albumCount.textContent = hasTotal ? `${total.toLocaleString()} albums` : `${pageItems.length} albums`;
  elements.resultSummary.textContent = hasTotal
    ? `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()} albums · Page ${currentPage}${totalPages ? ` of ${totalPages}` : ''}${elements.albumFilter.value.trim() ? ` · ${filtered.length} matches on this page` : ''}`
    : `${pageItems.length} albums loaded`;

  renderPagination();
}

function createAlbumCard(album) {
  const card = document.createElement('article');
  card.className = 'album-card';

  // Roon item_key is temporary and belongs to this Browse session.
  // Pass both values to the details page instead of starting a new session.
  const link = document.createElement('a');
  link.className = 'album-card-link';
  if (album.item_key && browseSessionKey && activeCore) {
    const params = new URLSearchParams({
      core_id: activeCore.coreId,
      item_key: album.item_key,
      session_key: browseSessionKey,
      title: album.title || '',
      subtitle: album.subtitle || '',
      image_key: album.image_key || ''
    });
    link.href = `/roon-album-details.html?${params.toString()}`;
    card.classList.add('is-clickable');
    link.setAttribute('aria-label', `Open album ${album.title || 'details'}`);
  } else {
    link.removeAttribute('href');
    link.setAttribute('aria-disabled', 'true');
  }

  const coverWrap = document.createElement('div');
  coverWrap.className = 'album-cover-wrap';

  const placeholder = document.createElement('div');
  placeholder.className = 'album-cover-placeholder';
  placeholder.textContent = '♪';
  coverWrap.append(placeholder);

  if (
    album.image_key &&
    (!coverFromHTTP || activeCore?.imageBaseUrl)
  ) {
    const image = document.createElement('img');
    image.className = 'album-cover';
    image.alt = album.title ? `${album.title} cover` : 'Album cover';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.width = 300;
    image.height = 300;
    image.addEventListener('load', () => { placeholder.hidden = true; }, { once: true });
    image.addEventListener('error', () => {
      image.remove();
      placeholder.hidden = false;
    }, { once: true });
    
    image.src = coverFromHTTP
      ? createHTTPImageUrl(activeCore.imageBaseUrl, album.image_key)
      : createSDKImageUrl(album.image_key);

    coverWrap.append(image);
  }

  const body = document.createElement('div');
  body.className = 'album-card-body';

  const title = document.createElement('div');
  title.className = 'album-title';
  title.textContent = album.title || 'Untitled album';
  body.append(title);

  if (album.subtitle) {
    const subtitle = document.createElement('div');
    subtitle.className = 'album-subtitle';
    subtitle.textContent = album.subtitle;
    body.append(subtitle);
  }

  link.append(coverWrap, body);
  card.append(link);
  return card;
}

// 通过 Gateway Image SDK 获取封面。
function createSDKImageUrl(imageKey) {
  const url = new URL(
    `/api/image/${encodeURIComponent(imageKey)}`,
    getHttpBaseUrl()
  );

  url.search = new URLSearchParams({
    scale: 'fit',
    width: '300',
    height: '300'
  }).toString();

  return url.href;
}

// 直接通过 Roon Core 的 Cover HTTP 获取封面。
function createHTTPImageUrl(baseUrl, imageKey) {
  const url = new URL(encodeURIComponent(imageKey), baseUrl);

  url.search = new URLSearchParams({
    scale: 'fit',
    width: '300',
    height: '300'
  }).toString();

  return url.href;
}

function renderPagination() {
  const total = Number(albumList?.count);
  const hasTotal = Number.isFinite(total) && total >= 0;
  const totalPages = hasTotal ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  const enabled = Boolean(activeCore && albumList && !loading && total > 0);

  renderPaginationInto(elements.paginationTop, totalPages, enabled);
  renderPaginationInto(elements.paginationBottom, totalPages, enabled);
}

function renderPaginationInto(container, totalPages, enabled) {
  container.replaceChildren();
  if (!albumList || totalPages <= 1 || !enabled) return;

  const addButton = (label, page, { disabled = false, active = false, ariaLabel } = {}) => {
    const item = document.createElement('li');
    item.className = `page-item${disabled ? ' disabled' : ''}${active ? ' active' : ''}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'page-link';
    button.textContent = label;
    if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
    button.disabled = disabled || !enabled || page === currentPage;
    if (active) button.setAttribute('aria-current', 'page');
    button.addEventListener('click', () => loadPage(page).catch(showError));
    item.append(button);
    container.append(item);
  };

  const addEllipsis = () => {
    const item = document.createElement('li');
    item.className = 'page-item disabled';
    const span = document.createElement('span');
    span.className = 'page-link';
    span.textContent = '…';
    item.append(span);
    container.append(item);
  };

  addButton('«', 1, { disabled: !enabled || currentPage <= 1, ariaLabel: 'First page' });
  addButton('‹', Math.max(1, currentPage - 1), { disabled: !enabled || currentPage <= 1, ariaLabel: 'Previous page' });

  const start = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  const end = Math.min(totalPages, start + 4);
  if (start > 1) {
    addButton('1', 1, { active: currentPage === 1 });
    if (start > 2) addEllipsis();
  }
  for (let page = start; page <= end; page += 1) {
    addButton(String(page), page, { active: page === currentPage });
  }
  if (end < totalPages) {
    if (end < totalPages - 1) addEllipsis();
    addButton(String(totalPages), totalPages, { active: currentPage === totalPages });
  }

  addButton('›', Math.min(totalPages, currentPage + 1), { disabled: !enabled || currentPage >= totalPages, ariaLabel: 'Next page' });
  addButton('»', totalPages, { disabled: !enabled || currentPage >= totalPages, ariaLabel: 'Last page' });
}

function updateControls() {
  const ready = Boolean(activeCore && activeCore.services?.browse && boundCoreId === activeCore.coreId);
  elements.refreshButton.disabled = !ready || loading;
  elements.albumFilter.disabled = !ready || loading;
  elements.pageSize.disabled = !ready || loading;
}

function showError(error) {
  const message = error && error.message ? error.message : String(error);
  setMessage(message, true);
}

function refreshAlbums() {
  if (!activeCore) return;
  browseSessionKey = newBrowseSessionKey();
  albumList = null;
  pageItems = [];
  currentPage = 1;
  loadPage(1, true).catch(showError);
}

async function init() {
  
  elements.refreshButton.addEventListener('click', refreshAlbums);
  elements.albumFilter.addEventListener('input', renderAlbums);

  elements.pageSize.addEventListener('change', () => {
    pageSize = Number(elements.pageSize.value) || DEFAULT_PAGE_SIZE;
    currentPage = 1;
    loadPage(1).catch(showError);
  });

  try {
    const config = await loadGatewayConfig();

    gatewayHttpUrl = config.httpUrl;
    gatewayWsUrl = normalizeGatewayWsUrl(config.wsUrl);

    elements.gatewayEndpoint.textContent = gatewayWsUrl;

    connect();
  } catch (error) {
    setConnectionStatus('Error', 'error');
    elements.gatewayEndpoint.textContent =
      'Gateway configuration unavailable';
    setMessage(error.message, true);
  }
}

init();
