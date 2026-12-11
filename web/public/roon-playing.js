// roon-playing.js
'use strict';

const elements = {
  gatewayEndpoint: document.getElementById('gateway-endpoint'),
  gatewayIndicator: document.getElementById('gateway-indicator'),  
  coreSelect: document.getElementById('core-select'),
  connectionMessage: document.getElementById('connection-message'),
  playbackState: document.getElementById('playback-state'),
  coverImage: document.getElementById('cover-image'),
  coverPlaceholder: document.getElementById('cover-placeholder'),
  trackTitle: document.getElementById('track-title'),
  trackArtist: document.getElementById('track-artist'),
  trackAlbum: document.getElementById('track-album'),
  
  seekSlider: document.getElementById('seek-slider'),
  elapsedTime: document.getElementById('elapsed-time'),
  durationTime: document.getElementById('duration-time'),
  zoneSelect: document.getElementById('zone-select'),
  previousButton: document.getElementById('previous-button'),
  playButton: document.getElementById('play-button'),
  pauseButton: document.getElementById('pause-button'),
  stopButton: document.getElementById('stop-button'),
  nextButton: document.getElementById('next-button'),
  transportMessage: document.getElementById('transport-message'),
  outputSelectRow: document.getElementById('output-select-row'),
  outputSelect: document.getElementById('output-select'),
  volumeSlider: document.getElementById('volume-slider'),
  volumeDownButton: document.getElementById('volume-down-button'),
  volumeUpButton: document.getElementById('volume-up-button'),
  volumeValue: document.getElementById('volume-value'),
  volumeMessage: document.getElementById('volume-message'),
  shuffleOff: document.getElementById('shuffle-off'),
  shuffleOn: document.getElementById('shuffle-on'),
  repeatOff: document.getElementById('repeat-off'),
  repeatAll: document.getElementById('repeat-all'),
  repeatOne: document.getElementById('repeat-one'),
  autoRadioToggle: document.getElementById('auto-radio-toggle'),
  muteOff: document.getElementById('mute-off'),
  muteOn: document.getElementById('mute-on'),
  settingsMessage: document.getElementById('settings-message'),
  queueStatus: document.getElementById('queue-status'),
  queueInfo: document.getElementById('queue-info'),
  queueMessage: document.getElementById('queue-message'),
  queueList: document.getElementById('queue-list'),
  stateRefresh: document.getElementById('state-refresh'),
  stateJson: document.getElementById('state-json')
};


let socket = null;
let socketGeneration = 0;
let requestId = 0;
let gatewayHttpUrl = null;
let gatewayWsUrl = null;
let latestState = null;
let latestQueue = null;

let latestQueues = {};

let progressBase = null;
let progressUpdatedAt = 0;
let progressTimer = null;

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

  return extension;
}

