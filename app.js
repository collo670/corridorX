// Local application state: alerts, geofences, GPS history and persistence.
const KEY = 'corridorx-app-v1';
const STORAGE_SCHEMA = 1;
const fences = [
  ['Dar es Salaam Port', hubs.dar, 15000], ['Mombasa Port', hubs.mombasa, 15000],
  ['Tunduma / Nakonde Border', hubs.tunduma, 20000], ['Katuna / Gatuna Border', [-1.43, 30.01], 20000],
];
fences.forEach(([n, c, r]) => L.circle(c, { radius: r, color: '#22d3ee', weight: 1 }).bindTooltip(n).addTo(map));

let noticeTimer = null;
function showNotice(message, tone = 'slate') {
  const notice = document.getElementById('app-status');
  if (!notice) return;
  const tones = { slate: 'border-slate-700', warning: 'border-amber-500 text-amber-200', error: 'border-rose-500 text-rose-200', success: 'border-emerald-500 text-emerald-200' };
  notice.className = `rounded-lg border ${tones[tone] || tones.slate} bg-slate-900 px-4 py-3 text-xs shadow-xl`;
  notice.textContent = message;
  notice.style.display = 'block';
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.style.display = 'none'; }, 5000);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[character]);
}

function loadSavedState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') throw new Error('Invalid application data');
    if (saved.schema !== undefined && saved.schema !== STORAGE_SCHEMA) throw new Error('Unsupported application data schema');
    if (saved.alerts && !Array.isArray(saved.alerts)) throw new Error('Invalid alerts');
    if (saved.trails && typeof saved.trails !== 'object') throw new Error('Invalid trails');
    if (saved.inside && typeof saved.inside !== 'object') throw new Error('Invalid geofence state');
    if (saved.assets && !Array.isArray(saved.assets)) throw new Error('Invalid assets');
    if (saved.timeline && !Array.isArray(saved.timeline)) throw new Error('Invalid timeline');
    return saved;
  } catch (error) {
    showNotice('Saved application data could not be read. Starting with safe defaults.', 'warning');
    return null;
  }
}

const saved = loadSavedState();
let alerts = Array.isArray(saved?.alerts) ? saved.alerts.filter(a => a && typeof a.key === 'string') : [];
const trails = saved?.trails && typeof saved.trails === 'object' ? saved.trails : {};
const inside = saved?.inside && typeof saved.inside === 'object' ? saved.inside : {};
let timeline = Array.isArray(saved?.timeline) ? saved.timeline.filter(e => e && typeof e.message === 'string').slice(0, 100) : [];

function addTimelineEvent(message, type = 'system', assetId = null) {
  timeline.unshift({
    id: `${Date.now()}-${timeline.length}`,
    timestamp: new Date().toISOString(),
    message: String(message),
    type,
    assetId
  });
  timeline = timeline.slice(0, 100);
  renderTimeline();
  save();
}

