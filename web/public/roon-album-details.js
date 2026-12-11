// roon-album-details.js
'use strict';

const elements = {
  gatewayConnectionIndicator: document.getElementById('gateway-connection-indicator'),
  gatewayEndpoint: document.getElementById('gateway-endpoint'),
  
  albumTitle: document.getElementById('album-title'),
  albumSubtitle: document.getElementById('album-subtitle'),
  albumSummary: document.getElementById('album-summary'),
  coverWrap: document.getElementById('album-cover-wrap'),
  coverPlaceholder: document.getElementById('album-cover-placeholder'),
  pageMessage: document.getElementById('page-message'),
  trackCount: document.getElementById('track-count'),
  trackList: document.getElementById('track-list'),
  trackRange: document.getElementById('track-range'),
  pagination: document.getElementById('track-pagination'),
  playbackZone: document.getElementById('playback-zone'),
  playAlbum: document.getElementById('play-album'),
  queueAlbum: document.getElementById('queue-album')
};

const TRACKS_PER_PAGE = 100;
const REQUEST_TIMEOUT = 20000;
const params = new URLSearchParams(window.location.search);
const requestedCoreId = params.get('core_id') || '';
const itemKey = params.get('item_key') || '';
const browseSessionKey = params.get('session_key') || '';
const fallbackAlbum = {
  title: params.get('title') || 'Album',
  subtitle: params.get('subtitle') || '',
  image_key: params.get('image_key') || ''
};

let socket = null;
let socketGeneration = 0;
let requestSerial = 0;
let gatewayHttpUrl = null;
let gatewayWsUrl = null;
let activeCore = null;

let browseList = null;
let trackItems = [];
let currentPage = 1;
let loading = false;
let loaded = false;
let loadGeneration = 0;
let albumActionItem = null;
let actionBusy = false;
let zones = [];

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

  // 校验 HTTP 地址。
  const httpUrl = new URL(extension.httpUrl);

  if (
    !['http:', 'https:'].includes(httpUrl.protocol) ||
    httpUrl.username ||
    httpUrl.password
  ) {
    throw new Error('Invalid Gateway HTTP URL');
  }

  return extension;
}