// 校验 Gateway WebSocket 地址。
function normalizeGatewayWsUrl(value) {
  const url = new URL(value);

  if (!['ws:', 'wss:'].includes(url.protocol)) {
    throw new Error('WebSocket URL must use ws:// or wss://');
  }

  if (url.pathname === '/' || url.pathname === '') {
    url.pathname = '/ws/state';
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

// 更新 Gateway WebSocket 连接指示灯。
function updateGatewayIndicator(connected) {
  const indicator = elements.gatewayIndicator;

  indicator.className = connected
    ? 'bi bi-lightbulb-fill text-success'
    : 'bi bi-lightbulb-off-fill text-danger';

  const status = connected ? 'Connected' : 'Disconnected';

  indicator.title = status;
  indicator.setAttribute('aria-label', status);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const value = Math.floor(seconds);
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

async function apiRequest(path, { method = 'GET', body } = {}) {
  const options = { method, cache: 'no-store', headers: {} };

  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify({ id: ++requestId, ...body });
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

function execute(service, action, params = {}, coreId) {
  const body = { service, action, params };
  if (coreId) body.coreId = coreId;
  return apiRequest('/api/execute', { method: 'POST', body });
}

async function refreshState() {
  const snapshot = await apiRequest('/api/state');
  renderState(snapshot);
  return snapshot;
}

async function refreshQueues() {
  latestQueues = await apiRequest('/api/queues') || {};
  renderSelectedQueue();
  return latestQueues;
}

function renderSelectedQueue() {
  const zoneId = getSelectedZone()?.zone_id;
  renderQueue(zoneId ? latestQueues[zoneId] || null : null);
}

function getActiveCore() {
  const cores = Array.isArray(latestState?.cores) ? latestState.cores : [];
  return cores.find(core => core.coreId === latestState?.activeCoreId) || null;
}

function getSelectedZone() {
  const zones = Array.isArray(latestState?.zones) ? latestState.zones : [];
  return zones.find(zone => zone.zone_id === elements.zoneSelect.value) || null;
}

function getSelectedOutput() {
  const outputs = getSelectedZone()?.outputs || [];
  return outputs.find(output => output.output_id === elements.outputSelect.value) || null;
}

function renderCoreSelect() {
  const cores = Array.isArray(latestState?.cores) ? latestState.cores : [];
  const activeCoreId = latestState?.activeCoreId || '';
  elements.coreSelect.replaceChildren();

  if (!cores.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No Core discovered';
    elements.coreSelect.append(option);
    return;
  }

  for (const core of cores) {
    const option = document.createElement('option');
    option.value = core.coreId;
    option.textContent = `${core.displayName || 'Unnamed Core'}${core.connected ? '' : ' (disconnected)'}`;
    option.disabled = !core.connected;
    elements.coreSelect.append(option);
  }

  elements.coreSelect.value = activeCoreId;
}

// 判断 Zone 是否包含 HQPlayer 输入源。
function isHQPlayerZone(zone) {
  return zone.outputs?.some(output =>
    output.source_controls?.some(
      control => control.display_name === 'HQPlayer'
    )
  ) ?? false;
}

function renderZoneSelect(preferHQPlayer = false) {
  const zones = Array.isArray(latestState?.zones) ? latestState.zones : [];
  const previous = elements.zoneSelect.value;

  elements.zoneSelect.replaceChildren();

  if (!zones.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No Zone available';
    elements.zoneSelect.append(option);
    return;
  }

  // 查找 HQPlayer Zone。
  const hqPlayerZone = zones.find(isHQPlayerZone);

  // 确定默认选择。
  const selectedZone = preferHQPlayer
    ? (hqPlayerZone || zones[0])
    : (zones.find(zone => zone.zone_id === previous) ||
       hqPlayerZone ||
       zones[0]);

  for (const zone of zones) {
    const option = document.createElement('option');
    option.value = zone.zone_id;
    option.textContent = zone.display_name || zone.zone_id;
    elements.zoneSelect.append(option);
  }

  elements.zoneSelect.value = selectedZone.zone_id;
}

function renderState(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;

  // 判断是否首次收到状态或 Active Core 已发生变化。
  const coreChanged =
    !latestState ||
    latestState.activeCoreId !== snapshot.activeCoreId;

  latestState = snapshot;

  renderCoreSelect();
  renderZoneSelect(coreChanged);
  renderNowPlaying();
  
  renderOutputSelect();
  elements.stateJson.textContent = JSON.stringify(snapshot, null, 2);

  const core = getActiveCore();
  const connection = snapshot.connection || {};
  elements.connectionMessage.textContent = connection.error
    ? connection.error
    : (connection.switching
      ? 'Switching Roon Core…'
      : (core ? `Active Core: ${core.displayName || core.coreId}` : 'Waiting for an active Roon Core.'));

  updateControls();

  renderSelectedQueue();
  renderTransportSettings();
}

function renderNowPlaying() {
  const zone = getSelectedZone();

  if (!zone) {
    elements.trackTitle.textContent = 'Nothing playing';
    elements.trackArtist.textContent = '—';
    elements.trackAlbum.textContent = '—';
    
    elements.coverImage.hidden = true;
    elements.coverPlaceholder.hidden = false;
    elements.seekSlider.value = '0';
    elements.seekSlider.max = '0';
    elements.seekSlider.disabled = true;
    elements.elapsedTime.textContent = '0:00';
    elements.durationTime.textContent = '0:00';
    setBadge(elements.playbackState, 'No Zone', 'unknown');
    progressBase = null;
    return;
  }

  const now = zone.now_playing || {};
  const lines = now.three_line || now.two_line || now.one_line || {};

  elements.trackTitle.textContent = lines.line1 || 'Nothing playing';
  elements.trackArtist.textContent = lines.line2 || '—';
  elements.trackAlbum.textContent = lines.line3 || '—';
  

  const imageBaseUrl = getActiveCore()?.imageBaseUrl;
  if (imageBaseUrl && now.image_key) {
    try {
      const imageUrl = new URL(encodeURIComponent(now.image_key), imageBaseUrl);
      imageUrl.search = new URLSearchParams({
        scale: 'fit',
        width: '480',
        height: '480'
      }).toString();
      elements.coverImage.onerror = () => {
        elements.coverImage.hidden = true;
        elements.coverPlaceholder.hidden = false;
      };
      elements.coverImage.src = imageUrl.href;
      elements.coverImage.hidden = false;
      elements.coverPlaceholder.hidden = true;
    } catch (_) {
      elements.coverImage.hidden = true;
      elements.coverPlaceholder.hidden = false;
    }
  } else {
    elements.coverImage.hidden = true;
    elements.coverPlaceholder.hidden = false;
  }

  const state = zone.state || 'unknown';
  setBadge(
    elements.playbackState,
    state,
    state === 'playing' ? 'connected' : (state === 'paused' ? 'switching' : 'unknown')
  );

  const seek = Number(now.seek_position) || 0;
  const length = Number(now.length) || 0;
  progressBase = { seek, length, playing: state === 'playing' };
  progressUpdatedAt = Date.now();

  elements.seekSlider.max = String(Math.max(0, Math.floor(length)));
  elements.seekSlider.value = String(Math.min(seek, length || seek));
  elements.seekSlider.disabled = !zone.is_seek_allowed || length <= 0;
  updateProgress();
}

function updateProgress() {
  if (!progressBase) return;

  let elapsed = progressBase.seek;
  if (progressBase.playing) elapsed += (Date.now() - progressUpdatedAt) / 1000;
  if (progressBase.length > 0) elapsed = Math.min(elapsed, progressBase.length);

  elements.elapsedTime.textContent = formatTime(elapsed);
  elements.durationTime.textContent = formatTime(progressBase.length);

  if (document.activeElement !== elements.seekSlider) {
    elements.seekSlider.value = String(Math.floor(elapsed));
  }
}

function renderOutputSelect() {
  const outputs = getSelectedZone()?.outputs || [];
  const previous = elements.outputSelect.value;
  elements.outputSelect.replaceChildren();

  if (!outputs.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No Output available';
    elements.outputSelect.append(option);
    elements.outputSelectRow.hidden = true;
    elements.volumeSlider.disabled = true;
    elements.volumeValue.textContent = '—';
    return;
  }

  elements.outputSelectRow.hidden = outputs.length <= 1;

  for (const output of outputs) {
    const option = document.createElement('option');
    option.value = output.output_id;
    option.textContent = output.display_name || output.output_id;
    elements.outputSelect.append(option);
  }

  elements.outputSelect.value = outputs.some(output => output.output_id === previous)
    ? previous
    : outputs[0].output_id;

  renderVolumeInfo();
}

function renderVolumeInfo() {
  const output = getSelectedOutput();
  const volume = output?.volume;

  if (!output || !volume) {
    elements.volumeValue.textContent = '—';
    elements.volumeSlider.disabled = true;
  } else {
    const value = Number.isFinite(volume.value) ? volume.value : null;
    const min = Number.isFinite(volume.min) ? volume.min : -60;
    const max = Number.isFinite(volume.max) ? volume.max : 0;
    const step = Number.isFinite(volume.step) && volume.step > 0 ? volume.step : 1;
    const unit = volume.type === 'db' ? ' dB' : '';

    elements.volumeSlider.min = String(min);
    elements.volumeSlider.max = String(max);
    elements.volumeSlider.step = String(step);
    if (value !== null) elements.volumeSlider.value = String(value);
    elements.volumeSlider.disabled = !socket || socket.readyState !== WebSocket.OPEN;
    elements.volumeValue.textContent = value === null ? '—' : `${value}${unit}`;
  }

  renderTransportSettings();
  updateControls();
}

function renderTransportSettings() {
  const zone = getSelectedZone();
  const settings = zone?.settings || {};
  const output = getSelectedOutput();
  const shuffled = settings.shuffle === true;
  for (const [button, active] of [[elements.shuffleOff, !shuffled], [elements.shuffleOn, shuffled]]) {
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }

  const repeat = ['disabled', 'loop', 'loop_one'].includes(settings.loop) ? settings.loop : 'disabled';
  for (const [button, value] of [[elements.repeatOff, 'disabled'], [elements.repeatAll, 'loop'], [elements.repeatOne, 'loop_one']]) {
    const active = repeat === value;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  elements.autoRadioToggle.checked = settings.auto_radio === true;

  const muted = output?.volume?.is_muted === true;
  for (const [button, active] of [[elements.muteOff, !muted], [elements.muteOn, muted]]) {
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function renderQueue(snapshot) {
  latestQueue = snapshot || null;
  elements.queueList.replaceChildren();
  elements.queueMessage.textContent = '';

  if (!snapshot) {
    setBadge(elements.queueStatus, 'Unavailable', 'unknown');
    elements.queueInfo.textContent = 'No Queue snapshot for this Zone.';
    const empty = document.createElement('div');
    empty.className = 'list-group-item text-body-secondary';
    empty.textContent = 'Waiting for automatic Queue updates.';
    elements.queueList.append(empty);
    updateControls();
    return;
  }

  const status = snapshot.status || 'unknown';
  setBadge(
    elements.queueStatus,
    status,
    status === 'subscribed' ? 'connected' : (status === 'error' ? 'error' : 'switching')
  );

  const items = Array.isArray(snapshot.items) ? snapshot.items : [];
  elements.queueInfo.textContent =
    `${items.length} items · Zone: ${snapshot.zoneId || '—'} · Core: ${snapshot.coreId || '—'}` +
    (snapshot.maxItems ? ` · Limit: ${snapshot.maxItems}` : '');

  if (snapshot.error) elements.queueMessage.textContent = snapshot.error;

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'list-group-item text-body-secondary';
    empty.textContent = status === 'subscribing'
      ? 'Waiting for initial Queue snapshot…'
      : 'No Queue items returned.';
    elements.queueList.append(empty);
  } else {
    items.forEach((entry, index) => {
      const row = document.createElement('div');
      row.className = 'list-group-item queue-row';

      const number = document.createElement('span');
      number.className = 'queue-number text-body-secondary';
      number.textContent = String(index + 1).padStart(2, '0');

      const details = document.createElement('div');
      details.className = 'queue-details flex-grow-1';

      const lines = entry.three_line || entry.two_line || entry.one_line || {};
      const title = document.createElement('div');
      title.className = 'fw-semibold';
      title.textContent = lines.line1 || entry.title || entry.name || `Queue item ${index + 1}`;

      const subtitle = document.createElement('div');
      subtitle.className = 'small text-body-secondary';
      subtitle.textContent = [lines.line2, lines.line3].filter(Boolean).join(' · ');

      details.append(title);
      if (subtitle.textContent) details.append(subtitle);

      const playButton = document.createElement('button');
      playButton.type = 'button';
      playButton.className = 'btn btn-sm btn-outline-primary queue-play-button';
      playButton.title = 'Play from here';

      playButton.innerHTML = `
        <i class="bi bi-play-fill" aria-hidden="true"></i>
        <span class="d-none d-md-inline">Play from here</span>
      `;

      const hasQueueItemId = entry.queue_item_id !== undefined && entry.queue_item_id !== null;
      playButton.disabled = snapshot.status !== 'subscribed' || !hasQueueItemId;
      playButton.title = hasQueueItemId ? 'Start playback from this Queue item' : 'Queue item ID unavailable';

      if (hasQueueItemId) {
        playButton.addEventListener('click', () => playQueueItem(snapshot.zoneId, entry.queue_item_id, playButton));
      }

      row.append(number, details, playButton);
      elements.queueList.append(row);
    });
  }

  updateControls();
}

function updateControls() {
  const connected = Boolean(socket && socket.readyState === WebSocket.OPEN);
  const zone = getSelectedZone();
  const coreId = latestState?.activeCoreId;
  const output = getSelectedOutput();

  for (const button of [
    elements.previousButton,
    elements.playButton,
    elements.pauseButton,
    elements.stopButton,
    elements.nextButton
  ]) {
    button.disabled = !connected || !zone || !coreId;
  }

  elements.seekSlider.disabled = !connected || !zone?.is_seek_allowed || !(Number(zone?.now_playing?.length) > 0);
  elements.volumeSlider.disabled = !connected || !output?.volume;
  for (const control of [elements.volumeDownButton, elements.volumeUpButton]) {
    control.disabled = !connected || !output?.volume || !Number.isFinite(output.volume.value);
  }

  for (const control of [elements.shuffleOff, elements.shuffleOn, elements.repeatOff, elements.repeatAll, elements.repeatOne, elements.autoRadioToggle]) {
    control.disabled = !connected || !zone || !coreId;
  }
  for (const control of [elements.muteOff, elements.muteOn]) {
    control.disabled = !connected || !output || !coreId || !output.volume;
  }

}

async function runTransportControl(control) {
  const zone = getSelectedZone();
  const coreId = latestState?.activeCoreId;
  if (!zone || !coreId) return;

  elements.transportMessage.textContent = `Sending ${control}…`;
  try {
    await execute('transport', 'control', { zone_id: zone.zone_id, control }, coreId);
    elements.transportMessage.textContent = `${control} command accepted.`;
  } catch (error) {
    elements.transportMessage.textContent = error.message;
  }
}

async function updateZoneSetting(key, value, control) {
  const zone = getSelectedZone();
  const coreId = latestState?.activeCoreId;
  if (!zone || !coreId) return;
  control.disabled = true;
  elements.settingsMessage.textContent = `Updating ${key.replace('_', ' ')}…`;
  try {
    await execute('transport', 'change_settings', {
      zone_id: zone.zone_id,
      settings: { [key]: value }
    }, coreId);
    elements.settingsMessage.textContent = `${key.replace('_', ' ')} command accepted; waiting for Roon state.`;
  } catch (error) {
    elements.settingsMessage.textContent = error.message;
    renderTransportSettings();
  } finally {
    updateControls();
  }
}

async function updateOutputMute(muted) {
  const output = getSelectedOutput();
  const coreId = latestState?.activeCoreId;
  if (!output || !coreId) return;
  elements.muteOff.disabled = true;
  elements.muteOn.disabled = true;
  elements.settingsMessage.textContent = muted ? 'Muting Output…' : 'Unmuting Output…';
  try {
    await execute('transport', 'mute', {
      output_id: output.output_id,
      how: muted ? 'mute' : 'unmute'
    }, coreId);
    elements.settingsMessage.textContent = 'Mute command accepted; waiting for Roon state.';
  } catch (error) {
    elements.settingsMessage.textContent = error.message;
    renderTransportSettings();
  } finally {
    updateControls();
  }
}

async function seekToPosition(seconds) {
  const zone = getSelectedZone();
  const coreId = latestState?.activeCoreId;
  if (!zone || !coreId || !zone.is_seek_allowed) return;

  elements.transportMessage.textContent = `Seeking to ${formatTime(seconds)}…`;
  try {
    await execute('transport', 'seek', {
      zone_id: zone.zone_id,
      how: 'absolute',
      seconds
    }, coreId);
    elements.transportMessage.textContent = 'Seek command accepted.';
  } catch (error) {
    elements.transportMessage.textContent = error.message;
    renderNowPlaying();
  }
}

async function setVolume(value) {
  const output = getSelectedOutput();
  const coreId = latestState?.activeCoreId;
  if (!output || !coreId || !Number.isFinite(value)) return;

  elements.volumeSlider.disabled = true;
  elements.volumeDownButton.disabled = true;
  elements.volumeUpButton.disabled = true;
  elements.volumeMessage.textContent = 'Setting volume…';
  try {
    await execute('transport', 'change_volume', {
      output_id: output.output_id,
      how: 'absolute',
      value
    }, coreId);
    elements.volumeMessage.textContent = 'Volume command accepted.';
  } catch (error) {
    elements.volumeMessage.textContent = error.message;
    renderVolumeInfo();
  } finally {
    updateControls();
  }
}

async function adjustVolume(step) {
  const output = getSelectedOutput();
  const coreId = latestState?.activeCoreId;
  if (!output?.volume || !coreId || ![-1, 1].includes(step)) return;

  elements.volumeDownButton.disabled = true;
  elements.volumeUpButton.disabled = true;
  elements.volumeMessage.textContent = step < 0 ? 'Decreasing volume…' : 'Increasing volume…';
  try {
    await execute('transport', 'change_volume', {
      output_id: output.output_id,
      how: 'relative_step',
      value: step
    }, coreId);
    elements.volumeMessage.textContent = 'Volume command accepted.';
  } catch (error) {
    elements.volumeMessage.textContent = error.message;
  } finally {
    renderVolumeInfo();
  }
}

async function playQueueItem(zoneId, queueItemId, button) {
  const coreId = latestState?.activeCoreId;
  if (!coreId || !zoneId) return;

  button.disabled = true;
  const originalText = button.textContent;
  button.textContent = 'Sending…';

  try {
    await execute('queue', 'play_from_here', {
      zone_id: zoneId,
      queue_item_id: queueItemId
    }, coreId);
    button.textContent = 'Requested';
    elements.queueMessage.textContent = 'Play from here command accepted.';
  } catch (error) {
    button.textContent = originalText;
    button.disabled = false;
    elements.queueMessage.textContent = error.message;
  }
}

async function selectCore(coreId) {
  if (!coreId || coreId === latestState?.activeCoreId) return;

  const core = latestState?.cores?.find(item => item.coreId === coreId);
  if (!window.confirm(`Switch active Roon Core to ${core?.displayName || coreId}?`)) {
    renderCoreSelect();
    return;
  }

  elements.connectionMessage.textContent = 'Switching Roon Core…';
  elements.coreSelect.disabled = true;

  try {
    await execute('core', 'select', { core_id: coreId });
    await refreshState();
    await refreshQueues();
  } catch (error) {
    elements.connectionMessage.textContent = error.message;
    await refreshState().catch(() => {});
  } finally {
    elements.coreSelect.disabled = false;
  }
}

function connect() {
  const url = gatewayWsUrl;
  updateGatewayIndicator(false);

  if (!url) {
    elements.connectionMessage.textContent =
      'Gateway WebSocket URL is unavailable.';
    return;
  }

  socketGeneration += 1;
  const currentGeneration = socketGeneration;

  if (socket) {
    socket.close();
    socket = null;
  }

  elements.gatewayEndpoint.textContent = url;
  
  elements.connectionMessage.textContent = `Connecting to ${url}…`;

  try {
    socket = new WebSocket(url);
  } catch (error) {
    elements.connectionMessage.textContent = error.message;
    return;
  }

  const currentSocket = socket;

  currentSocket.addEventListener('open', () => {
    if (currentGeneration !== socketGeneration) return;

    updateGatewayIndicator(true);

    elements.connectionMessage.textContent = `Connected: ${url}`;

    refreshState().then(() => refreshQueues()).catch(error => {
      elements.connectionMessage.textContent =
        `HTTP state request failed: ${error.message}`;
    });

  });

  currentSocket.addEventListener('message', event => {
    if (currentGeneration !== socketGeneration) return;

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
      latestQueues = message.data || {};
      renderSelectedQueue();
    } else if (message.event === 'roon.queue') {
      if (!Object.keys(latestQueues).length) renderQueue(message.data);
    }
  });

  currentSocket.addEventListener('error', () => {
    if (currentGeneration !== socketGeneration) return;

    updateGatewayIndicator(false);

    elements.connectionMessage.textContent =
      `WebSocket connection failed. Check Gateway endpoint: ${url}`;
  });

  currentSocket.addEventListener('close', event => {
    if (currentGeneration !== socketGeneration) return;
    updateGatewayIndicator(false);
    elements.connectionMessage.textContent =
      `Gateway disconnected (${event.code}).`;

    updateControls();
  });
}

async function init() {

  elements.coreSelect.addEventListener('change', () => {
    selectCore(elements.coreSelect.value);
  });

  elements.zoneSelect.addEventListener('change', () => {
    renderNowPlaying();
    renderOutputSelect();
    updateControls();

    renderSelectedQueue();
    renderTransportSettings();
  });

  elements.outputSelect.addEventListener('change', () => { renderVolumeInfo(); renderTransportSettings(); });

  elements.previousButton.addEventListener('click', () => runTransportControl('previous'));
  elements.playButton.addEventListener('click', () => runTransportControl('play'));
  elements.pauseButton.addEventListener('click', () => runTransportControl('pause'));
  elements.stopButton.addEventListener('click', () => runTransportControl('stop'));
  elements.nextButton.addEventListener('click', () => runTransportControl('next'));

  elements.seekSlider.addEventListener('input', () => {
    elements.elapsedTime.textContent =
      formatTime(Number(elements.seekSlider.value));
  });

  elements.seekSlider.addEventListener('change', () => {
    seekToPosition(Number(elements.seekSlider.value));
  });

  elements.volumeSlider.addEventListener('input', () => {
    const output = getSelectedOutput();
    const unit = output?.volume?.type === 'db' ? ' dB' : '';
    elements.volumeValue.textContent = `${elements.volumeSlider.value}${unit}`;
  });
  elements.volumeSlider.addEventListener('change', () => {
    setVolume(Number(elements.volumeSlider.value));
  });

  elements.shuffleOff.addEventListener('click', () => updateZoneSetting('shuffle', false, elements.shuffleOff));
  elements.shuffleOn.addEventListener('click', () => updateZoneSetting('shuffle', true, elements.shuffleOn));
  elements.repeatOff.addEventListener('click', () => updateZoneSetting('loop', 'disabled', elements.repeatOff));
  elements.repeatAll.addEventListener('click', () => updateZoneSetting('loop', 'loop', elements.repeatAll));
  elements.repeatOne.addEventListener('click', () => updateZoneSetting('loop', 'loop_one', elements.repeatOne));
  elements.autoRadioToggle.addEventListener('change', () => updateZoneSetting('auto_radio', elements.autoRadioToggle.checked, elements.autoRadioToggle));
  elements.muteOff.addEventListener('click', () => updateOutputMute(false));
  elements.muteOn.addEventListener('click', () => updateOutputMute(true));
  elements.volumeDownButton.addEventListener('click', () => adjustVolume(-1));
  elements.volumeUpButton.addEventListener('click', () => adjustVolume(1));

  elements.stateRefresh.addEventListener('click', () => {
    refreshState().catch(error => {
      elements.connectionMessage.textContent = error.message;
    });
  });

  progressTimer = setInterval(updateProgress, 1000);

  try {
    const config = await loadGatewayConfig();

    gatewayHttpUrl = config.httpUrl;
    gatewayWsUrl = normalizeGatewayWsUrl(config.wsUrl);

    elements.gatewayEndpoint.textContent = gatewayWsUrl;

    connect();
  } catch (error) {  
    elements.gatewayEndpoint.textContent =
      'Gateway configuration unavailable';

    elements.connectionMessage.textContent = error.message;
  }
}

window.addEventListener('pagehide', () => {
  if (progressTimer) clearInterval(progressTimer);
  if (socket) socket.close();
});

init();