function renderTimeline() {
  const list = document.getElementById('timeline-list');
  if (!list) return;
  list.innerHTML = timeline.length ? timeline.map(event => {
    const time = new Date(event.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const colours = { alert: 'border-rose-500', action: 'border-amber-500', gps: 'border-emerald-500', geofence: 'border-cyan-500', system: 'border-slate-600' };
    return `<div class="rounded border-l-2 ${colours[event.type] || colours.system} bg-slate-900 p-2">
      <div class="flex justify-between gap-2 text-[9px] text-slate-500"><span>${escapeHtml(time)}</span><span>${escapeHtml(event.assetId || event.type)}</span></div>
      <div class="mt-1 text-slate-200">${escapeHtml(event.message)}</div>
    </div>`;
  }).join('') : '<p class="text-slate-500">No events recorded.</p>';
}

function toggleTimeline() {
  const panel = document.getElementById('timeline-panel');
  if (!panel) return;
  if (window.matchMedia('(max-width: 767px)').matches) {
    const open = document.body.classList.toggle('mobile-timeline-open');
    if (open) renderTimeline();
    return;
  }
  panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
  if (panel.style.display === 'block') renderTimeline();
}

function exportTimeline() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), events: timeline }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `corridorx-events-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
  showNotice('Event timeline exported.', 'success');
}

if (Array.isArray(saved?.assets)) {
  saved.assets.forEach(a => {
    if (!a || typeof a.id !== 'string' || typeof a.type !== 'string' ||
      !Number.isFinite(a.lat) || !Number.isFinite(a.lng)) return;
    const list = a.type === 'fleet' ? fleetData : a.type === 'worker' ? workersData : null;
    if (!list) return;
    const found = list.find(x => x.id === a.id);
    if (found) Object.assign(found, a);
    else list.push(a);
  });
}
let trail = null;

function raise(key, severity, text, assetId = null, source = 'System') {
  const existing = alerts.find(a => a.key === key);
  if (existing) Object.assign(existing, {
    severity: existing.escalated ? 'critical' : severity,
    text, assetId, source, open: true
  });
  else {
    alerts.unshift({
      key, severity, text, assetId, source, open: true,
      createdAt: new Date().toISOString()
    });
    addTimelineEvent(text, source === 'Geofence' ? 'geofence' : 'alert', assetId);
  }
}

function evaluate(item) {
  [['hold', item.status === 'Customs Hold', 'critical', 'on customs hold'],
   ['delay', item.status === 'Delayed', 'warning', 'delayed'],
   ['batt', item.battery < 20, 'warning', 'battery below 20%']].forEach(([k, on, sev, msg]) => {
    const key = `${k}:${item.id}`;
    if (on) raise(key, sev, `${item.id} ${msg}`, item.id, k === 'batt' ? 'Device telemetry' : 'Operations');
    else alerts = alerts.filter(a => a.key !== key);
  });
  fences.forEach(([name, centre, radius]) => {
    const k = `geo:${item.id}:${name}`;
    const now = map.distance([item.lat, item.lng], centre) <= radius;
    if (!Object.prototype.hasOwnProperty.call(inside, k)) {
      inside[k] = now;
      return;
    }
    if (inside[k] === false && now) {
      const enterKey = `geo-enter:${item.id}:${name}`;
      alerts = alerts.filter(a => a.key !== `geo-exit:${item.id}:${name}`);
      raise(enterKey, 'info', `${item.id} entered ${name}`, item.id, 'Geofence');
    } else if (inside[k] === true && !now) {
      const exitKey = `geo-exit:${item.id}:${name}`;
      alerts = alerts.filter(a => a.key !== `geo-enter:${item.id}:${name}`);
      raise(exitKey, 'warning', `${item.id} exited ${name}`, item.id, 'Geofence');
    }
    inside[k] = now;
  });
}

function record(item) {
  const h = trails[item.id] ??= [];
  h.push([item.lat, item.lng]);
  if (h.length > 100) h.shift();
}

function renderExtras() {
  const all = [...fleetData, ...workersData];
  all.forEach(evaluate);
  alerts = alerts.slice(0, 30);
  const open = alerts.filter(a => a.open);
  document.getElementById('kpi-alerts').textContent = open.length;
  const colour = { critical: 'text-rose-300', warning: 'text-amber-300', info: 'text-cyan-300' };
  document.getElementById('alerts').innerHTML = `<b>Alerts (${open.length})</b>` + open.map(a => {
    const time = a.createdAt ? new Date(a.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Just now';
    return `<div class="mt-2 rounded border border-slate-700/80 p-2 ${colour[a.severity] || 'text-slate-300'}">
      <div class="flex justify-between gap-2"><span class="font-semibold">${escapeHtml(a.text)}</span><span class="shrink-0 text-[9px] text-slate-500">${escapeHtml(time)}</span></div>
      <div class="mt-1 text-[9px] uppercase text-slate-500">${escapeHtml(a.source || 'System')}${a.assetId ? ` • ${escapeHtml(a.assetId)}` : ''}</div>
      <div class="mt-2 grid grid-cols-3 gap-1 text-[10px]">
        ${a.assetId ? '<button type="button" data-action="investigate" data-key="' + escapeHtml(a.key) + '" class="rounded bg-indigo-600/80 px-1 py-1 text-white">Investigate</button>' : '<span></span>'}
        <button type="button" data-action="escalate" data-key="${escapeHtml(a.key)}" class="rounded bg-amber-700/80 px-1 py-1 text-white">Escalate</button>
        <button type="button" data-action="acknowledge" data-key="${escapeHtml(a.key)}" class="rounded bg-slate-700 px-1 py-1 text-white">Acknowledge</button>
      </div>
    </div>`;
  }).join('');
  all.forEach(i => markers[i.id]?.setIcon(createIcon(i)));
  if (trail) map.removeLayer(trail);
  if (selectedId && trails[selectedId]) trail = L.polyline(trails[selectedId], { color: '#22d3ee', weight: 3 }).addTo(map);
  const sel = all.find(i => i.id === selectedId);
  const btn = document.getElementById('hold-btn');
  const reasonInput = document.getElementById('hold-reason');
  const reasonLabel = document.getElementById('hold-reason-label');
  btn.hidden = sel?.type !== 'fleet';
  btn.textContent = sel?.status === 'Customs Hold' ? 'Release from customs' : 'Place on customs hold';
  if (reasonInput) {
    reasonInput.hidden = sel?.type !== 'fleet';
    reasonInput.value = sel?.holdReason || '';
    reasonInput.placeholder = sel?.status === 'Customs Hold' ? 'Optional release note' : 'e.g. Documentation review';
  }
  if (reasonLabel) reasonLabel.hidden = sel?.type !== 'fleet';
}

document.getElementById('alerts').addEventListener('pointerdown', e => {
  const button = e.target.closest('[data-action]');
  if (!button) return;
  const a = alerts.find(x => x.key === button.dataset.key);
  if (!a) return;
  if (button.dataset.action === 'acknowledge') {
    a.open = false;
    a.acknowledgedAt = new Date().toISOString();
    addTimelineEvent(`Alert acknowledged: ${a.text}`, 'action', a.assetId);
    showNotice(`Alert acknowledged: ${a.text}`, 'success');
  } else if (button.dataset.action === 'investigate' && a.assetId) {
    selectAsset(a.assetId);
    addTimelineEvent(`Investigation opened for ${a.assetId}`, 'action', a.assetId);
    showNotice(`Investigating ${a.assetId}.`, 'slate');
  } else if (button.dataset.action === 'escalate') {
    a.severity = 'critical';
    a.escalated = true;
    addTimelineEvent(`Alert escalated: ${a.text}`, 'action', a.assetId);
    showNotice(`Alert escalated: ${a.text}`, 'warning');
  }
  save();
  renderAll();
});

const baseRender = renderAll;
renderAll = () => { baseRender(); renderExtras(); };

function toggleHold() {
  const t = fleetData.find(i => i.id === selectedId);
  if (!t) return;
  const reasonInput = document.getElementById('hold-reason');
  const reason = reasonInput?.value.trim() || (t.status === 'Customs Hold' ? 'No release reason provided' : 'No reason provided');
  if (t.status === 'Customs Hold') {
    if (!window.confirm(`Release ${t.id} from customs hold?`)) return;
    const restoredSpeed = Number.isFinite(t.previousSpeed) ? t.previousSpeed : 50;
    const restoredDLat = Number.isFinite(t.previousDLat) ? t.previousDLat : 0.008;
    const restoredDLng = Number.isFinite(t.previousDLng) ? t.previousDLng : 0.008;
    Object.assign(t, { status: 'In Transit', speed: restoredSpeed, dLat: restoredDLat, dLng: restoredDLng, holdReason: '' });
    delete t.previousSpeed;
    delete t.previousDLat;
    delete t.previousDLng;
    addTimelineEvent(`${t.id} released from customs hold — ${reason}`, 'action', t.id);
  } else {
    if (!window.confirm(`Place ${t.id} on customs hold?`)) return;
    Object.assign(t, {
      status: 'Customs Hold',
      previousSpeed: t.speed,
      previousDLat: t.dLat,
      previousDLng: t.dLng,
      holdReason: reason,
      speed: 0,
      dLat: 0,
      dLng: 0
    });
    addTimelineEvent(`${t.id} placed on customs hold — ${reason}`, 'action', t.id);
  }
  selectAsset(t.id);
  save();
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ schema: STORAGE_SCHEMA, alerts, trails, inside, timeline, assets: [...fleetData, ...workersData] }));
  } catch (error) {
    showNotice('Application changes could not be saved. Browser storage may be unavailable or full.', 'error');
  }
}

setInterval(() => {
  if (!simRunning) return;
  [...fleetData, ...workersData].forEach(i => {
    if (i.id === 'MY-PHONE') return;
    if (i.type === 'worker' && Math.random() < 0.1 && i.battery > 5) i.battery--;
    record(i);
  });
  save();
}, 2000);

let watching = false;
let locationWatchId = null;
let lastGpsTimelineAt = 0;
function shareLocation() {
  if (watching) {
    if (fleetData.concat(workersData).some(i => i.id === 'MY-PHONE')) selectAsset('MY-PHONE');
    showNotice(locationWatchId === null ? 'Starting phone location…' : 'Phone location tracking is active.', 'success');
    return;
  }
  if (!navigator.geolocation) return showNotice('This browser or device does not support location.', 'error');
  if (!window.isSecureContext) showNotice('Phone GPS normally requires HTTPS. Localhost may work for development.', 'warning');
  watching = true;
  let first = true;
  locationWatchId = navigator.geolocation.watchPosition(pos => {
    let me = workersData.find(w => w.id === 'MY-PHONE');
    if (!me) workersData.push(me = { id: 'MY-PHONE', type: 'worker', name: 'This phone', role: 'Field user',
      country: 'Tanzania', location: 'Live GPS', status: 'On Duty', battery: 100, dLat: 0, dLng: 0 });
    Object.assign(me, { lat: pos.coords.latitude, lng: pos.coords.longitude, lastPing: new Date().toLocaleTimeString() });
    if (Date.now() - lastGpsTimelineAt >= 30000) {
      addTimelineEvent(`Phone GPS update received at ${me.lat.toFixed(4)}, ${me.lng.toFixed(4)}`, 'gps', me.id);
      lastGpsTimelineAt = Date.now();
    }
    record(me); save(); renderAll();
    if (first) { first = false; selectAsset(me.id); }
  }, err => {
    watching = false;
    locationWatchId = null;
    showNotice(`Location unavailable: ${err.message || 'permission denied or position timeout'}`, 'error');
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
}

function toggleMobileSheet() {
  if (!window.matchMedia('(max-width: 767px)').matches) return;
  const open = document.body.classList.toggle('mobile-sheet-open');
  const toggle = document.getElementById('mobile-sheet-toggle');
  if (toggle) toggle.textContent = open ? 'Hide assets' : 'Show assets';
  if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  setTimeout(() => map.invalidateSize(), 0);
}

function toggleMobileActions() {
  const actions = document.getElementById('mobile-actions');
  const button = document.getElementById('mobile-actions-main');
  if (!actions || !button) return;
  const open = actions.classList.toggle('open');
  button.setAttribute('aria-expanded', open ? 'true' : 'false');
  button.setAttribute('aria-label', open ? 'Close quick actions' : 'Open quick actions');
}

function closeMobileActions() {
  const actions = document.getElementById('mobile-actions');
  const button = document.getElementById('mobile-actions-main');
  if (actions) actions.classList.remove('open');
  if (button) {
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', 'Open quick actions');
  }
}

let deferredInstallPrompt = null;

function isStandaloneApp() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
}

function updateInstallAction() {
  const installAction = document.getElementById('mobile-install-action');
  if (!installAction) return;
  const mobile = window.matchMedia('(max-width: 767px)').matches;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  installAction.hidden = !mobile || isStandaloneApp() || (!deferredInstallPrompt && !ios);
  if (window.lucide) lucide.createIcons();
}

async function installPwa() {
  if (isStandaloneApp()) {
    showNotice('CorridorX is already installed.', 'success');
    return;
  }
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      showNotice('Installing CorridorX…', 'success');
    }
    deferredInstallPrompt = null;
    updateInstallAction();
    return;
  }
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) {
    showNotice('To install: tap Share, then Add to Home Screen.', 'success');
  } else {
    showNotice('App installation is not available yet. Open this page over HTTPS and try again.', 'warning');
  }
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  updateInstallAction();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  updateInstallAction();
  showNotice('CorridorX installed successfully.', 'success');
});

window.addEventListener('resize', updateInstallAction);
updateInstallAction();

function stopLocationTracking() {
  if (locationWatchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(locationWatchId);
  locationWatchId = null;
  watching = false;
}

function resetWorkspace() {
  if (!window.confirm('Clear saved alerts, trails, geofence state, timeline, and asset changes?')) return;
  stopLocationTracking();
  try { localStorage.removeItem(KEY); } catch (error) { showNotice('Saved application data could not be removed.', 'error'); return; }
  location.reload();
}

window.addEventListener('pagehide', stopLocationTracking);

renderTimeline();
renderAll();