// 校验 Gateway WebSocket 地址。
function normalizeGatewayWsUrl(value) {
  const url = new URL(value);

  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error('Invalid Gateway WebSocket URL');
  }

  if (url.pathname !== '/ws/state') {
    throw new Error('Gateway WebSocket endpoint must be /ws/state');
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

function setConnectionStatus(label, status) {
  const indicator = elements.gatewayConnectionIndicator;
  const connected = status === 'connected';

  indicator.className = connected
    ? 'bi bi-lightbulb-fill text-success'
    : 'bi bi-lightbulb-off-fill text-danger';

  indicator.title = label;
  indicator.setAttribute('aria-label', label);
}

function setMessage(message, isError = false) {
  elements.pageMessage.textContent = message || '';
  elements.pageMessage.classList.toggle('text-danger', Boolean(isError));
  elements.pageMessage.classList.toggle('text-body-secondary', !isError);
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
    try { payload = await response.json(); }
    catch (_) { throw new Error(`Gateway returned an invalid response (HTTP ${response.status})`); }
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

function query(service, action, requestParams = {}) {
  return apiRequest('/api/query', {
    service,
    action,
    coreId: requestedCoreId,
    params: requestParams
  });
}

function browseRequest(requestParams) {
  return query('browse', 'browse', {
    hierarchy: 'albums',
    multi_session_key: browseSessionKey,
    ...requestParams
  });
}

function loadBrowseLevel(level, count = 100) {
  return query('browse', 'load', {
    hierarchy: 'albums',
    level,
    offset: 0,
    count,
    multi_session_key: browseSessionKey
  });
}

function getSelectedZoneId() {
  return elements.playbackZone.value || '';
}

function updatePlaybackActions() {
  const enabled = Boolean(activeCore && getSelectedZoneId() && albumActionItem && !actionBusy);
  elements.playAlbum.disabled = !enabled;
  elements.queueAlbum.disabled = !enabled;
  document.querySelectorAll('[data-track-action]').forEach(button => {
    button.disabled = !activeCore || !getSelectedZoneId() || actionBusy;
  });
}

async function restoreAlbumBrowseSession() {
  const result = await browseRequest({ item_key: itemKey });
  if (result?.action !== 'list' || !result.list) {
    throw new Error('Failed to restore the Album browsing session.');
  }
  browseList = result.list;
  await loadTrackPage(currentPage);
}

async function getActionItems(sourceItem) {
  if (!sourceItem?.item_key) throw new Error('Roon action item is unavailable.');

  const result = await browseRequest({
    item_key: sourceItem.item_key,
    zone_or_output_id: getSelectedZoneId()
  });

  if (result?.action === 'message') {
    throw new Error(result.message || 'Roon could not open the action list.');
  }
  if (result?.action !== 'list' || !result.list) {
    throw new Error('Roon did not return an action list.');
  }

  const loadedActions = await loadBrowseLevel(result.list.level, result.list.count || 100);
  if (!Array.isArray(loadedActions?.items)) {
    throw new Error('Roon returned an invalid action list.');
  }
  return loadedActions.items;
}

async function runBrowseAction(sourceItem, actionKind) {
  if (actionBusy) return;
  if (!getSelectedZoneId()) {
    setMessage('Select a playback Zone first.', true);
    return;
  }

  actionBusy = true;
  updatePlaybackActions();
  setMessage(actionKind === 'play' ? 'Starting playback…' : 'Adding to Queue…');

  try {
    const actions = await getActionItems(sourceItem);
    const match = actions.find(item => {
      const title = String(item.title || '').trim().toLowerCase();
      if (actionKind === 'play') return ['play now', 'play'].includes(title);
      return ['add to queue', 'queue'].includes(title);
    });

    if (!match?.item_key) {
      throw new Error(`Roon did not offer the ${actionKind === 'play' ? 'Play' : 'Add to Queue'} action.`);
    }

    const result = await browseRequest({
      item_key: match.item_key,
      zone_or_output_id: getSelectedZoneId()
    });

    if (result?.action === 'message' && result.is_error) {
      throw new Error(result.message || 'Roon action failed.');
    }
    setMessage(actionKind === 'play' ? 'Playback command sent to Roon.' : 'Added to Queue.');
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    try {
      await restoreAlbumBrowseSession();
    } catch (error) {
      setMessage(`Action completed, but Album view could not be restored: ${error.message}`, true);
    }
    actionBusy = false;
    updatePlaybackActions();
  }
}


function connect() {
  if (!requestedCoreId || !itemKey || !browseSessionKey) {
    setStatus('Invalid album link', 'error');
    setMessage('This album link is incomplete. Return to Roon Library and open the album again.', true);
    return;
  }

  const url = gatewayWsUrl;

  if (!url || !gatewayHttpUrl) {
    setConnectionStatus('Error', 'error');
    setMessage('Gateway configuration is unavailable.', true);
    return;
  }

  // 关闭之前的 WebSocket 连接。
  if (socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close();
    socket = null;
  }

  elements.gatewayEndpoint.textContent = url;

  const currentGeneration = ++socketGeneration;


  try {
    socket = new WebSocket(url);
  } catch (error) {
    setConnectionStatus('Error', 'error');
    setMessage(error.message, true);
    return;
  }

  setConnectionStatus('Connecting', 'connecting');
  socket.addEventListener('open', async () => {
    if (currentGeneration !== socketGeneration) return;
    setConnectionStatus('Connected', 'connected');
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
    try { message = JSON.parse(event.data); } catch (_) { return; }
    if (message.event === 'gateway.connected' || message.event === 'roon.state') renderState(message.data);
  });

  socket.addEventListener('error', () => {
    if (currentGeneration !== socketGeneration) return;

    setConnectionStatus('Error', 'error');
    setMessage(
      `Gateway WebSocket connection failed. Check Gateway endpoint: ${url}`,
      true
    );
  });

  socket.addEventListener('close', () => {
    if (currentGeneration !== socketGeneration) return;
    loadGeneration += 1;
    activeCore = null;
    updatePlaybackActions();
    setConnectionStatus('Disconnected', 'disconnected');
    setMessage('Gateway WebSocket disconnected.', true);
  });
}

function renderState(snapshot) {
  /*
  console.log('[Roon] Gateway State:', snapshot);
  console.log('[Roon] Zones:', snapshot.zones);
  */
 
  if (!snapshot || typeof snapshot !== 'object') return;
  const connection = snapshot.connection || {};
  const cores = Array.isArray(snapshot.cores) ? snapshot.cores : [];
  const core = cores.find(item => item.coreId === snapshot.activeCoreId) || null;
  zones = Array.isArray(snapshot.zones) ? snapshot.zones : [];
  const previousZoneId = elements.playbackZone.value;
  elements.playbackZone.replaceChildren();
  if (!zones.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No Zone available';
    elements.playbackZone.append(option);
  } else {
    zones.forEach(zone => {
      const option = document.createElement('option');
      option.value = zone.zone_id;
      option.textContent = zone.display_name || zone.zone_id;
      elements.playbackZone.append(option);
    });
    elements.playbackZone.value = zones.some(zone => zone.zone_id === previousZoneId)
      ? previousZoneId
      : zones[0].zone_id;
  }
  updatePlaybackActions();

  if (connection.switching) {
    loadGeneration += 1;
    loading = false;
    loaded = false;
    browseList = null;
    activeCore = null;
    setStatus('Switching', 'switching');
    
    setMessage('Waiting for the Active Core switch to finish.');
    return;
  }

  if (!core || !core.connected || connection.status !== 'connected') {
    loadGeneration += 1;
    loading = false;
    loaded = false;
    browseList = null;
    activeCore = null;
    updatePlaybackActions();
    setConnectionStatus('Disconnected', 'disconnected');
    
    setMessage(connection.error || 'No Active Core is connected.', true);
    return;
  }

  if (core.coreId !== requestedCoreId) {
    loadGeneration += 1;
    loading = false;
    loaded = false;
    browseList = null;
    activeCore = null;
    setStatus('Core changed', 'error');
    
    setMessage('The Active Core has changed since this album was opened. Return to Roon Library and select the album again.', true);
    return;
  }

  if (!core.services?.browse) {
    activeCore = null;
    setStatus('Browse unavailable', 'error');
    
    setMessage('Browse service is unavailable on this Core.', true);
    return;
  }

  activeCore = core;
  
  setConnectionStatus('Connected', 'connected');
  if (!loaded && !loading) loadAlbumDetails().catch(error => setMessage(error.message, true));
}

async function loadAlbumDetails() {
  if (loading || !activeCore) return;
  const token = ++loadGeneration;
  loading = true;
  setMessage('Loading album details…');
  elements.albumTitle.textContent = fallbackAlbum.title;
  elements.albumSubtitle.textContent = fallbackAlbum.subtitle;

  try {
    const result = await query('browse', 'browse', {
      hierarchy: 'albums',
      item_key: itemKey,
      multi_session_key: browseSessionKey
    });
    if (token !== loadGeneration) return;

    // Debug: Full raw Album response from Roon.
    /*
    console.log(
      '[Roon][Album] Raw response:',
      JSON.stringify(result, null, 2)
    );
    */

    if (result?.action === 'message') throw new Error(result.message || 'Roon Browse returned a message.');
    if (result?.action !== 'list' || !result.list) {
      throw new Error(`Unexpected Roon Browse response: ${JSON.stringify(result)}`);
    }

    browseList = result.list;
    renderAlbumHeader(browseList);
    currentPage = 1;
    await loadTrackPage(1, token);
    if (token !== loadGeneration) return;
    loaded = true;
    setMessage(`Loaded from ${activeCore.displayName || 'Active Core'}.`);
  } finally {
    if (token === loadGeneration) {
      loading = false;
      const totalPages = Math.max(1, Math.ceil(Number(browseList?.count || 0) / TRACKS_PER_PAGE));
      renderPagination(totalPages);
    }
  }
}

function renderAlbumHeader(list) {
  const title = list.title || fallbackAlbum.title;
  const subtitle = list.subtitle || fallbackAlbum.subtitle;
  const imageKey = list.image_key || fallbackAlbum.image_key;
  elements.albumTitle.textContent = title;
  elements.albumSubtitle.textContent = subtitle || '';
  elements.albumSummary.textContent = Number.isFinite(Number(list.count))
    ? `${Number(list.count).toLocaleString()} tracks`
    : 'Album';

  const oldImage = elements.coverWrap.querySelector('img');
  if (oldImage) oldImage.remove();
  elements.coverPlaceholder.hidden = false;
  if (!imageKey || !activeCore?.imageBaseUrl) return;

  const image = document.createElement('img');
  image.className = 'album-detail-cover';
  image.alt = `${title} cover`;
  image.loading = 'eager';
  image.decoding = 'async';
  image.addEventListener('load', () => { elements.coverPlaceholder.hidden = true; }, { once: true });
  image.addEventListener('error', () => {
    image.remove();
    elements.coverPlaceholder.hidden = false;
  }, { once: true });
  image.src = createImageUrl(activeCore.imageBaseUrl, imageKey);
  elements.coverWrap.append(image);
}

async function loadTrackPage(page, token = loadGeneration) {
  if (!browseList) throw new Error('Album browse list is unavailable.');
  const total = Number(browseList.count);
  const totalPages = Number.isFinite(total) && total >= 0
    ? Math.max(1, Math.ceil(total / TRACKS_PER_PAGE))
    : 1;
  const targetPage = Math.min(Math.max(1, page), totalPages);
  const offset = (targetPage - 1) * TRACKS_PER_PAGE;
  const requestParams = {
    hierarchy: 'albums',
    offset,
    count: TRACKS_PER_PAGE,
    multi_session_key: browseSessionKey
  };
  if (Number.isInteger(browseList.level)) requestParams.level = browseList.level;

  const result = await query('browse', 'load', requestParams);
  if (token !== loadGeneration) return;

  // Debug: Full raw Track response from Roon.
  /*
  console.log(
    '[Roon][Tracks] Raw response:',
    JSON.stringify(result, null, 2)
  );
  */

  if (!result || !Array.isArray(result.items)) {
    throw new Error(`Unexpected Roon track response: ${JSON.stringify(result)}`);
  }
  if (result.list) browseList = result.list;
  const albumAction = result.items.find(item =>
    item.title === 'Play Album' && item.hint === 'action_list'
  );
  if (albumAction) albumActionItem = albumAction;
  trackItems = result.items.filter(item => item.title !== 'Play Album');
  currentPage = targetPage;
  renderTracks();
  updatePlaybackActions();
}


// -----------------------------------------------------------------------------
// Track Debug
// -----------------------------------------------------------------------------

async function inspectTrack(track) {
  if (!activeCore || !track?.item_key) {
    console.warn('[Roon][Track] Invalid Track:', track);
    return;
  }

  // The first item is the Play Album action, not an actual Track.
  if (track.title === 'Play Album') {
    console.log('[Roon][Track] Album action:', track);
    return;
  }

  if (loading) return;

  const token = ++loadGeneration;

  loading = true;

  renderPagination(
    Math.max(1, Math.ceil(Number(browseList?.count || 0) / TRACKS_PER_PAGE))
  );

  console.groupCollapsed(`[Roon][Track Debug] ${track.title}`);

  // 1. Original Track item returned by load().
  console.log('Original Track Item:', track);

  try {
    // 2. Browse the selected Track.
    const browseResult = await query('browse', 'browse', {
      hierarchy: 'albums',
      item_key: track.item_key,
      multi_session_key: browseSessionKey
    });

    if (token !== loadGeneration) return;

    console.log('Browse Response:', browseResult);

    // 3. Load all available actions for this Track.
    if (
      browseResult?.action === 'list' &&
      Number.isInteger(browseResult.list?.level)
    ) {
      const actionCount =
        Number.isInteger(browseResult.list.count) &&
        browseResult.list.count > 0
          ? browseResult.list.count
          : 100;

      const actionResult = await query('browse', 'load', {
        hierarchy: 'albums',
        level: browseResult.list.level,
        offset: 0,
        count: actionCount,
        multi_session_key: browseSessionKey
      });

      if (token !== loadGeneration) return;

      console.log('Track Action List:', actionResult);
    }
  } catch (error) {
    console.error('[Roon][Track] Inspection failed:', error);
  } finally {
    // Restore the original Album browsing session.
    if (token === loadGeneration && activeCore) {
      try {
        const restoreResult = await query('browse', 'browse', {
          hierarchy: 'albums',
          item_key: itemKey,
          multi_session_key: browseSessionKey
        });

        if (restoreResult?.action !== 'list' || !restoreResult.list) {
          throw new Error('Failed to restore Album browsing session.');
        }

        browseList = restoreResult.list;

        await loadTrackPage(currentPage, token);

        console.log('[Roon][Track] Album session restored.');
      } catch (error) {
        console.error('[Roon][Track] Session restore failed:', error);
        setMessage(
          `Album browsing session restore failed: ${error.message}`,
          true
        );
      }
    }

    if (token === loadGeneration) {
      loading = false;

      renderPagination(
        Math.max(1, Math.ceil(Number(browseList?.count || 0) / TRACKS_PER_PAGE))
      );
    }

    console.groupEnd();
  }
}


function renderTracks() {
  elements.trackList.replaceChildren();
  if (!trackItems.length) {
    const empty = document.createElement('div');
    empty.className = 'list-group-item text-body-secondary';
    empty.textContent = 'No tracks returned for this album.';
    elements.trackList.append(empty);
  } else {
    trackItems.forEach((track, index) => {
      const row = document.createElement('div');
      row.className = 'list-group-item track-row';
      const number = document.createElement('div');
      number.className = 'track-number';
      number.textContent = String((currentPage - 1) * TRACKS_PER_PAGE + index + 1);
      const content = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'track-title';
      title.textContent = track.title || 'Untitled track';
      content.append(title);
      if (track.subtitle) {
        const subtitle = document.createElement('div');
        subtitle.className = 'track-subtitle';
        subtitle.textContent = track.subtitle;
        content.append(subtitle);
      }

      const menu = document.createElement('details');
      menu.className = 'track-menu';
      const summary = document.createElement('summary');
      summary.setAttribute('aria-label', `Actions for ${track.title || 'track'}`);
      summary.textContent = '⋮';
      const menuItems = document.createElement('div');
      menuItems.className = 'track-menu-items';

      for (const [label, kind] of [
        ['Play Track', 'play'],
        ['Add Track to Queue', 'queue']
      ]) {
        const actionButton = document.createElement('button');
        actionButton.type = 'button';
        actionButton.textContent = label;
        actionButton.dataset.trackAction = kind;
        actionButton.disabled = !activeCore || !getSelectedZoneId() || actionBusy;
        actionButton.addEventListener('click', async event => {
          event.stopPropagation();
          menu.open = false;
          await runBrowseAction(track, kind);
        });
        menuItems.append(actionButton);
      }

      menu.append(summary, menuItems);
      row.append(number, content, menu);
      elements.trackList.append(row);
      
    });
  }

  const total = Number(browseList?.count);
  const hasTotal = Number.isFinite(total) && total >= 0;
  const totalPages = hasTotal ? Math.max(1, Math.ceil(total / TRACKS_PER_PAGE)) : 1;
  const start = trackItems.length ? (currentPage - 1) * TRACKS_PER_PAGE + 1 : 0;
  const end = trackItems.length ? start + trackItems.length - 1 : 0;
  elements.trackCount.textContent = hasTotal ? `${total.toLocaleString()} tracks` : `${trackItems.length} tracks`;
  elements.trackRange.textContent = hasTotal
    ? `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`
    : `${trackItems.length} tracks loaded`;
  renderPagination(totalPages);
}

function renderPagination(totalPages) {
  elements.pagination.replaceChildren();
  if (totalPages <= 1) return;
  const add = (label, page, disabled = false, active = false) => {
    const item = document.createElement('li');
    item.className = `page-item${disabled ? ' disabled' : ''}${active ? ' active' : ''}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'page-link';
    button.textContent = label;
    button.disabled = disabled || loading || page === currentPage;
    if (active) button.setAttribute('aria-current', 'page');
    button.addEventListener('click', async () => {
      if (loading) return;
      loading = true;
      const token = ++loadGeneration;
      try {
        await loadTrackPage(page, token);
      } catch (error) {
        if (token === loadGeneration) setMessage(error.message, true);
      } finally {
        if (token === loadGeneration) loading = false;
        renderPagination(Math.max(1, Math.ceil(Number(browseList?.count || 0) / TRACKS_PER_PAGE)));
      }
    });
    item.append(button);
    elements.pagination.append(item);
  };

  add('‹', Math.max(1, currentPage - 1), currentPage <= 1);
  const start = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  const end = Math.min(totalPages, start + 4);
  for (let page = start; page <= end; page += 1) add(String(page), page, false, page === currentPage);
  add('›', Math.min(totalPages, currentPage + 1), currentPage >= totalPages);
}

function createImageUrl(baseUrl, imageKey) {
  const url = new URL(encodeURIComponent(imageKey), baseUrl);
  url.search = new URLSearchParams({ scale: 'fit', width: '600', height: '600' }).toString();
  return url.href;
}

elements.playAlbum.addEventListener('click', () => runBrowseAction(albumActionItem, 'play'));
elements.queueAlbum.addEventListener('click', () => runBrowseAction(albumActionItem, 'queue'));
elements.playbackZone.addEventListener('change', updatePlaybackActions);

document.addEventListener('click', event => {
  document.querySelectorAll('.track-menu[open]').forEach(menu => {
    if (!menu.contains(event.target)) menu.open = false;
  });
});

// 初始化页面并连接 Roon Gateway。
async function init() {
  // 使旧连接的事件回调失效。
  socketGeneration += 1;

  // 关闭旧连接。
  if (socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close();
    socket = null;
  }

  gatewayHttpUrl = null;
  gatewayWsUrl = null;

  setConnectionStatus('Connecting', 'connecting');
  setMessage('Loading Gateway configuration…');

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


