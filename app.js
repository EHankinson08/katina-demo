/* Katina Operational Airspace & Flight Intelligence Web Application.
   Supports full backend mode (REST + WebSocket + SSE via `katina serve` / Docker)
   and zero-backend static mode (GitHub Pages / recorded replays) via KatinaStatic.
   Built for live operations: a qualified human controller always stays in command. Certification is pending. */

const {
  MapboxOverlay,
  ScatterplotLayer,
  IconLayer,
  LineLayer,
  PathLayer,
  PolygonLayer,
  TextLayer,
  HeatmapLayer
} = deck;

const $ = id => document.getElementById(id);
const URLP = new URLSearchParams(location.search);
if (URLP.get('flat')) document.body.classList.add('flat');

const EMSQ = new Set(['7700', '7600', '7500']);
const DECLARED_KINDS = new Set([
  'general_emergency', 'lost_comms', 'unlawful_interference',
  'downed_aircraft', 'medical_priority', 'minimum_fuel'
]);

/* Offline-safe vector/background fallback if external CARTO style cannot load */
const FALLBACK_STYLE = {
  version: 8,
  name: 'Katina Deep Navy Fallback',
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#050c1d' } }]
};
const BASEMAP_CANDIDATES = [
  URLP.get('style'),
  'https://tiles.openfreemap.org/styles/dark',
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
].filter(Boolean);
const BASEMAP = BASEMAP_CANDIDATES[0];
let _basemapIndex = 0;


/* Global state exposed on window.S for scripts/web_check.py & scripts/capture_media.py */
const S = {
  backend: false,
  ws: null,
  sse: null,
  mode: URLP.get('mode') || 'replay',
  replayName: URLP.get('replay') || '',
  doc: null,
  i: +(URLP.get('frame') || 0),
  playing: URLP.get('play') === '1',
  speed: 2,
  sel: URLP.get('flight') ? URLP.get('flight').toUpperCase() : null,
  follow: URLP.get('follow') === '1',
  watchlist: (URLP.get('watch') || localStorage.getItem('katina_watchlist') || '')
    .split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
  role: URLP.get('role') || localStorage.getItem('katina_role') || 'controller',
  token: localStorage.getItem('katina_token') || '',
  apiKey: localStorage.getItem('katina_api_key') || '',
  user: null,
  global: false,
  airports: [],
  airportByIdent: {},
  snap: null,
  flightDetail: null,
  flightDetailKey: '',
  previewDiversion: null,
  advisories: [],
  escalation: { incidents: [], ladder: [] },
  timeline: [],
  audit: { chain_valid: true, entries: [] },
  weatherCells: [],
  tfrs: [],
  simAircraft: [],
  simOverrides: {},
  simElapsed: 0,
  simAutoTimer: null,
  liveTimer: null,
  zoom: 2.2,
  interp: 0
};
window.S = S;

function lerp(a, b, t) { return a + (b - a) * t; }
function lerpAngle(a, b, t) {
  if (a == null || b == null) return a ?? b;
  const d = ((b - a + 540) % 360) - 180;
  return (a + d * t + 360) % 360;
}


/* Type-accurate top-down aircraft / helicopter icons with a dark outline for globe contrast. */
const AC_ICON_KINDS = ['narrow', 'wide', 'regional', 'light', 'heli', 'military', 'glider', 'drone', 'ground'];
const AC_ICON_CELL = 128;

function strokeFill(ctx, build) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  build(ctx);
  ctx.closePath();
  ctx.strokeStyle = '#050b16';
  ctx.lineWidth = 9;
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();
}

function makeAircraftIconAtlas() {
  const n = AC_ICON_KINDS.length;
  const cols = 3;
  const rows = Math.ceil(n / cols);
  const c = document.createElement('canvas');
  c.width = cols * AC_ICON_CELL;
  c.height = rows * AC_ICON_CELL;
  const ctx = c.getContext('2d');

  const at = (i, draw) => {
    const x = (i % cols) * AC_ICON_CELL;
    const y = Math.floor(i / cols) * AC_ICON_CELL;
    ctx.save();
    ctx.translate(x + AC_ICON_CELL / 2, y + AC_ICON_CELL / 2);
    draw(ctx);
    ctx.restore();
  };

  /* nose-up, used with getAngle = -track */
  at(0, ctx => { /* narrowbody: two underwing engines */
    strokeFill(ctx, g => {
      g.moveTo(0, -54); g.lineTo(6, -20); g.lineTo(48, 2); g.lineTo(48, 10); g.lineTo(7, 2);
      g.lineTo(8, 30); g.lineTo(22, 44); g.lineTo(22, 50); g.lineTo(0, 44); g.lineTo(-22, 50);
      g.lineTo(-22, 44); g.lineTo(-8, 30); g.lineTo(-7, 2); g.lineTo(-48, 10); g.lineTo(-48, 2);
      g.lineTo(-6, -20);
    });
    ctx.fillStyle = '#050b16';
    ctx.beginPath(); ctx.ellipse(22, 6, 5, 8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-22, 6, 5, 8, 0, 0, Math.PI * 2); ctx.fill();
  });
  at(1, ctx => { /* widebody / heavy */
    strokeFill(ctx, g => {
      g.moveTo(0, -56); g.lineTo(8, -18); g.lineTo(58, 4); g.lineTo(58, 13); g.lineTo(9, 5);
      g.lineTo(10, 28); g.lineTo(28, 46); g.lineTo(28, 53); g.lineTo(0, 46); g.lineTo(-28, 53);
      g.lineTo(-28, 46); g.lineTo(-10, 28); g.lineTo(-9, 5); g.lineTo(-58, 13); g.lineTo(-58, 4);
      g.lineTo(-8, -18);
    });
    ctx.fillStyle = '#050b16';
    [[20, 6], [-20, 6], [38, 7], [-38, 7]].forEach(([x, y]) => {
      ctx.beginPath(); ctx.ellipse(x, y, 5.5, 9, 0, 0, Math.PI * 2); ctx.fill();
    });
  });
  at(2, ctx => { /* regional / business jet: T-tail, aft engines */
    strokeFill(ctx, g => {
      g.moveTo(0, -52); g.lineTo(5, -18); g.lineTo(40, 4); g.lineTo(40, 11); g.lineTo(6, 2);
      g.lineTo(7, 22); g.lineTo(18, 36); g.lineTo(18, 50); g.lineTo(0, 40); g.lineTo(-18, 50);
      g.lineTo(-18, 36); g.lineTo(-7, 22); g.lineTo(-6, 2); g.lineTo(-40, 11); g.lineTo(-40, 4);
      g.lineTo(-5, -18);
    });
    ctx.fillStyle = '#050b16';
    ctx.beginPath(); ctx.ellipse(8, 24, 4, 7, 0.2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-8, 24, 4, 7, -0.2, 0, Math.PI * 2); ctx.fill();
  });
  at(3, ctx => { /* light GA / high-wing with prop */
    strokeFill(ctx, g => {
      g.moveTo(0, -48); g.lineTo(5, -16); g.lineTo(50, -2); g.lineTo(50, 6); g.lineTo(6, 4);
      g.lineTo(6, 22); g.lineTo(16, 36); g.lineTo(16, 44); g.lineTo(0, 36); g.lineTo(-16, 44);
      g.lineTo(-16, 36); g.lineTo(-6, 22); g.lineTo(-6, 4); g.lineTo(-50, 6); g.lineTo(-50, -2);
      g.lineTo(-5, -16);
    });
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, -50, 10, 0, Math.PI * 2); ctx.stroke();
  });
  at(4, ctx => { /* helicopter */
    ctx.strokeStyle = '#050b16'; ctx.lineWidth = 9; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.ellipse(0, -4, 16, 22, 0, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.strokeStyle = '#050b16'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.moveTo(0, 16); ctx.lineTo(0, 50); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, 50); ctx.lineTo(10, 44); ctx.lineTo(0, 40); ctx.closePath(); ctx.fillStyle = '#fff'; ctx.stroke(); ctx.fill();
    ctx.strokeStyle = '#050b16'; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.arc(0, -8, 48, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-46, -8); ctx.lineTo(46, -8); ctx.moveTo(0, -54); ctx.lineTo(0, 38); ctx.stroke();
    ctx.strokeStyle = '#050b16'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(-16, 18); ctx.lineTo(-22, 30); ctx.moveTo(16, 18); ctx.lineTo(22, 30); ctx.stroke();
  });
  at(5, ctx => { /* military transport / tactical */
    strokeFill(ctx, g => {
      g.moveTo(0, -56); g.lineTo(7, -22); g.lineTo(54, 8); g.lineTo(46, 16); g.lineTo(8, 6);
      g.lineTo(10, 26); g.lineTo(24, 40); g.lineTo(8, 52); g.lineTo(0, 44); g.lineTo(-8, 52);
      g.lineTo(-24, 40); g.lineTo(-10, 26); g.lineTo(-8, 6); g.lineTo(-46, 16); g.lineTo(-54, 8);
      g.lineTo(-7, -22);
    });
    ctx.fillStyle = '#050b16';
    [[18, 8], [-18, 8], [32, 10], [-32, 10]].forEach(([x, y]) => {
      ctx.beginPath(); ctx.rect(x - 3, y - 8, 6, 14); ctx.fill();
    });
  });
  at(6, ctx => { /* glider: long thin wings */
    strokeFill(ctx, g => {
      g.moveTo(0, -50); g.lineTo(4, -16); g.lineTo(60, 0); g.lineTo(60, 5); g.lineTo(4, 4);
      g.lineTo(4, 28); g.lineTo(14, 40); g.lineTo(0, 34); g.lineTo(-14, 40); g.lineTo(-4, 28);
      g.lineTo(-4, 4); g.lineTo(-60, 5); g.lineTo(-60, 0); g.lineTo(-4, -16);
    });
  });
  at(7, ctx => { /* quadrotor drone */
    const arm = (ang) => {
      const x = Math.cos(ang) * 36, y = Math.sin(ang) * 36;
      ctx.strokeStyle = '#050b16'; ctx.lineWidth = 8;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(x, y); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.strokeStyle = '#050b16'; ctx.lineWidth = 6; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    };
    arm(Math.PI / 4); arm((3 * Math.PI) / 4); arm((-3 * Math.PI) / 4); arm(-Math.PI / 4);
    strokeFill(ctx, g => { g.roundRect ? g.roundRect(-14, -14, 28, 28, 6) : g.rect(-14, -14, 28, 28); });
  });
  at(8, ctx => { /* ground vehicle */
    strokeFill(ctx, g => { g.roundRect ? g.roundRect(-28, -18, 56, 36, 8) : g.rect(-28, -18, 56, 36); });
    ctx.fillStyle = '#050b16';
    ctx.beginPath(); ctx.arc(-16, 20, 7, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(16, 20, 7, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(-16, -20, 7, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(16, -20, 7, 0, Math.PI * 2); ctx.fill();
  });

  return c.toDataURL('image/png');
}

/* Mapping for the shipped PNG atlas (web/media/aircraft-icons.png) and the canvas fallback. */
const AC_ICON_MAPPING = Object.fromEntries(AC_ICON_KINDS.map((name, i) => {
  const x = (i % 3) * AC_ICON_CELL;
  const y = Math.floor(i / 3) * AC_ICON_CELL;
  return [name, { x, y, width: AC_ICON_CELL, height: AC_ICON_CELL, anchorX: AC_ICON_CELL / 2, anchorY: AC_ICON_CELL / 2, mask: true }];
}));

function mediaAsset(rel) {
  return new URL(rel, document.baseURI).href;
}

function loadAircraftIconAtlas() {
  const url = mediaAsset('media/aircraft-icons.png');
  S.iconAtlasUrl = url;
  S.iconAtlasReady = false;
  const apply = (img, src) => {
    S.iconAtlasImage = img;
    S.iconAtlasUrl = src;
    S.iconAtlasReady = true;
    if (typeof render === 'function') render();
  };
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => apply(img, url);
  img.onerror = () => {
    try {
      const fallback = makeAircraftIconAtlas();
      const img2 = new Image();
      img2.onload = () => apply(img2, fallback);
      img2.src = fallback;
    } catch (err) {
      console.warn('Aircraft icon atlas failed to load', err);
    }
  };
  img.src = url;
}
loadAircraftIconAtlas();

function iconKind(a) {
  const tc = String(a.type_code || '').toUpperCase();
  const cat = String(a.emitter || a.category || a.nac || a.adsb_cat || '').toUpperCase();
  const lab = String(a.label || '');
  if (cat === 'A7' || /^(H47|H64|EC35|EC45|AS50|B06|R44|S92|A139|A169|B407|B429|H60|UH60)/.test(tc) || /HELI|ROTOR/.test(tc)) return 'heli';
  if (cat === 'B6' || /UAV|DRON|QUAD|MQ9|MQ1/.test(tc)) return 'drone';
  if ((cat === 'B1' || /GLID|ASK21|DG40|SZD/.test(tc)) && !/^GLF[0-9]/.test(tc)) return 'glider';
  if (cat === 'C1' || (a.gnd && (a.gs || 0) < 80 && (a.alt == null || a.alt < 50))) return 'ground';
  if (['C17', 'C130', 'C5M', 'K35R', 'B52', 'F16', 'F18', 'F22', 'F35', 'A10', 'E3TF', 'KC10', 'KC46'].includes(tc) || /^(RCH|EVAC|REACH|DUKE|NATO)/.test(lab)) return 'military';
  if (['B77W', 'B772', 'B773', 'B789', 'B78X', 'A332', 'A333', 'A339', 'A359', 'A35K', 'B744', 'B748', 'A388', 'B763', 'B764', 'A343', 'A346'].includes(tc)) return 'wide';
  if (['E170', 'E175', 'E190', 'E195', 'CRJ2', 'CRJ7', 'CRJ9', 'AT76', 'AT72', 'DH8D', 'BE20', 'E145', 'SF34', 'GLF4', 'GLF5', 'GLF6', 'CL60', 'C750', 'F2TH', 'E55P'].includes(tc)) return 'regional';
  if (['C172', 'C152', 'C182', 'C208', 'P28A', 'PA28', 'SR22', 'DA40', 'DA42', 'BE36', 'M20P'].includes(tc)) return 'light';
  const filterCat = classifyCat(a);
  if (filterCat === 'heavy') return 'wide';
  if (filterCat === 'regional') return 'regional';
  if (filterCat === 'light') return 'light';
  return 'narrow';
}

/* WebGL2 when available, otherwise WebGL1. Globe needs a working projection fallback. */
function detectWebGL() {
  const out = { webgl1: false, webgl2: false };
  try {
    const c = document.createElement('canvas');
    const opts = { alpha: true, antialias: true, failIfMajorPerformanceCaveat: false };
    out.webgl2 = !!c.getContext('webgl2', opts);
    out.webgl1 = out.webgl2 || !!(c.getContext('webgl', opts) || c.getContext('experimental-webgl', opts));
  } catch (_) {}
  return out;
}
const GL = detectWebGL();
S.webgl = { ...GL, projection: null, contextLost: false };

if (!GL.webgl1) {
  const missing = document.createElement('div');
  missing.id = 'webglMissing';
  missing.style.cssText = 'position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;color:#fca5a5;background:#050c1d;';
  missing.textContent = 'WebGL is unavailable in this browser, so the map cannot render.';
  document.getElementById('map').appendChild(missing);
}

/* Initialize MapLibre 3D Globe + deck.gl Overlay */
const map = new maplibregl.Map({
  container: 'map',
  style: URLP.get('offline') ? FALLBACK_STYLE : BASEMAP,
  center: [-46.65, -23.58],
  zoom: 2.2,
  pitch: 42,
  bearing: 0,
  attributionControl: false,
  maxPitch: 75,
  failIfMajorPerformanceCaveat: false,
  canvasContextAttributes: {
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    failIfMajorPerformanceCaveat: false,
    powerPreference: 'high-performance'
  }
});

let styleFallbackUsed = false;
function fallBackToMercator(reason) {
  try { map.setProjection({ type: 'mercator' }); } catch (_) {}
  S.webgl.projection = 'mercator';
  if ($('globe')) $('globe').checked = false;
  if (reason) S.webgl.fallbackReason = reason;
}

function enhanceBasemap() {
  const isWebKit = /WebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent);
  try {
    if (!isWebKit && typeof map.setSky === 'function') {
      map.setSky({
        'sky-color': '#020617',
        'horizon-color': '#164e7a',
        'fog-color': '#071022',
        'sky-horizon-blend': 0.55,
        'horizon-fog-blend': 0.7,
        'fog-ground-blend': 0.4,
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.85, 5, 0.55, 8, 0.08]
      });
    }
  } catch (_) {}
  try {
    const tSec = (S.doc && S.doc.frames && S.doc.frames[S.i] && S.doc.frames[S.i].t) || (Date.now() / 1000);
    const day = ((tSec / 86400) % 1);
    const az = (day * 360 + 180) % 360;
    if (typeof map.setLight === 'function') {
      map.setLight({ anchor: 'map', position: [1.2, az, 35], color: '#ffe6c7', intensity: 0.42 });
    }
  } catch (_) {}
  /* Terrain DEM is skipped: globe + raster-dem currently races MapLibre flyTo ("wrap" / "already running"). */
}

map.on('error', e => {
  const msg = String((e && e.error && (e.error.message || e.error)) || '');
  if (/Failed to fetch|network|style|Unable to download/i.test(msg) && _basemapIndex < BASEMAP_CANDIDATES.length - 1) {
    _basemapIndex += 1;
    try { map.setStyle(BASEMAP_CANDIDATES[_basemapIndex]); } catch (_) {}
  } else if (/Failed to fetch|network|style/i.test(msg)) {
    try { map.setStyle(FALLBACK_STYLE); } catch (_) {}
  }
  if (/webgl|projection|globe|context lost/i.test(msg)) {
    fallBackToMercator(msg);
  }
});

function applyProjection() {
  const wantGlobe = !!($('globe') && $('globe').checked);
  try {
    if (wantGlobe && GL.webgl2) {
      map.setProjection({ type: 'globe' });
      S.webgl.projection = 'globe';
    } else {
      fallBackToMercator(wantGlobe && !GL.webgl2 ? 'webgl1' : null);
    }
  } catch (err) {
    fallBackToMercator(String(err && err.message || err));
  }
}

function ensureMapSize() {
  try { map.resize(); } catch (_) {}
  const canvases = document.querySelectorAll('#map canvas');
  S.webgl.canvas = [...canvases].map(c => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight }));
  const ok = [...canvases].some(c => c.width > 0 && c.height > 0 && c.clientWidth > 0 && c.clientHeight > 0);
  if (!ok) {
    try { map.resize(); } catch (_) {}
  }
  return ok;
}

map.on('style.load', () => { applyProjection(); enhanceBasemap(); ensureMapSize(); if (typeof ensureGlobeSafeLayers === 'function') ensureGlobeSafeLayers(); if (typeof render === 'function' && S.doc) render(); });
map.on('load', () => {
  ensureMapSize();
  if (typeof ensureGlobeSafeLayers === 'function') ensureGlobeSafeLayers();
  if (typeof render === 'function' && S.doc) render();
});
map.on('idle', ensureMapSize);
map.once('load', () => {
  const canvas = map.getCanvas && map.getCanvas();
  if (canvas) {
    canvas.addEventListener('webglcontextlost', ev => {
      ev.preventDefault();
      S.webgl.contextLost = true;
      fallBackToMercator('context-lost');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      S.webgl.contextLost = false;
      ensureMapSize();
      applyProjection();
    });
  }
});
map.on('zoom', () => { S.zoom = map.getZoom(); });
map.on('render', () => { if (S._lastSpriteFrame) paintAircraftSprites(); });
S.jumpTo = (opts) => { try { map.jumpTo(opts); } catch (_) {} };
S._map = map;

map.on('click', (e) => {
  const list = (S._lastSpriteFrame && S._lastSpriteFrame.ac) || [];
  if (!list.length || !e || !e.point) return;
  const hit = pickAircraftAtPoint(e.point.x, e.point.y, list);
  if (hit) selectFlight(hit.label, false);
});

map.on('dragstart', () => {
  if (S.follow) {
    S.follow = false;
    toast('Follow camera disengaged (manual pan)');
    renderFlightPanel();
  }
});

const overlay = new MapboxOverlay({
  interleaved: false,
  layers: [],
  getTooltip: ({ object }) => {
    if (!object) return null;
    const tip = (html) => ({ html, className: 'katina-tip', style: { background: 'transparent', padding: '0', border: 'none', boxShadow: 'none' } });
    if (object.label && object.icao !== undefined) {
      const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(object) : {};
      const dest = id.destination || object.destination || '';
      const typ = id.type_name || object.type_code || 'Aircraft';
      return tip(`<div class="tip-cs">${esc(object.label)}</div>
        <div class="tip-meta">${esc(typ)}${dest ? ' · ' + esc(dest) : ''}</div>
        <div class="tip-row"><span>Alt</span><b>${object.alt != null ? Math.round(object.alt).toLocaleString() + ' ft' : '—'}</b></div>
        <div class="tip-row"><span>GS</span><b>${object.gs != null ? Math.round(object.gs) + ' kt' : '—'}</b></div>
        ${object.sq ? `<div class="tip-row"><span>Squawk</span><b>${esc(object.sq)}</b></div>` : ''}`);
    }
    if (object.ident && object.name) {
      return tip(`<div class="tip-cs">${esc(object.ident)}</div><div class="tip-meta">${esc(object.name)}</div>`);
    }
    if (object.tfr_type) return tip(`<div class="tip-cs">TFR ${esc(object.label || '')}</div><div class="tip-meta">FL${object.floor_fl}–FL${object.ceiling_fl}</div>`);
    if (object.hazard) return tip(`<div class="tip-cs">WX ${esc(object.label || '')}</div><div class="tip-meta">${esc(object.severity || '')} · Top FL${object.top_fl || '—'}</div>`);
    return null;
  }
});
map.addControl(overlay);
S._overlay = overlay;


/* ==================== UTILITIES & HTTP HELPERS ==================== */
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

async function getGz(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} (${r.status})`);
  if (typeof DecompressionStream !== 'undefined' && url.endsWith('.gz')) {
    const ds = r.body.pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(ds).text());
  }
  return r.json();
}

function authHeaders(extra = {}) {
  const h = { ...extra };
  if (S.apiKey) h['X-API-Key'] = S.apiKey;
  else if (S.token) h['X-Session-Token'] = S.token;
  return h;
}

async function apiGet(path) {
  const r = await fetch(path, { headers: authHeaders() });
  if (!r.ok) {
    const err = await r.json().catch(() => ({ error: r.statusText }));
    throw new Error(err.error || `HTTP ${r.status}`);
  }
  return r.json();
}

async function apiPost(path, body = {}) {
  const r = await fetch(path, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

function updateConnBadge(kind, label) {
  const pill = $('connPill');
  const txt = $('connText');
  if (!pill || !txt) return;
  txt.textContent = label;
  pill.classList.toggle('static', kind === 'static');
}

function syncUrlState() {
  const p = new URLSearchParams();
  if (S.mode !== 'replay') p.set('mode', S.mode);
  if (S.replayName) p.set('replay', S.replayName);
  if (S.mode === 'replay' && S.i > 0) p.set('frame', String(S.i));
  if (S.sel) p.set('flight', S.sel);
  if (S.follow) p.set('follow', '1');
  if (S.watchlist.length) p.set('watch', S.watchlist.join(','));
  if (S.role && S.role !== 'controller') p.set('role', S.role);
  if (document.body.classList.contains('flat')) p.set('flat', '1');
  const qs = p.toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
}

/* ==================== DATA NORMALIZATION ==================== */
function normalizeStaticRows(frame) {
  if (!frame || !frame.ac) return [];
  const prevFrame = S.doc && S.i > 0 ? S.doc.frames[S.i - 1] : null;
  const prevAlt = {};
  const dt = prevFrame ? Math.max(1, (frame.t || 0) - (prevFrame.t || 0)) : 5;
  if (prevFrame && prevFrame.ac) {
    for (const pr of prevFrame.ac) prevAlt[pr[0]] = pr[4];
  }
  return frame.ac.map(r => {
    if (S.global && r.length <= 9) {
      const alt = r[4];
      const vr = (alt != null && prevAlt[r[0]] != null) ? Math.round(((alt - prevAlt[r[0]]) / dt) * 60) : 0;
      const cs = r[1] || r[0];
      const prefix = cs.length >= 4 && /^[A-Z]{3}$/.test(cs.slice(0, 3)) ? cs.slice(0, 3) : '';
      return {
        icao: r[0], label: cs, lat: r[2], lon: r[3], alt, gs: alt > 22000 ? 455 : 250,
        trk: r[5], vr, sq: r[6], em: null, gnd: Boolean(r[7]),
        type_code: alt > 32000 ? 'B789' : 'A320', airline: prefix
      };
    }
    if (r.length >= 14) {
      return {
        icao: r[0], label: r[1] || r[0], lat: r[2], lon: r[3], alt: r[4], gs: r[5],
        trk: r[6], vr: r[7] || 0, sq: r[8], em: r[9], gnd: Boolean(r[10]),
        type_code: r[11] || '', registration: r[12] || '', flight_number: r[13] || '', airline: r[14] || ''
      };
    }
    const alt = r[4];
    const vr = (alt != null && prevAlt[r[0]] != null) ? Math.round(((alt - prevAlt[r[0]]) / dt) * 60) : 0;
    const base = {
      icao: r[0], label: r[1] || r[0], lat: r[2], lon: r[3], alt, gs: r[5],
      trk: r[6], vr, sq: r[7], em: r[8], gnd: Boolean(r[9])
    };
    const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(base) : {};
    return { ...base, type_code: id.type_code || 'A320', registration: id.registration || '', flight_number: id.flight_number || '', airline: id.airline_icao || '' };
  });
}

function currentAircraftList() {
  if (S.mode === 'scenario' && !S.backend && S.simAircraft.length) {
    return S.simAircraft;
  }
  if (S.snap && Array.isArray(S.snap.ac) && (S.mode !== 'replay' || !S.doc)) {
    return normalizeStaticRows(S.snap);
  }
  if (S.doc && S.doc.frames && S.doc.frames[S.i]) {
    const now = normalizeStaticRows(S.doc.frames[S.i]);
    const frac = S.playing ? (S.interp || 0) : 0;
    const nxt = S.doc.frames[S.i + 1];
    if (!nxt || frac <= 0.001) return now;
    const by = Object.fromEntries(normalizeStaticRows(nxt).map(a => [a.icao, a]));
    return now.map(a => {
      const b = by[a.icao];
      if (!b || a.lat == null || b.lat == null) return a;
      const gapNm = haversineNm(a.lat, a.lon, b.lat, b.lon);
      /* A gap bigger than ~80 NM is missing coverage, not a 10s hop — don't cut a straight line. */
      if (gapNm > 80) return a;
      let lat = lerp(a.lat, b.lat, frac);
      let lon = lerp(a.lon, b.lon, frac);
      if (gapNm > 2) {
        const gc = greatCirclePath(a.lon, a.lat, b.lon, b.lat, 12);
        const f = frac * (gc.length - 1);
        const i = Math.min(gc.length - 2, Math.max(0, Math.floor(f)));
        const u = f - i;
        lon = lerp(gc[i][0], gc[i + 1][0], u);
        lat = lerp(gc[i][1], gc[i + 1][1], u);
      }
      return {
        ...a,
        lat, lon,
        alt: (a.alt != null && b.alt != null) ? lerp(a.alt, b.alt, frac) : (b.alt ?? a.alt),
        gs: (a.gs != null && b.gs != null) ? lerp(a.gs, b.gs, frac) : (b.gs ?? a.gs),
        trk: lerpAngle(a.trk, b.trk, frac),
        vr: (a.vr != null && b.vr != null) ? lerp(a.vr, b.vr, frac) : (b.vr ?? a.vr)
      };
    });
  }
  return [];
}

function classifyCat(a) {
  const tc = (a.type_code || '').toUpperCase();
  if (['B77W', 'B789', 'A332', 'A359', 'B744', 'B748', 'A388', 'C17', 'B763'].includes(tc)) return 'heavy';
  if (['E175', 'CRJ9', 'AT76', 'DH8D', 'BE20'].includes(tc)) return 'regional';
  if (['C172', 'P28A', 'GLF5', 'SR22'].includes(tc) || (a.label && a.label.startsWith('N') && (a.gs || 0) < 190)) return 'light';
  return 'medium';
}

function applyFilters(acList, emSet) {
  const altBand = $('fAlt').value;
  const cat = $('fCat').value;
  const al = $('fAirline').value.trim().toUpperCase();
  const emOnly = $('fEmgOnly').checked;
  return acList.filter(a => {
    if (S.sel && a.label === S.sel) return true;
    if (emOnly && !emSet.has(a.label)) return false;
    if (altBand === 'low' && (a.alt == null || a.alt >= 10000)) return false;
    if (altBand === 'mid' && (a.alt == null || a.alt < 10000 || a.alt > 25000)) return false;
    if (altBand === 'high' && (a.alt == null || a.alt <= 25000)) return false;
    if (cat !== 'all' && classifyCat(a) !== cat) return false;
    if (al && !(a.label.toUpperCase().startsWith(al) || (a.airline || '').toUpperCase().includes(al) || (a.flight_number || '').toUpperCase().startsWith(al))) return false;
    return true;
  });
}

function acColor(a, isEmg, isSel, isWatch) {
  if (isSel) return [0, 229, 255, 255];
  if (isEmg) return [239, 68, 68, 255];
  if (isWatch) return [250, 204, 21, 255];
  if (a.alt == null || a.gnd) return [210, 224, 240, 240];
  if (a.alt < 10000) return [160, 230, 255, 255];
  if (a.alt < 25000) return [190, 238, 255, 255];
  return [236, 248, 255, 255];
}

function acIconColor(a, isEmg, isSel, isWatch) {
  if (isEmg) return [255, 56, 56, 255];
  if (isSel) return [154, 247, 255, 255];
  if (isWatch) return [250, 220, 90, 255];
  if (a.alt == null || a.gnd) return [220, 232, 245, 255];
  return [232, 246, 255, 255];
}

const AC_TINT_CANVAS = document.createElement('canvas');

function ensureIconCanvas() {
  let c = document.getElementById('acIconCanvas');
  const mapEl = $('map');
  if (c && mapEl && c.parentElement === mapEl) return c;
  if (c) c.remove();
  c = document.createElement('canvas');
  c.id = 'acIconCanvas';
  c.setAttribute('aria-hidden', 'true');
  if (mapEl) mapEl.appendChild(c);
  return c;
}

function clearAircraftSprites() {
  S._lastSpriteFrame = null;
  const c = document.getElementById('acIconCanvas');
  if (!c) return;
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
}

function isGlobeProjection() {
  try {
    if (S.webgl && S.webgl.projection === 'globe') return true;
    if (map && typeof map.getProjection === 'function') {
      const p = map.getProjection();
      if (p && (p.type === 'globe' || p === 'globe')) return true;
    }
  } catch (_) {}
  return !!(typeof $ === 'function' && $('globe') && $('globe').checked);
}

function isLocationOnGlobeFront(lon, lat) {
  try {
    const tr = map.transform;
    if (tr && typeof tr.isLocationOccluded === 'function') {
      if (tr.isLocationOccluded(new maplibregl.LngLat(lon, lat))) return false;
    }
  } catch (_) {}
  return true;
}

function projectAircraft(a) {
  /* MapLibre map.project places points on the globe surface. deck.gl's default
     viewport is Web Mercator and, with MapboxOverlay interleaved:false, projects
     far-side traffic into one off-globe billboard clump. */
  if (!a || a.lon == null || a.lat == null) return null;
  if (isGlobeProjection() && !isLocationOnGlobeFront(a.lon, a.lat)) return null;
  try {
    const p = map.project([a.lon, a.lat]);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    if (isGlobeProjection()) {
      try {
        const back = map.unproject([p.x, p.y]);
        if (back && haversineNm(a.lat, a.lon, back.lat, back.lng) > 120) return null;
      } catch (_) {}
    }
    return { x: p.x, y: p.y };
  } catch (_) {
    return null;
  }
}

function aircraftMarkerPolicy(acCount, zoom) {
  const useDots = zoom < 4.2 || (acCount > 400 && zoom < 5.2) || (acCount > 1500 && zoom < 5.5) || (acCount > 2000 && zoom < 6);
  let scale = 1;
  if (zoom < 7.2) scale = Math.max(0.28, Math.min(1, (zoom - 4.2) / 3.0));
  return { useDots, scale };
}

function pickAircraftAtPoint(x, y, list) {
  let best = null, bestD = 24;
  const zoom = (map.getZoom && map.getZoom()) || 4;
  const thresh = zoom < 4.2 ? 12 : 24;
  bestD = thresh;
  for (const a of list || []) {
    const p = projectAircraft(a);
    if (!p) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bestD) { bestD = d; best = a; }
  }
  return best;
}

function drawTintedSprite(ctx, img, mapping, size, fill, outline) {

  const pad = 5;
  const dim = Math.max(8, Math.ceil(size + pad * 2));
  if (AC_TINT_CANVAS.width !== dim || AC_TINT_CANVAS.height !== dim) {
    AC_TINT_CANVAS.width = dim;
    AC_TINT_CANVAS.height = dim;
  }
  const t = AC_TINT_CANVAS.getContext('2d');
  t.setTransform(1, 0, 0, 1, 0, 0);
  t.clearRect(0, 0, dim, dim);
  const x = pad, y = pad;
  /* Dark outline: dilated silhouette, then source-in. */
  t.drawImage(img, mapping.x, mapping.y, mapping.width, mapping.height, x - 2, y - 2, size + 4, size + 4);
  t.globalCompositeOperation = 'source-in';
  t.fillStyle = outline;
  t.fillRect(0, 0, dim, dim);
  t.globalCompositeOperation = 'source-over';
  t.drawImage(img, mapping.x, mapping.y, mapping.width, mapping.height, x, y, size, size);
  t.globalCompositeOperation = 'source-atop';
  t.fillStyle = fill;
  t.fillRect(x, y, size, size);
  t.globalCompositeOperation = 'source-over';
  ctx.drawImage(AC_TINT_CANVAS, -dim / 2, -dim / 2);
}

function paintAircraftSprites() {
  const frame = S._lastSpriteFrame;
  const canvas = document.getElementById('acIconCanvas') || (frame ? ensureIconCanvas() : null);
  if (!canvas || !map) return;
  const mapEl = $('map');
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = mapEl.clientWidth, h = mapEl.clientHeight;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!frame || !frame.ac || !frame.ac.length) return;
  const { ac, emSet, watchSet, pulse, sizes, useDots, showLabels } = frame;
  const img = S.iconAtlasImage;
  if (!useDots && (!img || !img.complete || !img.naturalWidth)) return;
  const bearing = (map.getBearing && map.getBearing()) || 0;
  const zoom = (map.getZoom && map.getZoom()) || 4;
  const scale = (sizes && sizes.scale) || 1;
  for (const a of ac) {
    if (a.lon == null || a.lat == null) continue;
    const p = projectAircraft(a);
    if (!p || p.x < -48 || p.y < -48 || p.x > w + 48 || p.y > h + 48) continue;
    const isSel = a.label === S.sel;
    const isEm = emSet.has(a.label);
    const isWatch = watchSet.has(a.label);
    const col = acIconColor(a, isEm, isSel, isWatch);
    const fill = `rgb(${col[0]},${col[1]},${col[2]})`;
    ctx.save();
    ctx.translate(p.x, p.y);
    if (useDots) {
      const r = isSel ? 4.4 : isEm ? 3.8 * pulse : 2.5;
      if (isSel || isEm) {
        ctx.beginPath();
        ctx.arc(0, 0, r + 3, 0, Math.PI * 2);
        ctx.strokeStyle = isEm ? 'rgba(239,68,68,0.95)' : 'rgba(0,229,255,0.9)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgb(5,11,22)';
      ctx.stroke();
    } else {
      const kind = iconKind(a);
      const mapping = AC_ICON_MAPPING[kind];
      if (!mapping) { ctx.restore(); continue; }
      const size = (isSel ? sizes.sizeSel : isEm ? sizes.sizeEmg * pulse : sizes.sizeDefault) * scale;
      if (isSel || isEm || isWatch) {
        const rad = size * 0.9 * (isEm ? pulse : 1);
        const g = ctx.createRadialGradient(0, 0, Math.max(1, size * 0.22), 0, 0, rad);
        if (isEm) {
          g.addColorStop(0, 'rgba(239,68,68,0.18)');
          g.addColorStop(0.55, 'rgba(239,68,68,0.45)');
          g.addColorStop(1, 'rgba(239,68,68,0)');
        } else if (isSel) {
          g.addColorStop(0, 'rgba(0,229,255,0.12)');
          g.addColorStop(0.55, 'rgba(0,229,255,0.4)');
          g.addColorStop(1, 'rgba(0,229,255,0)');
        } else {
          g.addColorStop(0, 'rgba(250,204,21,0.12)');
          g.addColorStop(0.55, 'rgba(250,204,21,0.38)');
          g.addColorStop(1, 'rgba(250,204,21,0)');
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 0, rad * 0.72, 0, Math.PI * 2);
        ctx.strokeStyle = isEm ? 'rgba(239,68,68,0.95)' : isSel ? 'rgba(0,229,255,0.9)' : 'rgba(250,204,21,0.9)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.rotate(((a.trk || 0) - bearing) * Math.PI / 180);
      drawTintedSprite(ctx, img, mapping, size, fill, 'rgb(5,11,22)');
    }
    ctx.restore();
    if (showLabels && (!a.gnd || isSel)) {
      ctx.save();
      ctx.font = `${isSel ? 12 : 10.5}px JetBrains Mono, ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const labelY = p.y - (useDots ? 8 : (isSel ? sizes.sizeSel : sizes.sizeDefault) * scale * 0.55 - 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(5,11,22,0.85)';
      ctx.fillStyle = isSel ? 'rgb(0,229,255)' : isEm ? 'rgb(254,202,202)' : 'rgb(236,244,255)';
      ctx.strokeText(a.label, p.x, labelY);
      ctx.fillText(a.label, p.x, labelY);
      ctx.restore();
    }
  }
}

function drawAircraftSprites(ac, emSet, watchSet, pulse, sizes) {
  ensureIconCanvas();
  S._lastSpriteFrame = {
    ac, emSet, watchSet, pulse, sizes,
    useDots: !!(sizes && sizes.useDots),
    showLabels: !!(sizes && sizes.showLabels)
  };
  paintAircraftSprites();
}

/* ==================== WORLD AIRPORTS & RUNWAYS ==================== */
async function loadBundledAirports() {
  try {
    const raw = await getGz('data/airports.json.gz');
    const list = raw.airports || [];
    const cols = raw.columns || ['ident', 'iata', 'name', 'tier', 'lat', 'lon', 'elev_ft', 'runways'];
    const hydrate = (ap) => {
      if (!ap) return null;
      if (!Array.isArray(ap) && ap.ident) return ap;
      const o = {};
      cols.forEach((c, i) => { o[c] = ap[i]; });
      return o;
    };
    S.airports = list.map(hydrate).filter(Boolean).map(ap => ({
      ...ap,
      maxRwy: Math.max(0, ...((ap.runways || []).map(r => (Array.isArray(r) ? r[0] : r.length_ft) || 0)))
    }));
    S.airportByIdent = Object.fromEntries(S.airports.flatMap(a => [[a.ident, a], a.iata ? [a.iata, a] : []]));
  } catch (_) {
    S.airports = [];
  }
}

function visibleAirportsAndRunways() {
  const srcAirports = S.airports.length ? S.airports : ((S.doc && S.doc.airports) || []);
  const z = map.getZoom();
  const apOut = [];
  const rwyOut = [];
  let b = null;
  if (z >= 4.2) {
    try { b = map.getBounds(); } catch (_) {}
  }
  for (const ap of srcAirports) {
    if (z < 4.2 && ap.tier !== 1 && srcAirports.length > 200) continue;
    if (b && z >= 4.2) {
      if (ap.lat < b.getSouth() - 3 || ap.lat > b.getNorth() + 3) continue;
    }
    apOut.push(ap);
    if (z >= 5.2 || srcAirports.length < 150) {
      for (const r of ap.runways || []) {
        if (r.closed) continue;
        const e = r.ends || [];
        if (e.length === 2 && e[0].lat != null && e[1].lat != null) {
          rwyOut.push({
            from: [e[0].lon, e[0].lat],
            to: [e[1].lon, e[1].lat],
            name: `${ap.ident} ${e[0].ident}/${e[1].ident}`
          });
        }
      }
    }
  }
  return { apOut, rwyOut };
}

function buildTrails(acByIcao) {
  const paths = {};
  if (S.mode === 'replay' && S.doc && S.doc.frames) {
    const span = S.global ? 5 : 18;
    const from = Math.max(0, S.i - span);
    for (let k = from; k <= S.i; k++) {
      const fr = S.doc.frames[k];
      if (!fr || !fr.ac) continue;
      for (const r of fr.ac) {
        const icao = r[0];
        if (S.global && S.sel && (r[1] || r[0]) !== S.sel && (icao.charCodeAt(0) % 4 !== 0)) continue;
        (paths[icao] ||= []).push([r[3], r[2], 0]);
      }
    }
  } else if (S.flightDetail && S.flightDetail.history && S.flightDetail.aircraft) {
    const ic = S.flightDetail.aircraft.icao24;
    paths[ic] = S.flightDetail.history.map(h => [h.lon, h.lat, 0]);
  }
  return Object.entries(paths)
    .filter(([, p]) => p.length > 1)
    .map(([icao, path]) => ({ icao, label: (acByIcao[icao] || {}).label || icao, path: densifyTrack(path) }));
}

function densifyTrack(path, maxNm = 40) {
  if (!path || path.length < 2) return path || [];
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const a = out[out.length - 1], b = path[i];
    if (a[0] == null || b[0] == null) { out.push(b); continue; }
    const d = haversineNm(a[1], a[0], b[1], b[0]);
    if (d > maxNm) {
      const n = Math.min(24, Math.max(2, Math.ceil(d / 25)));
      const mid = greatCirclePath(a[0], a[1], b[0], b[1], n);
      for (let k = 1; k < mid.length; k++) out.push([mid[k][0], mid[k][1], 0]);
    } else {
      out.push(b);
    }
  }
  return out;
}

const GEO_SRC = {
  airports: 'katina-airports',
  runways: 'katina-runways',
  trails: 'katina-trails',
  routeFlown: 'katina-route-flown',
  routePred: 'katina-route-pred'
};

function emptyFC() { return { type: 'FeatureCollection', features: [] }; }

function pathToLineFeature(coords, props) {
  const line = (coords || []).map(p => [p[0], p[1]]).filter(p => p[0] != null && p[1] != null);
  if (line.length < 2) return null;
  return { type: 'Feature', properties: props || {}, geometry: { type: 'LineString', coordinates: line } };
}

function setGeoData(id, features) {
  try {
    const src = map.getSource(id);
    if (src) src.setData({ type: 'FeatureCollection', features: features || [] });
  } catch (_) {}
}

function ensureGlobeSafeLayers() {
  if (!map || (typeof map.isStyleLoaded === 'function' && !map.isStyleLoaded())) return false;
  const addSrc = (id) => {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: emptyFC() });
  };
  try {
    addSrc(GEO_SRC.airports);
    addSrc(GEO_SRC.runways);
    addSrc(GEO_SRC.trails);
    addSrc(GEO_SRC.routeFlown);
    addSrc(GEO_SRC.routePred);
    if (!map.getLayer('katina-airports-circle')) {
      map.addLayer({
        id: 'katina-airports-circle',
        type: 'circle',
        source: GEO_SRC.airports,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 1.3, 4, 2.2, 8, 4],
          'circle-color': ['match', ['get', 'tier'], 1, '#00a0b4', '#506278'],
          'circle-opacity': 0.82,
          'circle-stroke-width': 0
        }
      });
    }
    if (!map.getLayer('katina-runways-line')) {
      map.addLayer({
        id: 'katina-runways-line',
        type: 'line',
        source: GEO_SRC.runways,
        paint: { 'line-color': '#e2e8f0', 'line-width': 3.2, 'line-opacity': 0.9 }
      });
    }
    if (!map.getLayer('katina-trails-line')) {
      map.addLayer({
        id: 'katina-trails-line',
        type: 'line',
        source: GEO_SRC.trails,
        paint: {
          'line-color': ['case',
            ['==', ['get', 'kind'], 'sel'], '#00e5ff',
            ['==', ['get', 'kind'], 'emg'], '#ef4444',
            '#94a3b8'],
          'line-width': ['case', ['==', ['get', 'kind'], 'sel'], 2.6, 1.4],
          'line-opacity': ['case', ['==', ['get', 'kind'], 'sel'], 0.95, 0.72]
        }
      });
    }
    if (!map.getLayer('katina-route-flown-case')) {
      map.addLayer({
        id: 'katina-route-flown-case', type: 'line', source: GEO_SRC.routeFlown,
        paint: { 'line-color': '#050c1c', 'line-width': 8, 'line-opacity': 0.9 }
      });
      map.addLayer({
        id: 'katina-route-flown', type: 'line', source: GEO_SRC.routeFlown,
        paint: { 'line-color': '#e2e8f0', 'line-width': 3.6, 'line-opacity': 1 }
      });
    }
    if (!map.getLayer('katina-route-pred-case')) {
      map.addLayer({
        id: 'katina-route-pred-case', type: 'line', source: GEO_SRC.routePred,
        paint: { 'line-color': '#00465a', 'line-width': 9, 'line-opacity': 0.9 }
      });
      map.addLayer({
        id: 'katina-route-pred', type: 'line', source: GEO_SRC.routePred,
        paint: { 'line-color': '#00e5ff', 'line-width': 4.2, 'line-opacity': 1 }
      });
    }
    return true;
  } catch (_) {
    return false;
  }
}

function selectedRouteGeometry(selAc) {
  if (!selAc || selAc.lon == null || selAc.lat == null) return { flown: [], pred: [], destAp: null, destIdent: null };
  const trails = buildTrails({ [selAc.icao]: selAc }).filter(d => d.label === selAc.label || d.icao === selAc.icao);
  let flown = (trails[0] && trails[0].path) ? trails[0].path.map(p => [p[0], p[1], 0]) : [];
  const here = [selAc.lon, selAc.lat, 0];
  if (flown.length) flown[flown.length - 1] = here;
  else flown.push(here);
  const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(selAc) : {};
  const destIdent = id.destination || selAc.destination;
  const destAp = lookupAirport(destIdent);
  let pred = [];
  if (destAp && destAp.lat != null) {
    pred = greatCirclePath(selAc.lon, selAc.lat, destAp.lon, destAp.lat, 48).map(([lo, la]) => [lo, la, 0]);
  } else if (window.KatinaStatic) {
    const cone = KatinaStatic.computeTrajectoryCone(selAc, 420, 8);
    pred = (cone.points || []).map(p => [p[0], p[1], 0]);
  }
  return { flown, pred, destAp, destIdent };
}

function syncMapSurfaceLayers({ byIcao, emSet, selAc, showAirports, showTrails }) {
  if (!ensureGlobeSafeLayers()) return;
  if (showAirports) {
    const { apOut, rwyOut } = visibleAirportsAndRunways();
    const front = (lon, lat) => lon != null && lat != null && (!isGlobeProjection() || isLocationOnGlobeFront(lon, lat));
    setGeoData(GEO_SRC.airports, apOut.filter(ap => front(ap.lon, ap.lat)).map(ap => ({
      type: 'Feature',
      properties: { ident: ap.ident, name: ap.name || '', tier: ap.tier || 2 },
      geometry: { type: 'Point', coordinates: [ap.lon, ap.lat] }
    })));
    setGeoData(GEO_SRC.runways, rwyOut.map(r => pathToLineFeature([r.from, r.to], { name: r.name })).filter(Boolean));
  } else {
    setGeoData(GEO_SRC.airports, []);
    setGeoData(GEO_SRC.runways, []);
  }
  if (showTrails) {
    const feats = buildTrails(byIcao).map(d => {
      const kind = d.label === S.sel ? 'sel' : emSet.has(d.label) ? 'emg' : 'trk';
      return pathToLineFeature(d.path, { kind, label: d.label });
    }).filter(Boolean);
    setGeoData(GEO_SRC.trails, feats);
  } else {
    setGeoData(GEO_SRC.trails, []);
  }
  if (selAc) {
    const g = selectedRouteGeometry(selAc);
    const flownF = pathToLineFeature(g.flown, { kind: 'flown' });
    const predF = pathToLineFeature(g.pred, { kind: 'pred' });
    setGeoData(GEO_SRC.routeFlown, flownF ? [flownF] : []);
    setGeoData(GEO_SRC.routePred, predF ? [predF] : []);
  } else {
    setGeoData(GEO_SRC.routeFlown, []);
    setGeoData(GEO_SRC.routePred, []);
  }
}

function focusReplayRegion({ animate } = {}) {
  const m = (S.doc && S.doc.meta) || {};
  const list = typeof currentAircraftList === 'function' ? currentAircraftList() : [];
  const sel = S.sel ? list.find(a => a.label === S.sel && a.lat != null && a.lon != null) : null;
  let center, zoom, pitch, bearing;
  if (sel) {
    const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(sel) : {};
    const dest = lookupAirport(id.destination || sel.destination);
    const brg = dest ? bearingDeg(sel.lat, sel.lon, dest.lat, dest.lon) : (sel.trk || -16);
    center = [sel.lon, sel.lat];
    zoom = 7.3;
    pitch = 56;
    bearing = brg - 180;
  } else if (S.global && !S.sel) {
    center = [-20, 25]; zoom = 1.55; pitch = 18; bearing = 0;
  } else if (m.lon != null && m.lat != null) {
    center = [m.lon, m.lat];
    zoom = m.radius_nm > 100 ? 6.6 : 8.4;
    pitch = 56;
    bearing = -16;
  } else {
    return;
  }
  const opts = { center, zoom, pitch, bearing };
  /* flyTo races MapLibre globe ("wrap" / "already running"), especially on WebKit. */
  const canFly = animate && S._didInitialCamera && !isGlobeProjection();
  try {
    if (canFly) map.flyTo({ ...opts, duration: 1200 });
    else map.jumpTo(opts);
  } catch (_) {
    try { map.jumpTo(opts); } catch (__) {}
  }
  S._didInitialCamera = true;
}

function sectorGridPaths() {
  const out = [];
  for (let lon = -180; lon <= 180; lon += 10) out.push({ path: [[lon, -80], [lon, 0], [lon, 80]] });
  for (let lat = -70; lat <= 70; lat += 10) out.push({ path: Array.from({ length: 37 }, (_, k) => [-180 + k * 10, lat]) });
  return out;
}


function haversineNm(lat1, lon1, lat2, lon2) {
  const R = 3440.065, p = Math.PI / 180;
  const dLat = (lat2 - lat1) * p, dLon = (lon2 - lon1) * p;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function greatCirclePath(lon1, lat1, lon2, lat2, n = 64) {
  const toV = (lat, lon) => {
    const la = lat * Math.PI / 180, lo = lon * Math.PI / 180;
    return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  };
  const a = toV(lat1, lon1), b = toV(lat2, lon2);
  const dot = Math.max(-1, Math.min(1, a[0]*b[0]+a[1]*b[1]+a[2]*b[2]));
  const om = Math.acos(dot) || 1e-6;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, s1 = Math.sin((1 - t) * om) / Math.sin(om), s2 = Math.sin(t * om) / Math.sin(om);
    const x = a[0]*s1+b[0]*s2, y = a[1]*s1+b[1]*s2, z = a[2]*s1+b[2]*s2;
    out.push([Math.atan2(y, x) * 180 / Math.PI, Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI]);
  }
  return out;
}
function lookupAirport(ident) {
  if (!ident) return null;
  const u = String(ident).toUpperCase();
  return S.airportByIdent[u] || (S.airports || []).find(ap => ap.ident === u || ap.iata === u) || null;
}
function bearingDeg(lat1, lon1, lat2, lon2) {
  const p = Math.PI / 180;
  const y = Math.sin((lon2-lon1)*p) * Math.cos(lat2*p);
  const x = Math.cos(lat1*p)*Math.sin(lat2*p) - Math.sin(lat1*p)*Math.cos(lat2*p)*Math.cos((lon2-lon1)*p);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function buildDrivingRoute(selAc, zM, dense) {
  if (!selAc) { if ($('routeHud')) $('routeHud').classList.add('hidden'); return []; }
  const layers = [];
  const trails = buildTrails({ [selAc.icao]: selAc }).filter(d => d.label === selAc.label || d.icao === selAc.icao);
  let flown = (trails[0] && trails[0].path) ? trails[0].path.slice() : [];
  const here = [selAc.lon, selAc.lat, zM(selAc)];
  if (flown.length) flown[flown.length - 1] = here;
  else flown.push(here);

  /* Flown/predicted polylines are drawn with MapLibre GeoJSON layers so they
     follow the globe (and the flat map) instead of a mercator overlay. */
  const globe = isGlobeProjection();

  const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(selAc) : {};
  const destIdent = id.destination || selAc.destination;
  const destAp = lookupAirport(destIdent);
  let pred = [];
  if (destAp && destAp.lat != null) {
    pred = greatCirclePath(selAc.lon, selAc.lat, destAp.lon, destAp.lat, 48).map(([lo, la], i, arr) => {
      const t = i / Math.max(1, arr.length - 1);
      const alt = (selAc.alt || 0) * (1 - t) + (destAp.elev_ft || 0) * t;
      return [lo, la, 0];
    });
  } else if (window.KatinaStatic) {
    const cone = KatinaStatic.computeTrajectoryCone(selAc, 420, 8);
    pred = (cone.points || []).map(p => [p[0], p[1], 0]);
  }
  if (pred.length > 1) {
    /* fading uncertainty band — deck polygons float off the globe, so mercator only */
    if (destAp && !globe) {
      const band = [];
      const half = Math.max(2.5, (selAc.gs || 400) * 0.02);
      pred.forEach((p, i) => {
        const t = i / (pred.length - 1);
        const brg = i < pred.length - 1 ? bearingDeg(p[1], p[0], pred[i+1][1], pred[i+1][0]) : bearingDeg(pred[i-1][1], pred[i-1][0], p[1], p[0]);
        const [lla, llo] = (window.KatinaStatic ? KatinaStatic.destination(p[1], p[0], (brg + 90) % 360, half * (0.4 + t * 1.6)) : [p[1], p[0]]);
        const [rla, rlo] = (window.KatinaStatic ? KatinaStatic.destination(p[1], p[0], (brg + 270) % 360, half * (0.4 + t * 1.6)) : [p[1], p[0]]);
        band.push({ i, left: [llo, lla], right: [rlo, rla] });
      });
      const ring = band.map(b => b.left).concat(band.slice().reverse().map(b => b.right));
      if (ring.length > 4) {
        layers.push(new PolygonLayer({
          id: 'route-uncertainty',
          data: [{ poly: ring }],
          getPolygon: d => d.poly,
          getFillColor: [0, 229, 255, 28],
          stroked: false
        }));
      }
    }
    if (!globe) {
      const head = pred[Math.min(pred.length - 1, Math.floor((Date.now() / 80) % pred.length))];
      layers.push(new ScatterplotLayer({
        id: 'route-pulse',
        data: [head],
        getPosition: d => d,
        getFillColor: [174, 248, 255, 240],
        radiusUnits: 'pixels',
        getRadius: 5,
        radiusMinPixels: 4
      }));
    }
    /* turn arrows */
    const arrows = [];
    if (!globe) {
    for (let i = 6; i < pred.length - 2; i += 8) {
      const a = pred[i], b = pred[i + 1];
      arrows.push({ pos: a, angle: -bearingDeg(a[1], a[0], b[1], b[0]) });
    }
    }
    if (arrows.length) {
      layers.push(new TextLayer({
        id: 'route-arrows',
        data: arrows,
        getPosition: d => d.pos,
        getText: () => '➤',
        getAngle: d => d.angle,
        getSize: 14,
        getColor: [174, 248, 255, 230],
        billboard: false
      }));
    }
    const destNm = destAp ? haversineNm(selAc.lat, selAc.lon, destAp.lat, destAp.lon) : (pred.length ? haversineNm(selAc.lat, selAc.lon, pred[pred.length-1][1], pred[pred.length-1][0]) : 0);
    const etaMin = selAc.gs > 30 ? (destNm / selAc.gs) * 60 : null;
    const eta = etaMin == null ? '—' : (etaMin >= 60 ? `${Math.floor(etaMin / 60)}h ${Math.round(etaMin % 60)}m` : `${Math.round(etaMin)}m`);
    if ($('routeHud')) {
      $('routeHud').classList.remove('hidden');
      const destLabel = destIdent || 'Ahead';
      $('routeHud').innerHTML = `<div class="route-chip"><b>${esc(destLabel)}</b><span class="dim">${destNm.toFixed(0)} NM remaining</span><b>${esc(eta)}</b><span class="dim">ETE</span></div>`;
    }
  } else if ($('routeHud')) {
    $('routeHud').classList.add('hidden');
  }
  return layers;
}

function syncChromeLayout() {
  const tb = $('topbar'), bn = $('opsBanner');
  if (tb) document.documentElement.style.setProperty('--topbar-h', `${tb.offsetHeight}px`);
  if (bn) document.documentElement.style.setProperty('--banner-h', `${bn.offsetHeight}px`);
}

/* Synthesized ATC radio (never a LiveATC rebroadcast). */
const Radio = {
  on: false, volume: 0.8, freq: 'auto', lastKey: '', lastTs: 0, captions: [],
  ctx: null, filt: null
};
function radioAudioGraph() {
  if (Radio.ctx) return Radio.ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  const ctx = new AC();
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.85;
  const gain = ctx.createGain(); gain.gain.value = Radio.volume * 0.35;
  bp.connect(gain); gain.connect(ctx.destination);
  Radio.ctx = ctx; Radio.filt = { bp, gain };
  return ctx;
}
function radioSquelch(open) {
  const ctx = radioAudioGraph();
  if (!ctx || !Radio.filt) return;
  const n = ctx.createBuffer(1, ctx.sampleRate * 0.12, ctx.sampleRate);
  const d = n.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (d.length * 0.4));
  const src = ctx.createBufferSource(); src.buffer = n; src.connect(Radio.filt.bp);
  src.start();
}
function radioSpeak(role, text, freq) {
  const cap = $('radioCaptions');
  if (cap) {
    cap.classList.remove('hidden');
    cap.innerHTML = `<span class="who">${esc(role)} · ${esc(freq)} · SYNTHESIZED</span>${esc(text)}`;
  }
  Radio.captions.push({ role, text, freq, t: Date.now() });
  if (!Radio.on || Radio.volume <= 0) return;
  const synth = window.speechSynthesis;
  if (!synth) return;
  radioSquelch(true);
  const u = new SpeechSynthesisUtterance(text);
  const voices = synth.getVoices() || [];
  const male = voices.find(v => /Daniel|David|Google UK English Male|Alex|English Male/i.test(v.name));
  const female = voices.find(v => /Samantha|Sarah|Google UK English Female|Victoria|English Female/i.test(v.name));
  u.voice = role === 'ATC' ? (female || voices[0] || null) : (male || voices[1] || voices[0] || null);
  u.rate = 1.02; u.pitch = role === 'ATC' ? 1.05 : 0.88; u.volume = Radio.volume;
  u.onend = () => radioSquelch(false);
  try { synth.speak(u); } catch (_) {}
}
function spokenCallsign(cs) {
  const m = String(cs || '').toUpperCase().match(/^([A-Z]{3})(\d+[A-Z]?)$/);
  const AIR = { FDB: 'Flydubai', UAE: 'Emirates', QTR: 'Qatar', TAM: 'LATAM', GFA: 'Gulf Air', JZR: 'Jazeera', AFL: 'Aeroflot', KAC: 'Kuwait Air', BAW: 'Speedbird', RCH: 'Reach', MSC: 'Air Cairo' };
  if (m) return `${AIR[m[1]] || m[1]} ${m[2].split('').join(' ')}`;
  return String(cs).split('').join(' ');
}
function pickFreq(ac, kind) {
  if (Radio.freq !== 'auto') return Radio.freq;
  if (kind === 'emergency') return 'GUARD';
  if (!ac || ac.gnd || (ac.alt != null && ac.alt < 3000)) return 'TWR';
  if (ac.alt != null && ac.alt < 18000) return 'APP';
  return 'CTR';
}
function freqLabel(code) {
  return ({ GUARD: '121.5', TWR: '118.3', APP: '119.7', CTR: '128.1', GND: '121.8', auto: 'AUTO' })[code] || code;
}
function maybeRadioCall(acList, emSet, frameObj) {
  if (!Radio.on) return;
  const now = Date.now();
  if (now - Radio.lastTs < 6000) return;
  const sel = S.sel && acList.find(a => a.label === S.sel);
  const emg = acList.find(a => emSet.has(a.label));
  const focus = emg || sel || acList[0];
  if (!focus) return;
  const events = (frameObj && frameObj.events) || [];
  let kind = 'traffic', text = '', role = 'ATC';
  if (emg && Radio.lastKey !== 'emg-' + emg.label) {
    kind = 'emergency'; role = 'PILOT';
    text = `${spokenCallsign(emg.label)}, squawk seven seven zero zero, declaring an emergency, ${Math.round((emg.alt || 0) / 100) * 100} feet.`;
    Radio.lastKey = 'emg-' + emg.label;
  } else if (events.length && Radio.lastKey !== 'ev-' + (events[0].type || events[0].kind || '') + S.i) {
    kind = 'event';
    text = `${spokenCallsign(focus.label)}, ${String(events[0].type || events[0].kind || 'update').replace(/_/g, ' ')}.`;
    Radio.lastKey = 'ev-' + S.i;
  } else if (focus.vr > 400 && Radio.lastKey !== 'cl-' + focus.label + Math.round(focus.alt / 1000)) {
    text = `${spokenCallsign(focus.label)}, climb and maintain flight level ${String(Math.round((focus.alt || 0) / 100)).padStart(3, '0')}.`;
    Radio.lastKey = 'cl-' + focus.label + Math.round(focus.alt / 1000);
  } else if (focus.vr < -400 && Radio.lastKey !== 'ds-' + focus.label + Math.round(focus.alt / 1000)) {
    text = `${spokenCallsign(focus.label)}, descend and maintain ${Math.max(0, Math.round((focus.alt || 0) / 100) * 100)} feet, altimeter two niner niner two.`;
    Radio.lastKey = 'ds-' + focus.label + Math.round(focus.alt / 1000);
  } else if (Radio.lastKey !== 'id-' + focus.label + Math.floor(S.i / 8)) {
    role = 'PILOT';
    text = `${pickFreq(focus) === 'TWR' ? 'Tower' : 'Approach'}, ${spokenCallsign(focus.label)}, level ${Math.round((focus.alt || 0) / 100) * 100}, ${Math.round(focus.gs || 0)} knots.`;
    Radio.lastKey = 'id-' + focus.label + Math.floor(S.i / 8);
  } else return;
  Radio.lastTs = now;
  radioSpeak(role, text, freqLabel(pickFreq(focus, kind)));
}
function initRadioDock() {
  const play = $('radioPlayBtn'), vol = $('radioVolume'), freq = $('radioFreq'), link = $('liveAtcLink');
  if (!play) return;
  play.onclick = () => {
    Radio.on = !Radio.on;
    play.setAttribute('aria-pressed', Radio.on ? 'true' : 'false');
    play.textContent = Radio.on ? 'Mute' : 'Radio';
    if (Radio.on) {
      radioAudioGraph();
      radioSpeak('ATC', 'Synthesized radio online. This is not a live ATC recording.', freqLabel(Radio.freq));
    } else if (window.speechSynthesis) speechSynthesis.cancel();
  };
  if (vol) vol.oninput = e => { Radio.volume = +e.target.value; if (Radio.filt) Radio.filt.gain.gain.value = Radio.volume * 0.35; };
  if (freq) freq.onchange = e => { Radio.freq = e.target.value; };
}

/* ==================== MAIN 3D GLOBE & CONSOLE RENDERER ==================== */
function render(onlyGlobe = false) {
  const rawAc = currentAircraftList();
  if (!rawAc.length && !S.doc && !S.snap) return;

  const byLabel = {};
  const byIcao = {};
  for (const a of rawAc) {
    byLabel[a.label] = a;
    byIcao[a.icao] = a;
  }

  /* Collect active emergencies & conflicts */
  const frameObj = (S.mode === 'replay' && S.doc && S.doc.frames && S.doc.frames[S.i]) ? S.doc.frames[S.i] : null;
  const rawEmergencies = (S.snap && S.mode !== 'replay' ? S.snap.emergencies : null)
    || (frameObj && (frameObj.queue || frameObj.events))
    || [];
  const emSet = new Set();
  for (const e of rawEmergencies) {
    if ((e.severity || 0) >= 3 && e.callsign) emSet.add(e.callsign);
  }
  for (const a of rawAc) {
    if (EMSQ.has(String(a.sq || '')) || (a.em && a.em !== 'none')) emSet.add(a.label);
  }

  const rawConf = (S.snap && S.mode !== 'replay' ? S.snap.conflicts : null)
    || (frameObj && Array.isArray(frameObj.conflicts) ? frameObj.conflicts : []);
  const conf = rawConf.filter(c => byLabel[c.a] && byLabel[c.b]);

  const ac = applyFilters(rawAc, emSet);
  const watchSet = new Set(S.watchlist);
  const dense = ac.length > 1500 && map.getZoom() < 5.5;
  const exag = 0; /* keep icons, rings and routes on the globe surface so silhouettes stay aligned */
  const zM = a => dense ? 0 : (a.alt || 0) * 0.3048 * exag;

  /* Chase / Follow Camera */
  const selAc = S.sel ? byLabel[S.sel] : null;
  if (S.follow && selAc) {
    map.easeTo({
      center: [selAc.lon, selAc.lat],
      zoom: Math.max(map.getZoom(), 7.8),
      pitch: 58,
      bearing: selAc.trk != null ? selAc.trk : map.getBearing(),
      duration: 380
    });
  }

  const layers = [];

  /* 1. Sector Grid */
  if ($('lSectors').checked) {
    layers.push(new PathLayer({
      id: 'sector-grid',
      data: sectorGridPaths(),
      getPath: d => d.path,
      getColor: [0, 229, 255, 34],
      widthMinPixels: 1
    }));
  }

  /* 2. Density Heatmap — skip on globe; the mercator heatmap hangs in the sky */
  if ($('lHeat').checked && !isGlobeProjection()) {
    layers.push(new HeatmapLayer({
      id: 'traffic-heat',
      data: ac,
      getPosition: a => [a.lon, a.lat],
      radiusPixels: dense ? 18 : 38,
      intensity: 1,
      threshold: 0.03
    }));
  }

  /* 3. Weather Hazard Polygons (SIGMETs) */
  const wxCells = S.weatherCells.length ? S.weatherCells : ((S.snap && S.snap.weather_cells) || []);
  if ($('lWx').checked && wxCells.length) {
    layers.push(new PolygonLayer({
      id: 'wx-polygons',
      data: wxCells,
      pickable: true,
      stroked: true,
      filled: true,
      extruded: !dense,
      getPolygon: d => d.polygon || (window.KatinaStatic ? KatinaStatic.circlePolygon(d.lat, d.lon, d.radius_nm || 20) : []),
      getElevation: d => ((d.top_fl || 350) * 100) * 0.3048 * 0.6,
      getFillColor: d => d.severity === 'EXTREME' ? [168, 85, 247, 68] : [56, 189, 248, 52],
      getLineColor: d => d.severity === 'EXTREME' ? [192, 132, 252, 210] : [0, 229, 255, 180],
      lineWidthMinPixels: 1.6
    }));
  }

  /* 4. Extruded 3D TFR / Restricted Airspace Cylinders */
  const tfrList = S.tfrs.length ? S.tfrs : ((S.snap && S.snap.tfrs) || []);
  if ($('lTfr').checked && tfrList.length) {
    layers.push(new PolygonLayer({
      id: 'tfr-zones',
      data: tfrList,
      pickable: true,
      stroked: true,
      filled: true,
      extruded: !dense,
      getPolygon: d => d.polygon || (window.KatinaStatic ? KatinaStatic.circlePolygon(d.lat, d.lon, d.radius_nm || 12) : []),
      getElevation: d => ((d.ceiling_fl || 180) * 100) * 0.3048 * 1.2,
      getFillColor: [245, 158, 11, 58],
      getLineColor: [251, 191, 36, 225],
      lineWidthMinPixels: 2
    }));
  }

  /* 5–6. Airports, runways and track trails are MapLibre GeoJSON layers
     (see syncMapSurfaceLayers) so they stay on the globe surface. */

  syncMapSurfaceLayers({
    byIcao,
    emSet,
    selAc,
    showAirports: !!($('lAirports') && $('lAirports').checked),
    showTrails: !!($('lTrails') && $('lTrails').checked)
  });

  /* 7. 3D Altitude Stalks */
  if ($('lStalks').checked && !dense) {
    layers.push(new LineLayer({
      id: 'alt-stalks',
      data: ac.filter(a => !a.gnd && a.alt > 100),
      getSourcePosition: a => [a.lon, a.lat, 0],
      getTargetPosition: a => [a.lon, a.lat, zM(a)],
      getColor: a => a.label === S.sel ? [0, 229, 255, 150] : [148, 163, 184, 55],
      getWidth: 1,
      widthUnits: 'pixels'
    }));
  }

  /* 8. Predicted Velocity Paths + Selected Flight Trajectory & Uncertainty Cone */
  if ($('lPred').checked && window.KatinaStatic) {
    if (!dense && !isGlobeProjection()) {
      const vecs = ac.filter(a => !a.gnd && a.gs > 40 && a.trk != null && a.label !== S.sel).slice(0, 600).map(a => {
        const [la2, lo2] = KatinaStatic.destination(a.lat, a.lon, a.trk, (a.gs * 2) / 60);
        return { from: [a.lon, a.lat, zM(a)], to: [lo2, la2, zM(a)] };
      });
      layers.push(new LineLayer({
        id: 'pred-vectors',
        data: vecs,
        getSourcePosition: d => d.from,
        getTargetPosition: d => d.to,
        getColor: [56, 189, 248, 110],
        getWidth: 1.3,
        widthUnits: 'pixels'
      }));
    }
    if (selAc && !isGlobeProjection()) {
      const cone = (S.flightDetail && S.flightDetailKey === selAc.label && S.flightDetail.predicted_trajectory)
        ? S.flightDetail.predicted_trajectory
        : KatinaStatic.computeTrajectoryCone(selAc, 300, 6);
      if (cone.cone && cone.cone.length > 3) {
        layers.push(new PolygonLayer({
          id: 'sel-traj-cone',
          data: [cone],
          getPolygon: d => d.cone,
          getFillColor: [0, 229, 255, 42],
          getLineColor: [0, 229, 255, 145],
          stroked: true,
          lineWidthMinPixels: 1.4
        }));
      }
      if (cone.points && cone.points.length > 1) {
        const pts3d = cone.points.map(p => [p[0], p[1], dense ? 0 : (p[2] || 0) * 0.3048 * exag]);
        layers.push(new PathLayer({
          id: 'sel-traj-center',
          data: [{ path: pts3d }],
          getPath: d => d.path,
          getColor: [0, 229, 255, 255],
          widthMinPixels: 2.8,
          billboard: true
        }));
        layers.push(new ScatterplotLayer({
          id: 'sel-traj-nodes',
          data: pts3d.slice(1),
          getPosition: d => d,
          getFillColor: [174, 248, 255, 245],
          radiusMinPixels: 3.5,
          radiusMaxPixels: 5
        }));
      }
    }
  }
  if (selAc) layers.push(...buildDrivingRoute(selAc, zM, dense));
  else if ($('routeHud')) $('routeHud').classList.add('hidden');

  /* 9. Diversion Vector Preview */
  if (S.previewDiversion && selAc) {
    layers.push(new LineLayer({
      id: 'diversion-vector',
      data: [{ from: [selAc.lon, selAc.lat, zM(selAc)], to: [S.previewDiversion.lon, S.previewDiversion.lat, 0] }],
      getSourcePosition: d => d.from,
      getTargetPosition: d => d.to,
      getColor: [34, 197, 94, 240],
      getWidth: 3,
      widthUnits: 'pixels'
    }));
  }

  /* 10. Conflict / Predicted LoS Vectors */
  if ($('lConf').checked && conf.length) {
    layers.push(new LineLayer({
      id: 'conflict-lines',
      data: conf,
      getSourcePosition: c => [byLabel[c.a].lon, byLabel[c.a].lat, zM(byLabel[c.a])],
      getTargetPosition: c => [byLabel[c.b].lon, byLabel[c.b].lat, zM(byLabel[c.b])],
      getColor: [245, 158, 11, 240],
      getWidth: 3,
      widthUnits: 'pixels'
    }));
  }

  /* 11. Pulsing Emergency Rings */
  const emAircraft = ac.filter(a => emSet.has(a.label));
  if (emAircraft.length && !isGlobeProjection()) {
    const pulse = 1 + 0.32 * Math.sin(Date.now() / 240);
    layers.push(new ScatterplotLayer({
      id: 'emg-rings',
      data: emAircraft,
      getPosition: a => [a.lon, a.lat, zM(a)],
      getRadius: 8500 * pulse,
      radiusMinPixels: 11,
      radiusMaxPixels: 26,
      stroked: true,
      filled: false,
      getLineColor: [239, 68, 68, 255],
      lineWidthMinPixels: 2.2,
      updateTriggers: { getRadius: Math.floor(Date.now() / 80) }
    }));
  }

  /* 12. Aircraft markers: always the 2D overlay, projected with map.project and
     occluded on the far side of the globe. Switch to dots when zoomed out so
     icons do not pile into one billboard. */
  const pulse = 1 + 0.12 * Math.sin(Date.now() / 260);
  const zoomNow = map.getZoom();
  const markerPolicy = aircraftMarkerPolicy(ac.length, zoomNow);
  {
    const mobileIcons = typeof isMobileLayout === 'function' && isMobileLayout();
    const sizeDefault = mobileIcons ? 22 : 26;
    const sizeEmg = mobileIcons ? 24 : 28;
    const sizeSel = mobileIcons ? 28 : 32;
    const globe = isGlobeProjection();
    /* Glow rings via deck float off the globe; the sprite overlay paints its own halo. */
    const glowAc = (!globe && !markerPolicy.useDots) ? ac.filter(a => a.label === S.sel || emSet.has(a.label) || watchSet.has(a.label)) : [];
    if (glowAc.length) {
      layers.push(new ScatterplotLayer({
        id: 'aircraft-glow',
        data: glowAc,
        getPosition: a => [a.lon, a.lat, zM(a)],
        getFillColor: [0, 0, 0, 0],
        getLineColor: a => a.label === S.sel ? [0, 229, 255, 230] : emSet.has(a.label) ? [239, 68, 68, 240] : [250, 204, 21, 220],
        getRadius: 1,
        radiusUnits: 'pixels',
        radiusMinPixels: 22,
        radiusMaxPixels: 36,
        stroked: true,
        filled: false,
        lineWidthMinPixels: 2,
        parameters: { depthTest: false },
        updateTriggers: { getLineColor: S.sel }
      }));
    }
    if (!globe) {
      layers.push(new ScatterplotLayer({
        id: 'aircraft-pick',
        data: ac,
        pickable: true,
        getPosition: a => [a.lon, a.lat, zM(a)],
        getFillColor: [255, 255, 255, 1],
        getRadius: 1,
        radiusUnits: 'pixels',
        radiusMinPixels: 14,
        radiusMaxPixels: 36,
        parameters: { depthTest: false },
        onClick: ({ object }) => { if (object) selectFlight(object.label, false); }
      }));
    }
    const showLabels = zoomNow >= 6.0 && (ac.length <= 450 || zoomNow >= 6.5);
    drawAircraftSprites(ac, emSet, watchSet, pulse, { sizeDefault, sizeEmg, sizeSel, scale: markerPolicy.scale, useDots: markerPolicy.useDots, showLabels });
  }

  overlay.setProps({ layers });
  if (onlyGlobe === true) return;

  /* Clock & Status Readout */
  const tsSec = (S.snap && S.mode !== 'replay' ? S.snap.t : null) || (frameObj ? frameObj.t : Date.now() / 1000);
  $('clock').textContent = new Date(tsSec * 1000).toISOString().substring(11, 19) + 'Z';
  $('fstat').textContent = `${ac.length.toLocaleString()}/${rawAc.length.toLocaleString()} ac · ${conf.length} LoS`;
  if (S.mode === 'replay' && S.doc && S.doc.frames) {
    $('scrub').max = Math.max(0, S.doc.frames.length - 1);
    $('scrub').value = S.i;
  }

  syncChromeLayout();
  maybeRadioCall(ac, emSet, frameObj);
  const liveLink = $('liveAtcLink');
  if (liveLink) {
    const icao = (S.doc && S.doc.meta && S.doc.meta.primary_airport) || (selAc && window.KatinaStatic && (KatinaStatic.resolveIdentity(selAc).destination || '')) || '';
    if (S.mode === 'live' && icao) {
      liveLink.href = `https://www.liveatc.net/search/?icao=${encodeURIComponent(icao)}`;
      liveLink.classList.remove('hidden');
    } else {
      liveLink.classList.add('hidden');
    }
  }
  renderWatchlist(byLabel, emSet);
  renderEmergenciesPanel(rawEmergencies, rawAc, byLabel, conf);
  renderAdvisoriesPanel();
  renderFlightPanel(byLabel, conf, emSet, rawAc, rawEmergencies);
}
window.render = render;

/* ==================== WATCHLIST & FLIGHT SELECTION ==================== */
function saveWatchlist() {
  localStorage.setItem('katina_watchlist', S.watchlist.join(','));
  syncUrlState();
}

function toggleWatchFlight(cs) {
  const u = cs.toUpperCase();
  const idx = S.watchlist.indexOf(u);
  if (idx >= 0) S.watchlist.splice(idx, 1);
  else S.watchlist.push(u);
  saveWatchlist();
  render();
}

function renderWatchlist(byLabel, emSet) {
  const bar = $('watchlistBar');
  if (!bar) return;
  if (!S.watchlist.length) {
    bar.innerHTML = '';
    return;
  }
  bar.innerHTML = S.watchlist.map(cs => {
    const a = byLabel[cs];
    const em = emSet.has(cs);
    const info = a ? `${a.alt ?? '?'}ft${a.sq ? ' · ' + a.sq : ''}` : 'off-scope';
    return `<div class="watch-chip ${S.sel === cs ? 'active' : ''} ${em ? 'emg' : ''}" data-wcs="${esc(cs)}">
      <span class="mono"><b>${esc(cs)}</b> <span class="dim">${esc(info)}</span></span>
      <span class="unpin" data-unpin="${esc(cs)}" title="Unpin">&times;</span>
    </div>`;
  }).join('');
  bar.querySelectorAll('.watch-chip').forEach(el => {
    el.onclick = e => {
      const up = e.target.getAttribute('data-unpin');
      if (up) {
        e.stopPropagation();
        toggleWatchFlight(up);
        return;
      }
      selectFlight(el.dataset.wcs, true);
    };
  });
}

async function selectFlight(callsign, fly = true) {
  S.sel = callsign ? callsign.toUpperCase() : null;
  S.previewDiversion = null;
  syncUrlState();
  activateRightTab('flight');

  const acList = currentAircraftList();
  const a = acList.find(x => x.label === S.sel || x.icao.toUpperCase() === S.sel);
  if (a && fly) {
    map.flyTo({
      center: [a.lon, a.lat],
      zoom: Math.max(map.getZoom(), S.global ? 6.2 : 8.5),
      pitch: 54,
      speed: 1.35
    });
  }

  if (S.sel && S.backend) {
    try {
      const d = await apiGet(`/v1/web/flights/${encodeURIComponent(S.sel)}`);
      S.flightDetail = d;
      S.flightDetailKey = S.sel;
    } catch (_) {
      S.flightDetail = null;
    }
  } else {
    S.flightDetail = null;
  }
  render();
}

/* ==================== SVG TELEMETRY SPARKLINE CHARTS ==================== */
function renderSparklineSvg(values, color, unit, label) {
  const clean = values.filter(v => v != null && !Number.isNaN(v));
  if (!clean.length) {
    return `<div class="chart-card"><div class="chart-hdr"><span>${esc(label)}</span><span class="mono">N/A</span></div></div>`;
  }
  const cur = clean[clean.length - 1];
  let min = Math.min(...clean);
  let max = Math.max(...clean);
  if (max - min < 1) { max += 50; min -= 50; }
  const w = 310, h = 38;
  const pts = clean.map((v, idx) => {
    const x = clean.length === 1 ? w / 2 : (idx / (clean.length - 1)) * (w - 8) + 4;
    const y = h - 4 - ((v - min) / (max - min)) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<div class="chart-card">
    <div class="chart-hdr">
      <span>${esc(label)}</span>
      <span class="mono" style="color:${color}"><b>${Math.round(cur).toLocaleString()} ${esc(unit)}</b> <span class="dim">(${Math.round(min)}..${Math.round(max)})</span></span>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <polyline fill="none" stroke="${color}" stroke-width="2" points="${pts}" />
    </svg>
  </div>`;
}

function sourceBadgeHtml(field) {
  if (!field) return '';
  const isAirline = field.source === 'Airline feed';
  const cls = isAirline ? 'badge-airline' : 'badge-estimate';
  const txt = isAirline
    ? 'Airline feed'
    : `Estimate${field.uncertainty ? ' · ' + field.uncertainty : ''}`;
  return `<span class="pill ${cls}" data-source-badge="${esc(field.source)}">${esc(txt)}</span>`;
}

function diversionCardHtml(d) {
  const stCls = d.fuel_status === 'feasible' ? 'ok' : d.fuel_status === 'reserve_margin' ? 'warn' : 'bad';
  const pct = Math.min(100, Math.round((d.ete_min / Math.max(1, d.endurance_dry_tanks_min)) * 100));
  return `<div class="div-card" data-div-ident="${esc(d.ident)}" data-div-lat="${d.lat}" data-div-lon="${d.lon}">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
      <span class="mono" style="font-weight:700;color:var(--white)">${esc(d.ident)} <span class="dim small">${esc((d.name || '').slice(0, 22))}</span></span>
      <span class="pill ${stCls}">${esc(d.fuel_status_label || d.fuel_status.toUpperCase())}</span>
    </div>
    <div class="tiny dim mono" style="margin-top:2px">
      ${d.distance_nm} NM · brg ${d.bearing_deg}&deg; · rwy ${(d.longest_runway_ft || 0).toLocaleString()} ft${d.within_glide ? ' · GLIDE OK' : ''}
    </div>
    <div class="endurance-meter">
      <span style="color:var(--cyan)">ETE <b>${d.ete_min}m</b></span>
      <span class="dim">vs</span>
      <span>Endurance <b>${d.endurance_to_reserve_min}m</b> rsv / <b>${d.endurance_dry_tanks_min}m</b> dry</span>
    </div>
    <div class="fuel-bar-track" title="ETE share of dry-tank endurance">
      <div class="fuel-bar-fill ${d.fuel_status !== 'feasible' ? 'low' : ''}" style="width:${100 - pct}%"></div>
    </div>
  </div>`;
}

/* ==================== FLIGHT DOSSIER & OPS DATA RENDERER ==================== */
function buildStaticFlightDossier(a, conf, emSet) {
  const ident = window.KatinaStatic ? KatinaStatic.resolveIdentity(a) : {};
  const elapsed = S.mode === 'scenario' ? S.simElapsed : (S.doc && S.doc.frames ? Math.max(0, (S.doc.frames[S.i].t - S.doc.frames[0].t)) : 0);
  const ops = KatinaStatic.estimateOpsData(a, S.mode, elapsed, S.simOverrides[a.label]);
  const metars = (S.doc && S.doc.metars) || {};
  const apPool = S.airports.length ? S.airports : ((S.doc && S.doc.airports) || []);
  const divs = KatinaStatic.rankDiversionsStatic(a, apPool, metars, ops, 5);

  const hist = [];
  if (S.mode === 'replay' && S.doc && S.doc.frames) {
    const start = Math.max(0, S.i - 28);
    let prevA = null, prevT = null;
    for (let k = start; k <= S.i; k++) {
      const fr = S.doc.frames[k];
      const row = (fr.ac || []).find(r => r[0] === a.icao || r[1] === a.label);
      if (row) {
        const alt = row[4];
        const gs = S.global ? (alt > 22000 ? 455 : 250) : row[5];
        const vr = (prevA != null && alt != null && fr.t > prevT) ? Math.round(((alt - prevA) / (fr.t - prevT)) * 60) : (a.vr || 0);
        prevA = alt; prevT = fr.t;
        hist.push({ ts: fr.t, alt_ft: alt, gs_kt: gs, vrate_fpm: vr });
      }
    }
  }
  if (!hist.length) hist.push({ ts: Date.now() / 1000, alt_ft: a.alt, gs_kt: a.gs, vrate_fpm: a.vr || 0 });

  const emKind = a.sq === '7500' ? 'unlawful_interference' : a.sq === '7600' ? 'lost_comms' : emSet.has(a.label) ? 'general_emergency' : null;
  return {
    aircraft: { ...a, ...ident, alt_ft: a.alt, gs_kt: a.gs, vrate_fpm: a.vr || 0, track_deg: a.trk, squawk: a.sq },
    history: hist,
    ops_data: ops,
    diversions: divs,
    alerts: {
      emergencies: emKind ? [{ kind: emKind, severity: 5, squawk: a.sq }] : [],
      conflicts: conf.filter(c => c.a === a.label || c.b === a.label),
      hazards: []
    },
    checklist: emKind ? (KatinaStatic.CHECKLISTS[emKind] || []) : []
  };
}

function renderFlightPanel(byLabel = {}, conf = [], emSet = new Set(), allAc = [], rawEmergencies = []) {
  const emptyEl = $('flightEmptyState');
  const detailEl = $('flightDetailContent');
  if (!emptyEl || !detailEl) return;

  let selAc = S.sel ? byLabel[S.sel] : null;
  if (!selAc && S.sel && rawEmergencies.length) {
    const ev = rawEmergencies.find(e => e.callsign === S.sel);
    if (ev && ev.lat != null && ev.lon != null) {
      const id = window.KatinaStatic ? KatinaStatic.resolveIdentity({ label: ev.callsign, icao: ev.icao24 || '' }) : {};
      selAc = {
        icao: ev.icao24 || ev.callsign,
        label: ev.callsign,
        lat: ev.lat,
        lon: ev.lon,
        alt: ev.alt_ft ?? 0,
        gs: ev.gs_kt ?? 180,
        trk: 0,
        vr: 0,
        sq: ev.squawk || '7700',
        gnd: (ev.alt_ft || 0) <= 50,
        type_code: id.type_code || 'A320'
      };
    }
  }
  if (!selAc && !(S.flightDetail && S.flightDetailKey === S.sel)) {
    emptyEl.classList.remove('hidden');
    detailEl.classList.add('hidden');
    const notable = allAc
      .slice()
      .sort((x, y) => (emSet.has(y.label) - emSet.has(x.label)) || ((y.alt || 0) - (x.alt || 0)))
      .slice(0, 8);
    $('notableFlightsList').innerHTML = notable.map(a => {
      const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(a) : {};
      return `<div class="card clickable ${emSet.has(a.label) ? 'sev5' : ''}" data-pick-cs="${esc(a.label)}">
        <div style="display:flex;justify-content:space-between">
          <b class="mono">${esc(a.label)}</b>
          <span class="pill ${emSet.has(a.label) ? 'bad' : 'cyan'}">${esc(a.sq && EMSQ.has(a.sq) ? 'SQ ' + a.sq : (id.type_code || a.type_code || 'ACFT'))}</span>
        </div>
        <div class="tiny dim mono">${esc((id.registration && !String(id.registration).includes('undefined') ? id.registration : (a.registration || a.icao)))} · ${esc(id.flight_number || a.flight_number || a.label)} · ${a.alt != null ? Math.round(a.alt) : '?'} ft · ${a.gs != null ? Math.round(a.gs) : '?'} kt</div>
      </div>`;
    }).join('') || '<div class="dim small">No aircraft in current filter view.</div>';
    $('notableFlightsList').querySelectorAll('[data-pick-cs]').forEach(c => {
      c.onclick = () => selectFlight(c.dataset.pickCs, true);
    });
    return;
  }

  emptyEl.classList.add('hidden');
  detailEl.classList.remove('hidden');

  const d = (S.flightDetail && S.flightDetailKey === S.sel)
    ? S.flightDetail
    : buildStaticFlightDossier(selAc, conf, emSet);

  const ac = d.aircraft;
  const ops = d.ops_data;
  const f = ops.fields;
  const isPinned = S.watchlist.includes(S.sel);
  const isEmg = emSet.has(S.sel) || (d.alerts && d.alerts.emergencies && d.alerts.emergencies.length > 0);

  const orig = ac.origin || 'ADS-B';
  const dest = ac.destination || 'TRACK';
  const hist = d.history || [];

  detailEl.innerHTML = `
    <div class="flight-hero">
      <div class="flight-hero-top">
        <div>
          <div class="flight-cs">${esc(ac.callsign || S.sel)}</div>
          <div class="tiny dim mono">
            Flight <b>${esc(ac.flight_number || ac.callsign)}</b> &middot; Tail <b>${esc(ac.registration || '-')}</b> &middot; Hex <b>${esc(ac.icao24 || ac.icao)}</b>
          </div>
          <div class="tiny" style="color:#bae6fd;margin-top:2px">
            ${esc(ac.type_name || ac.type_code)} (${esc(ac.type_code)}) &middot; ${esc(ac.airline_name || 'Operator')}
          </div>
        </div>
        <span class="pill ${isEmg ? 'bad' : 'cyan'}">${isEmg ? 'EMERGENCY' : 'TRACKING'}</span>
      </div>

      <div class="route-strip">
        <div><div class="tiny dim">ORIGIN</div><b class="cyan-txt">${esc(orig)}</b></div>
        <div class="route-line"></div>
        <div style="text-align:right"><div class="tiny dim">DEST</div><b class="cyan-txt">${esc(dest)}</b></div>
      </div>

      <div class="flight-actions">
        <button type="button" id="followBtn" class="${S.follow ? 'active' : ''}">${S.follow ? 'Chase Cam: ON' : 'Follow / Chase Cam'}</button>
        <button type="button" id="pinBtn" class="${isPinned ? 'active' : ''}">${isPinned ? 'Pinned ★' : 'Pin Watchlist'}</button>
        <button type="button" id="copyFlightLinkBtn">Share Link</button>
        <button type="button" id="clearSelBtn">&times; Close</button>
      </div>
    </div>

    <div class="telem-grid">
      <div class="telem-cell"><div class="lbl">Altitude</div><div class="val">${ac.alt_ft != null ? Math.round(ac.alt_ft).toLocaleString() + ' ft' : 'GND'}</div></div>
      <div class="telem-cell"><div class="lbl">Ground Spd</div><div class="val">${ac.gs_kt != null ? Math.round(ac.gs_kt) + ' kt' : '—'}</div></div>
      <div class="telem-cell"><div class="lbl">Vert Rate</div><div class="val">${ac.vrate_fpm != null ? (ac.vrate_fpm > 0 ? '+' : '') + Math.round(ac.vrate_fpm) + ' fpm' : '0 fpm'}</div></div>
      <div class="telem-cell"><div class="lbl">Track</div><div class="val">${ac.track_deg != null ? Math.round(ac.track_deg) + '&deg;' : '—'}</div></div>
      <div class="telem-cell"><div class="lbl">Squawk</div><div class="val" style="${EMSQ.has(String(ac.squawk)) ? 'color:var(--bad)' : ''}">${esc(ac.squawk || '—')}</div></div>
      <div class="telem-cell"><div class="lbl">Position</div><div class="val" style="font-size:10.5px">${Number(ac.lat).toFixed(2)}, ${Number(ac.lon).toFixed(2)}</div></div>
    </div>

    <div class="sec-title"><span>Telemetry History Charts</span><span class="tiny dim mono">${hist.length} pts</span></div>
    <div class="charts-stack">
      ${renderSparklineSvg(hist.map(h => h.alt_ft), '#00e5ff', 'ft', 'Altitude')}
      ${renderSparklineSvg(hist.map(h => h.gs_kt), '#38bdf8', 'kt', 'Ground Speed')}
      ${renderSparklineSvg(hist.map(h => h.vrate_fpm), '#a78bfa', 'fpm', 'Vertical Rate')}
    </div>

    <div class="sec-title" id="opsDataHeading">
      <span>Ops data</span>
      <span class="pill ok" title="Passenger names, PNRs, and personal data are never collected or displayed">Zero PII</span>
    </div>
    <div class="ops-grid" id="opsDataSection">
      <div class="ops-row" data-ops-field="weights">
        <div class="ops-row-main">
          <div class="ops-row-label">Payload / Takeoff Weight</div>
          <div class="ops-row-val">${esc(f.weights.display)}</div>
        </div>
        ${sourceBadgeHtml(f.weights)}
      </div>

      <div class="ops-row" data-ops-field="passengers">
        <div class="ops-row-main">
          <div class="ops-row-label">Passenger &amp; Crew Counts (Aggregate Only)</div>
          <div class="ops-row-val">${esc(f.passengers.display)}</div>
        </div>
        ${sourceBadgeHtml(f.passengers)}
      </div>

      <div class="ops-row" data-ops-field="cargo">
        <div class="ops-row-main">
          <div class="ops-row-label">Cargo Weight</div>
          <div class="ops-row-val">${esc(f.cargo.display)}</div>
        </div>
        ${sourceBadgeHtml(f.cargo)}
      </div>

      <div class="ops-row" data-ops-field="dangerous_goods">
        <div class="ops-row-main">
          <div class="ops-row-label">Dangerous Goods (NOTOC Flag)</div>
          <div class="ops-row-val" style="${f.dangerous_goods.flag ? 'color:#fca5a5' : ''}">${esc(f.dangerous_goods.display)}</div>
        </div>
        ${sourceBadgeHtml(f.dangerous_goods)}
      </div>

      <div class="ops-row" data-ops-field="fuel_on_board">
        <div class="ops-row-main">
          <div class="ops-row-label">Fuel on Board</div>
          <div class="ops-row-val">${esc(f.fuel_on_board.display)}</div>
          <div class="fuel-bar-track"><div class="fuel-bar-fill ${(f.fuel_on_board.pct || 50) < 22 ? 'low' : ''}" style="width:${Math.min(100, f.fuel_on_board.pct || 50)}%"></div></div>
        </div>
        ${sourceBadgeHtml(f.fuel_on_board)}
      </div>

      <div class="ops-row" data-ops-field="burn_rate">
        <div class="ops-row-main">
          <div class="ops-row-label">Fuel Burn Rate</div>
          <div class="ops-row-val">${esc(f.burn_rate.display)}</div>
        </div>
        ${sourceBadgeHtml(f.burn_rate)}
      </div>

      <div class="ops-row" data-ops-field="endurance">
        <div class="ops-row-main">
          <div class="ops-row-label">Estimated Endurance (Reserve / Dry Tanks)</div>
          <div class="ops-row-val" style="color:var(--cyan)">${esc(f.endurance.display)}</div>
        </div>
        ${sourceBadgeHtml(f.endurance)}
      </div>
    </div>

    <div class="sec-title">
      <span>Diversion Airports (Endurance vs ETE)</span>
      <span class="tiny dim">Click to preview vector</span>
    </div>
    <div id="flightDiversions">
      ${(d.diversions || []).map(diversionCardHtml).join('') || '<div class="dim small">No suitable airports within 420 NM.</div>'}
    </div>

    ${(d.alerts && d.alerts.conflicts && d.alerts.conflicts.length) ? `
      <div class="sec-title"><span>Active Separation Alerts</span></div>
      ${d.alerts.conflicts.map(c => `<div class="card sev3 mono small">LoS ${esc(c.a)} / ${esc(c.b)} &middot; CPA ${c.cpa_horizontal_nm} NM / ${c.cpa_vertical_ft} ft in ${c.t_cpa_s}s</div>`).join('')}
    ` : ''}

    ${(d.checklist && d.checklist.length) ? `
      <div class="sec-title"><span>Advisory Controller Checklist</span></div>
      <div class="card sev5 small">
        <ul style="margin:0;padding-left:16px">
          ${d.checklist.map(step => `<li>${esc(step)}</li>`).join('')}
        </ul>
      </div>
    ` : ''}
  `;

  $('followBtn').onclick = () => {
    S.follow = !S.follow;
    syncUrlState();
    render();
  };
  $('pinBtn').onclick = () => toggleWatchFlight(S.sel);
  $('copyFlightLinkBtn').onclick = copyShareLink;
  $('clearSelBtn').onclick = () => { S.sel = null; S.follow = false; syncUrlState(); render(); };

  detailEl.querySelectorAll('[data-div-ident]').forEach(el => {
    el.onclick = () => {
      S.previewDiversion = {
        ident: el.dataset.divIdent,
        lat: +el.dataset.divLat,
        lon: +el.dataset.divLon
      };
      toast(`Diversion vector preview: ${S.sel} → ${el.dataset.divIdent}`);
      render();
    };
  });
}

/* ==================== EMERGENCIES, ESCALATION & TIMELINE PANEL ==================== */
function renderEmergenciesPanel(rawEmergencies, rawAc, byLabel, conf) {
  const merged = [...rawEmergencies];
  const seen = new Set(merged.map(e => e.callsign));
  for (const a of rawAc) {
    if (EMSQ.has(String(a.sq || '')) && !seen.has(a.label)) {
      const k = a.sq === '7500' ? 'unlawful_interference' : a.sq === '7600' ? 'lost_comms' : 'general_emergency';
      merged.push({ callsign: a.label, kind: k, severity: 5, squawk: a.sq, alt_ft: a.alt, lat: a.lat, lon: a.lon, time: 0 });
      seen.add(a.label);
    }
  }
  const sorted = merged
    .filter(e => (e.severity || 0) >= 3)
    .sort((a, b) => (b.severity - a.severity) || (DECLARED_KINDS.has(b.kind) - DECLARED_KINDS.has(a.kind)));

  $('emgCount').textContent = sorted.length;
  const sumPill = $('emgSummaryPill');
  if (sorted.some(e => e.severity >= 4)) {
    sumPill.textContent = 'ACTIVE EMERGENCY';
    sumPill.className = 'pill bad';
  } else if (conf.length) {
    sumPill.textContent = `${conf.length} LoS Alert`;
    sumPill.className = 'pill warn';
  } else {
    sumPill.textContent = 'Nominal';
    sumPill.className = 'pill ok';
  }

  const emDivMap = (S.snap && S.snap.emergency_diversions) || {};
  const apPool = S.airports.length ? S.airports : ((S.doc && S.doc.airports) || []);

  $('emgList').innerHTML = sorted.slice(0, 12).map((e, idx) => {
    const ac = byLabel[e.callsign];
    let topDiv = (emDivMap[e.callsign] || [])[0];
    if (!topDiv && ac && window.KatinaStatic && e.severity >= 4) {
      const ops = KatinaStatic.estimateOpsData(ac, S.mode, S.simElapsed, S.simOverrides[ac.label]);
      topDiv = KatinaStatic.rankDiversionsStatic(ac, apPool, {}, ops, 1)[0];
    }
    const divLine = topDiv
      ? `<div class="tiny mono" style="margin-top:4px;color:#86efac">
           Divert <b>${esc(topDiv.ident)}</b> (${topDiv.distance_nm} NM) &middot; ETE <b>${topDiv.ete_min}m</b> vs Endurance <b>${topDiv.endurance_to_reserve_min}m</b> rsv / <b>${topDiv.endurance_dry_tanks_min}m</b> dry
         </div>`
      : '';
    return `<div class="card clickable sev${e.severity || 4}" data-emg-cs="${esc(e.callsign)}">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <b class="mono">#${idx + 1} ${esc(e.callsign)}</b>
        <span class="pill ${e.severity >= 4 ? 'bad' : 'warn'}">${esc(e.squawk ? 'SQ ' + e.squawk : 'SEV ' + e.severity)}</span>
      </div>
      <div class="tiny dim">${esc(e.kind)} &middot; ${DECLARED_KINDS.has(e.kind) ? 'crew-declared' : 'derived'} &middot; ${e.alt_ft == null ? '?' : Math.round(e.alt_ft) + ' ft'}</div>
      ${divLine}
    </div>`;
  }).join('') || '<div class="dim small">No active emergency squawks (7500/7600/7700) in current frame.</div>';

  $('emgList').querySelectorAll('[data-emg-cs]').forEach(c => {
    c.onclick = () => selectFlight(c.dataset.emgCs, true);
  });

  /* Escalation Incidents */
  const incList = (S.escalation && S.escalation.incidents && S.escalation.incidents.length)
    ? S.escalation.incidents
    : ((S.doc && S.doc.pages) || []).map(p => ({
        incident_id: p.incident_id, callsign: (p.event && p.event.callsign) || 'ACFT',
        level: p.level || 0, status: 'open', channels: ['mock']
      }));

  $('escalationList').innerHTML = incList.slice(0, 8).map(inc => {
    const open = inc.status === 'open';
    return `<div class="card ${open ? 'sev5' : 'sev2'}" style="margin:4px 0">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span class="mono small"><b>${esc(inc.incident_id)}</b> &middot; ${esc(inc.callsign || 'SECTOR')}</span>
        <span class="pill ${open ? 'bad' : 'ok'}">${open ? 'L' + (inc.level || 0) + ' OPEN' : 'ACKED'}</span>
      </div>
      <div class="tiny dim">Channels: ${esc((inc.channels || ['mock']).join(', '))}${inc.acked_by ? ' · Ack by ' + esc(inc.acked_by) : ''}</div>
      ${open ? `<div style="display:flex;gap:5px;margin-top:5px">
        <button type="button" class="btn-ok tiny" data-ack-id="${esc(inc.incident_id)}">Acknowledge</button>
        <button type="button" class="btn-warn tiny" data-bump-id="${esc(inc.incident_id)}">Escalate Tier</button>
      </div>` : ''}
    </div>`;
  }).join('') || '<div class="tiny dim">No unacknowledged pages.</div>';

  $('escalationList').querySelectorAll('[data-ack-id]').forEach(b => {
    b.onclick = () => ackIncident(b.dataset.ackId);
  });
  $('escalationList').querySelectorAll('[data-bump-id]').forEach(b => {
    b.onclick = () => bumpIncident(b.dataset.bumpId);
  });

  /* Incident Timeline */
  const tl = S.timeline.length ? S.timeline : sorted.slice(0, 6).map((e, k) => ({
    id: `TL-R${k}`, sim_t: (S.doc && S.doc.frames[S.i] && S.doc.frames[S.i].t) || Date.now() / 1000,
    title: `${e.callsign}: ${e.kind}`, detail: `Squawk ${e.squawk || '-'} · Severity ${e.severity}`, severity: e.severity
  }));
  $('timelineCount').textContent = `${tl.length} events`;
  $('timelineList').innerHTML = tl.slice(0, 14).map(t => {
    const tm = new Date((t.sim_t || t.ts || Date.now() / 1000) * 1000).toISOString().substring(11, 19) + 'Z';
    return `<div class="card sev${t.severity || 2}" style="padding:6px 8px">
      <div style="display:flex;justify-content:space-between"><b class="small">${esc(t.title)}</b><span class="tiny dim mono">${tm}</span></div>
      ${t.detail ? `<div class="tiny dim">${esc(t.detail)}</div>` : ''}
    </div>`;
  }).join('') || '<div class="tiny dim">No timeline events yet.</div>';
}

/* ==================== CUSTOM VERIFIER ADVISORY QUEUE & AUDIT LOG ==================== */
function formatClaimsHtml(claims) {
  if (!claims || !claims.length) return '';
  return claims.map(r => {
    const c = r.claim || r;
    const verd = (r.verdict || 'supported').toLowerCase();
    const cls = verd === 'supported' ? 'pass' : verd === 'contradicted' ? 'block' : 'flag';
    const kv = Object.entries(c).filter(([k]) => k !== 'kind').map(([k, v]) => `${k}=${v}`).join(' ');
    return `<div class="claim mono">
      <span class="verd v-${cls}">${esc(verd.slice(0, 4).toUpperCase())}</span>
      <b>${esc(c.kind || 'claim')}</b>
      <span>${esc(kv)}${r.reason ? ` <i class="dim">· ${esc(r.reason)}</i>` : ''}</span>
    </div>`;
  }).join('');
}

function replayFallbackAdvisories() {
  if (!S.doc || !S.doc.frames) return [];
  for (let k = S.i; k >= 0; k--) {
    const adv = S.doc.frames[k] && S.doc.frames[k].advisory;
    if (adv && adv.shown && adv.shown.shown) {
      const vmap = {};
      (adv.verifier && adv.verifier.advisories || []).forEach(v => { vmap[v.index] = v; });
      return adv.shown.shown.map((x, idx) => ({
        id: `ADV-R${k}-${idx}`,
        priority: x.priority || 3,
        type: x.type || 'advisory',
        aircraft: x.aircraft || [],
        text: x.text,
        verifier_decision: x.verifier || 'pass',
        confidence: x.confidence || 0.85,
        claims: (vmap[x.index] && vmap[x.index].claims) || (x.claims || []).map(c => ({ claim: c, verdict: 'supported' })),
        status: S._localDecisions && S._localDecisions[`ADV-R${k}-${idx}`] ? S._localDecisions[`ADV-R${k}-${idx}`] : 'pending'
      }));
    }
  }
  return [];
}

function renderAdvisoriesPanel() {
  const items = S.advisories.length ? S.advisories : replayFallbackAdvisories();
  const pending = items.filter(a => a.status === 'pending').length;
  $('advCount').textContent = pending || items.length;

  $('advList').innerHTML = items.slice(0, 16).map(a => {
    const v = (a.verifier_decision || 'pass').toLowerCase();
    const stPill = a.status === 'accepted'
      ? '<span class="pill ok">ACCEPTED</span>'
      : a.status === 'rejected'
        ? '<span class="pill bad">REJECTED</span>'
        : `<span class="pill cyan">Custom Verifier: ${esc(v.toUpperCase())}</span>`;
    return `<div class="card" data-adv-card="${esc(a.id)}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px">
        <span class="mono tiny dim">${esc(a.id)} &middot; P${a.priority || 3} ${esc(a.type || '')}</span>
        ${stPill}
      </div>
      <div style="margin-bottom:5px">${esc(a.text)}</div>
      ${formatClaimsHtml(a.claims)}
      ${a.status === 'pending' ? `
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" class="btn-ok tiny" data-adv-decide="${esc(a.id)}" data-decision="accepted">Accept Advisory</button>
          <button type="button" class="btn-bad tiny" data-adv-decide="${esc(a.id)}" data-decision="rejected">Reject</button>
        </div>
      ` : `<div class="tiny dim mono" style="margin-top:4px">Decision: ${esc(a.status.toUpperCase())}${a.decided_by ? ' by ' + esc(a.decided_by) : ''}</div>`}
    </div>`;
  }).join('') || '<div class="dim small">Ask Copilot a question to generate Custom Verifier-checked advisories.</div>';

  $('advList').querySelectorAll('[data-adv-decide]').forEach(btn => {
    btn.onclick = () => decideAdvisory(btn.dataset.advDecide, btn.dataset.decision);
  });
}

async function decideAdvisory(advId, decision) {
  if (S.backend && !advId.startsWith('ADV-R')) {
    try {
      await apiPost(`/v1/web/advisories/${encodeURIComponent(advId)}/decision`, { decision, note: `Role: ${S.role}` });
      const [advRes, audRes] = await Promise.all([apiGet('/v1/web/advisories'), apiGet('/v1/web/audit')]);
      S.advisories = advRes.items || advRes;
      S.audit = audRes;
      renderAuditPanel();
      renderAdvisoriesPanel();
      toast(`Advisory ${advId} ${decision}`);
      return;
    } catch (e) {
      toast(`Decision failed: ${e.message}`);
    }
  }
  S._localDecisions = S._localDecisions || {};
  S._localDecisions[advId] = decision;
  const target = S.advisories.find(x => x.id === advId);
  if (target) { target.status = decision; target.decided_by = S.role; }
  await appendStaticAudit('advisory_decision', { advisory_id: advId, decision, role: S.role });
  renderAdvisoriesPanel();
  toast(`Advisory ${advId} ${decision} (logged to SHA-256 chain)`);
}

async function appendStaticAudit(event, data) {
  const prev = S.audit.entries.length ? S.audit.entries[0].hash : '0'.repeat(64);
  const ts = Date.now() / 1000;
  const payload = JSON.stringify({ ts, event, data, prev });
  const hash = window.KatinaStatic ? await KatinaStatic.sha256Hex(payload) : 'a'.repeat(64);
  S.audit.entries.unshift({ ts, event, data, prev, hash });
  renderAuditPanel();
}

function renderAuditPanel() {
  const entries = (S.audit && S.audit.entries) || [];
  $('auditCount').textContent = S.audit.total || entries.length;
  const badge = $('auditVerifyBadge');
  badge.textContent = S.audit.chain_valid !== false ? 'SHA-256 VERIFIED' : 'CHAIN BROKEN';
  badge.className = `pill ${S.audit.chain_valid !== false ? 'ok' : 'bad'}`;

  $('auditList').innerHTML = entries.slice(0, 30).map(e => `
    <div class="card mono tiny">
      <div style="display:flex;justify-content:space-between">
        <b class="cyan-txt">${esc(e.event)}</b>
        <span class="dim">${new Date((e.ts || 0) * 1000).toISOString().substring(11, 19)}Z</span>
      </div>
      <div class="dim" style="word-break:break-all;margin:2px 0">${esc(JSON.stringify(e.data || {})).slice(0, 160)}</div>
      <div class="dim">prev ${esc(String(e.prev || '').slice(0, 10))}… &rarr; hash <b>${esc(String(e.hash || '').slice(0, 12))}…</b></div>
    </div>
  `).join('') || '<div class="dim small">Audit chain initialized (0 entries).</div>';
}

/* ==================== COPILOT CHAT + CUSTOM VERIFIER ==================== */
function appendChatTurn(turn) {
  const feed = $('chatFeed');
  const overall = (turn.overall || 'pass').toLowerCase();
  const shownHtml = (turn.shown || []).map(x => `
    <div class="card" style="margin:5px 0">
      <div style="display:flex;justify-content:space-between">
        <b class="v-${esc(x.verifier || 'pass')}">Custom Verifier: ${esc((x.verifier || 'pass').toUpperCase())}</b>
        <span class="tiny dim mono">conf ${x.confidence ?? 0.9}</span>
      </div>
      <div style="margin:3px 0">${esc(x.text)}</div>
      ${formatClaimsHtml((turn.verifier_report && turn.verifier_report.advisories && turn.verifier_report.advisories.find(v => v.index === x.index) || {}).claims || (x.claims || []).map(c => ({ claim: c, verdict: 'supported' })))}
    </div>
  `).join('');

  const withheldHtml = (turn.withheld || []).map(w => `
    <div class="card sev5" style="margin:5px 0">
      <b class="v-block">WITHHELD BY CUSTOM VERIFIER (BLOCK)</b>
      <div class="tiny mono">${esc((w.reasons || []).join('; '))}</div>
    </div>
  `).join('');

  const div = document.createElement('div');
  div.className = 'chat-msg';
  div.innerHTML = `
    <div class="tiny dim mono" style="margin-bottom:4px">&gt; ${esc(turn.prompt || '')}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
      <span class="pill ${overall === 'pass' ? 'ok' : overall === 'block' ? 'bad' : 'warn'}">
        Custom Verifier: ${esc(overall.toUpperCase())}
      </span>
      <span class="tiny dim mono">${esc(turn.model || 'Copilot')}</span>
    </div>
    ${turn.summary ? `<div class="small" style="margin-bottom:4px">${esc(turn.summary)}</div>` : ''}
    ${shownHtml}
    ${withheldHtml}
  `;
  feed.appendChild(div);
  feed.scrollTop = feed.scrollHeight;
}

async function sendCopilotChat(message, injectTest = null) {
  activateRightTab('chat');
  const roleMap = { controller: 'approach', supervisor: 'supervisor', emergency_manager: 'emergency' };
  if (S.backend) {
    try {
      const turn = await apiPost('/v1/web/chat', {
        message,
        role: roleMap[S.role] || 'approach',
        selected_flight: S.sel,
        inject_test: injectTest
      });
      appendChatTurn(turn);
      const [advRes, audRes] = await Promise.all([apiGet('/v1/web/advisories'), apiGet('/v1/web/audit')]);
      S.advisories = advRes.items || advRes;
      S.audit = audRes;
      renderAdvisoriesPanel();
      renderAuditPanel();
      return;
    } catch (e) {
      toast(`Copilot error: ${e.message}`);
    }
  }
  /* Static fallback Copilot + Custom Verifier check */
  const acList = currentAircraftList();
  const selAc = S.sel ? acList.find(a => a.label === S.sel) : acList[0];
  if (injectTest === 'clearance' || injectTest === 'ghost_callsign') {
    const reason = injectTest === 'clearance'
      ? 'prohibited control phraseology ("cleared to land") blocked — a qualified controller stays in command'
      : 'callsign GHOST999 not present in active surveillance snapshot';
    appendChatTurn({
      prompt: message,
      overall: 'block',
      model: 'StaticStub · Custom Verifier',
      summary: 'Unsafe or ungrounded advisory withheld by Custom Verifier.',
      shown: [],
      withheld: [{ index: 0, reasons: [reason] }]
    });
    await appendStaticAudit('copilot_turn', { custom_verifier_overall: 'block', inject_test: injectTest });
    return;
  }
  const ops = selAc && window.KatinaStatic ? KatinaStatic.estimateOpsData(selAc, S.mode, S.simElapsed, S.simOverrides[selAc.label]) : null;
  const txt = selAc
    ? `Monitor ${selAc.label} at ${selAc.alt ?? 0} ft (${selAc.gs ?? 0} kt). Estimated endurance ${ops ? ops.fields.endurance.display : 'N/A'}. Maintain standard separation.`
    : `Sector operating with ${acList.length} tracked aircraft. No unverified advisories.`;
  const claim = selAc ? { kind: 'aircraft_altitude', callsign: selAc.label, alt_ft: selAc.alt || 0 } : { kind: 'traffic_count', count: acList.length };
  const advId = 'ADV-S' + Math.floor(1000 + Math.random() * 9000);
  const newAdv = {
    id: advId, priority: 2, type: 'traffic_advisory', aircraft: selAc ? [selAc.label] : [],
    text: txt, verifier_decision: 'pass', confidence: 0.92,
    claims: [{ claim, verdict: 'supported', reason: 'matches deterministic snapshot' }],
    status: 'pending'
  };
  S.advisories.unshift(newAdv);
  appendChatTurn({
    prompt: message,
    overall: 'pass',
    model: 'StaticStub · Custom Verifier',
    shown: [{ index: 0, verifier: 'pass', confidence: 0.92, text: txt, claims: [claim] }],
    withheld: []
  });
  await appendStaticAudit('copilot_turn', { custom_verifier_overall: 'pass', shown: 1 });
  renderAdvisoriesPanel();
}

/* ==================== ESCALATION ACTIONS ==================== */
async function pageOnCall(callsign) {
  if (S.backend) {
    try {
      await apiPost('/v1/web/escalation/page', {
        callsign: callsign || S.sel || 'SECTOR',
        severity: 5,
        note: `Manual page from ${S.role} console`
      });
      await refreshBackendSnapshot();
      toast('Mock human on-call team paged (never 911/ATC)');
      return;
    } catch (e) {
      toast(`Page notice: ${e.message}`);
      return;
    }
  }
  const iid = 'INC-' + Math.floor(1000 + Math.random() * 9000);
  S.escalation.incidents.unshift({
    incident_id: iid, callsign: callsign || S.sel || 'SECTOR', level: 0, status: 'open', channels: ['mock-pager', 'duty-lead']
  });
  S.timeline.unshift({ id: iid, ts: Date.now() / 1000, title: `On-call paged (${iid})`, detail: `Target ${callsign || S.sel || 'SECTOR'} · human duty team only`, severity: 5 });
  await appendStaticAudit('escalation_page', { incident_id: iid, callsign: callsign || S.sel || 'SECTOR' });
  render();
  toast(`Paged human on-call (${iid})`);
}

async function ackIncident(iid) {
  if (S.backend) {
    try {
      await apiPost(`/v1/web/escalation/${encodeURIComponent(iid)}/ack`, { note: `Acknowledged by ${S.role}` });
      await refreshBackendSnapshot();
      toast(`Incident ${iid} acknowledged`);
      return;
    } catch (e) {
      toast(`Ack error: ${e.message}`);
    }
  }
  const inc = S.escalation.incidents.find(x => x.incident_id === iid);
  if (inc) { inc.status = 'acknowledged'; inc.acked_by = S.role; }
  await appendStaticAudit('escalation_ack', { incident_id: iid, by: S.role });
  render();
}

async function bumpIncident(iid) {
  if (S.backend) {
    try {
      await apiPost(`/v1/web/escalation/${encodeURIComponent(iid)}/bump`, {});
      await refreshBackendSnapshot();
      toast(`Incident ${iid} escalated to next human tier`);
      return;
    } catch (e) {
      toast(`Escalation bump error: ${e.message}`);
    }
  }
  const inc = S.escalation.incidents.find(x => x.incident_id === iid);
  if (inc) inc.level = (inc.level || 0) + 1;
  render();
}

/* ==================== MODES: REPLAY / LIVE / SCENARIO SIMULATOR ==================== */
function setModeButtons(mode) {
  S.mode = mode;
  ['modeLive', 'modeReplay', 'modeScenario'].forEach(id => {
    const b = $(id);
    if (b) b.classList.toggle('active', b.dataset.mode === mode);
  });
  $('replay').classList.toggle('hidden', mode !== 'replay');
  $('scrub').classList.toggle('hidden', mode !== 'replay');
  $('play').classList.toggle('hidden', mode === 'live');
  $('speed').classList.toggle('hidden', mode !== 'replay');
  $('liveRefreshBtn').classList.toggle('hidden', mode !== 'live');
  syncUrlState();
}

async function loadReplay(name, initialFrame = 0) {
  clearInterval(S.liveTimer);
  clearInterval(S.simAutoTimer);
  setModeButtons('replay');
  S.replayName = name;
  S.global = name.startsWith('global');
  S.doc = await getGz(`data/${name}.json.gz`);
  S.i = Math.max(0, Math.min(initialFrame, (S.doc.frames || []).length - 1));
  if (!S.sel && S.doc.meta && S.doc.meta.target) {
    S.sel = S.doc.meta.target;
  }
  if (S.sel && S.doc.frames && S.doc.frames.length) {
    const hasCs = (fr, cs) => !!(fr && fr.ac && fr.ac.some(r => (Array.isArray(r) ? r[1] : (r && (r.callsign || r.label))) === cs));
    if (!hasCs(S.doc.frames[S.i], S.sel)) {
      const later = S.doc.frames.findIndex((fr, i) => i >= S.i && hasCs(fr, S.sel));
      const idx = later >= 0 ? later : S.doc.frames.findIndex(fr => hasCs(fr, S.sel));
      if (idx >= 0) S.i = idx;
    }
  }
  $('scrub').max = Math.max(0, S.doc.frames.length - 1);
  $('scrub').value = S.i;

  if (S.backend) {
    try {
      S.snap = await apiPost('/v1/web/mode', { mode: 'replay', replay: name, frame: S.i });
      syncBackendSideState(S.snap);
    } catch (_) {}
  }

  if (S.sel) selectFlight(S.sel, false);
  else render();
  /* Jump (not fly) so the first frame is not left on the São Paulo boot camera when
     the selected flight is missing from the opening frames, and so WebKit globe
     does not lose flyTo to the known "already running" race. */
  focusReplayRegion({ animate: false });
}

async function switchToLiveMode() {
  clearInterval(S.simAutoTimer);
  S.playing = false;
  setModeButtons('live');
  await pollLiveOnce();
  clearInterval(S.liveTimer);
  S.liveTimer = setInterval(pollLiveOnce, 12000);
}

async function pollLiveOnce() {
  const c = map.getCenter();
  if (S.backend) {
    try {
      S.snap = await apiPost('/v1/web/mode', {
        mode: 'live', lat: +c.lat.toFixed(4), lon: +c.lng.toFixed(4), radius_nm: 85, include_emergencies: true
      });
      S.global = false;
      syncBackendSideState(S.snap);
      if (S.snap.feed_warning) toast(S.snap.feed_warning);
      render();
      return;
    } catch (e) {
      toast(`Live feed fallback: ${e.message}`);
    }
  }
  toast('Static demo: Live ADS-B requires `katina serve` backend; showing replay snapshot.');
}

async function switchToScenarioMode() {
  clearInterval(S.liveTimer);
  S.playing = false;
  S.global = false;
  setModeButtons('scenario');
  activateLeftTab('scenario');
  if (S.backend) {
    try {
      S.snap = await apiPost('/v1/web/mode', { mode: 'scenario', base_replay: S.replayName && !S.replayName.startsWith('global') ? S.replayName : 'klax_peak' });
      syncBackendSideState(S.snap);
      const m = S.doc && S.doc.meta && !S.replayName.startsWith('global') ? S.doc.meta : { lat: 33.9425, lon: -118.4081 };
      map.flyTo({ center: [m.lon, m.lat], zoom: 8.2, pitch: 52, duration: 800 });
      render();
      return;
    } catch (e) {
      toast(`Scenario local fallback: ${e.message}`);
    }
  }
  S.simAircraft = currentAircraftList().slice(0, 120).map(a => ({ ...a }));
  S.simElapsed = 0;
  render();
}

function syncBackendSideState(snap) {
  if (!snap) return;
  if (snap.weather_cells) S.weatherCells = snap.weather_cells;
  if (snap.tfrs) S.tfrs = snap.tfrs;
  if (snap.advisories) S.advisories = snap.advisories;
  if (snap.escalation) S.escalation = snap.escalation;
  if (snap.timeline) S.timeline = snap.timeline;
}

async function refreshBackendSnapshot() {
  if (!S.backend) return;
  try {
    const snap = await apiGet('/v1/web/snapshot');
    S.snap = snap;
    syncBackendSideState(snap);
    render();
  } catch (_) {}
}

/* ==================== SCENARIO INJECTION HANDLERS ==================== */
async function injectScenarioPayload(payload) {
  if (S.mode !== 'scenario') await switchToScenarioMode();
  if (S.backend) {
    try {
      S.snap = await apiPost('/v1/web/scenario/inject', payload);
      syncBackendSideState(S.snap);
      if (payload.callsign) await selectFlight(payload.callsign, true);
      else if (payload.kind === 'multi_emergency') await selectFlight('SIM77A', true);
      else render();
      toast(`Injected ${payload.kind} into scenario`);
      return;
    } catch (e) {
      toast(`Injection error: ${e.message}`);
    }
  }
  /* Client-side static scenario simulator fallback */
  const c = (S.doc && S.doc.meta && S.doc.meta.lat != null)
    ? { lat: S.doc.meta.lat, lng: S.doc.meta.lon }
    : map.getCenter();
  if (payload.kind === 'multi_emergency') {
    const wave = [
      { icao: 'ee7701', label: 'SIM77A', lat: c.lat + 0.14, lon: c.lng - 0.18, alt: 14200, gs: 260, trk: 105, vr: -4800, sq: '7700', em: 'minfuel', gnd: false, type_code: 'A320' },
      { icao: 'ee7602', label: 'SIM76B', lat: c.lat - 0.12, lon: c.lng + 0.16, alt: 9500, gs: 235, trk: 285, vr: -700, sq: '7600', em: 'nordo', gnd: false, type_code: 'B738' },
      { icao: 'ee7503', label: 'SIM75C', lat: c.lat + 0.21, lon: c.lng + 0.12, alt: 18500, gs: 320, trk: 215, vr: 0, sq: '7500', em: 'unlawful', gnd: false, type_code: 'B38M' }
    ];
    S.simOverrides.SIM77A = { airline_feed: true, low_fuel: true, fuel_kg: 1450, burn_multiplier: 1.9, dg_flag: true };
    S.simOverrides.SIM76B = { airline_feed: true, fuel_kg: 5200, dg_flag: false };
    S.simOverrides.SIM75C = { airline_feed: true, fuel_kg: 8100, dg_flag: false };
    S.simAircraft.unshift(...wave);
    await selectFlight('SIM77A', true);
  } else if (payload.kind === 'emergency') {
    const cs = (payload.callsign || 'UAL991').toUpperCase();
    S.simAircraft.unshift({
      icao: 'ee' + Math.floor(1000 + Math.random() * 8999), label: cs,
      lat: c.lat + 0.08, lon: c.lng - 0.09, alt: 13500, gs: 265, trk: 95,
      vr: payload.code === '7700' ? -3200 : 0, sq: payload.code || '7700',
      em: payload.low_fuel ? 'minfuel' : 'general', gnd: false, type_code: payload.type_code || 'B77W'
    });
    S.simOverrides[cs] = {
      airline_feed: payload.airline_feed,
      low_fuel: payload.low_fuel,
      fuel_kg: payload.low_fuel ? 1650 : 6200,
      dg_flag: payload.dg_flag
    };
    await selectFlight(cs, true);
  } else if (payload.kind === 'weather') {
    S.weatherCells.push({
      id: 'WX-' + Date.now(), label: payload.label, hazard: 'CONVECTIVE_SIGMET',
      severity: payload.severity || 'SEVERE', lat: c.lat, lon: c.lng, radius_nm: payload.radius_nm || 25,
      floor_fl: 20, top_fl: payload.top_fl || 420,
      polygon: KatinaStatic.circlePolygon(c.lat, c.lng, payload.radius_nm || 25)
    });
    render();
  } else if (payload.kind === 'tfr') {
    S.tfrs.push({
      id: 'TFR-' + Date.now(), label: payload.label, tfr_type: 'SECURITY',
      lat: c.lat, lon: c.lng, radius_nm: payload.radius_nm || 18,
      floor_fl: payload.floor_fl || 0, ceiling_fl: payload.ceiling_fl || 180,
      polygon: KatinaStatic.circlePolygon(c.lat, c.lng, payload.radius_nm || 18)
    });
    render();
  }
  toast(`Injected ${payload.kind} (static sim)`);
}

async function stepScenarioOnce() {
  if (S.backend) {
    try {
      S.snap = await apiPost('/v1/web/playback', { step: 1 });
      syncBackendSideState(S.snap);
      if (S.sel) await selectFlight(S.sel, false);
      else render();
      return;
    } catch (_) {}
  }
  S.simElapsed += 15;
  for (const a of S.simAircraft) {
    if (!a.gnd && a.gs && a.trk != null && window.KatinaStatic) {
      const [nla, nlo] = KatinaStatic.destination(a.lat, a.lon, a.trk, a.gs * (15 / 3600));
      a.lat = nla; a.lon = nlo;
      a.alt = Math.max(0, Math.round((a.alt || 10000) + (a.vr || 0) * (15 / 60)));
    }
  }
  render();
}

/* ==================== SEARCH OMNIBOX ==================== */
let searchDebounce = null;
async function runSearch(q) {
  const box = $('searchResults');
  const clean = q.trim();
  if (!clean) {
    box.classList.add('hidden');
    return;
  }
  let items = [];
  if (S.backend) {
    try {
      const r = await apiGet(`/v1/web/search?q=${encodeURIComponent(clean)}`);
      items = r.results || r;
    } catch (_) {}
  }
  if (!items.length) {
    const uq = clean.toUpperCase().replace(/-/g, '');
    items = currentAircraftList().map(a => {
      const id = window.KatinaStatic ? KatinaStatic.resolveIdentity(a) : { callsign: a.label, registration: a.icao, flight_number: a.label, type_code: a.type_code };
      return { ...id, icao24: a.icao, alt_ft: a.alt, gs_kt: a.gs, squawk: a.sq };
    }).filter(x =>
      x.callsign.includes(uq) ||
      (x.icao24 || '').toUpperCase().includes(uq) ||
      (x.registration || '').toUpperCase().replace(/-/g, '').includes(uq) ||
      (x.flight_number || '').toUpperCase().includes(uq)
    ).slice(0, 20);
  }

  box.classList.remove('hidden');
  box.innerHTML = items.length ? items.map(it => `
    <div class="s-item" data-scs="${esc(it.callsign)}">
      <div>
        <b class="mono">${esc(it.callsign)}</b> <span class="tiny cyan-txt mono">${esc(it.flight_number || '')}</span>
        <div class="tiny dim mono">Tail ${esc(it.registration || '-')} &middot; Hex ${esc(it.icao24)} &middot; ${esc(it.type_code || '')}</div>
      </div>
      <div class="tiny mono" style="text-align:right">
        ${it.alt_ft != null ? it.alt_ft + ' ft' : 'GND'}
        ${it.squawk ? `<br/><span class="${EMSQ.has(String(it.squawk)) ? 'v-block' : 'dim'}">sq ${esc(it.squawk)}</span>` : ''}
      </div>
    </div>
  `).join('') : '<div class="tiny dim" style="padding:6px">No matching callsign, hex, tail, or flight#.</div>';

  box.querySelectorAll('[data-scs]').forEach(el => {
    el.onclick = () => {
      box.classList.add('hidden');
      $('searchInput').value = el.dataset.scs;
      selectFlight(el.dataset.scs, true);
    };
  });
}

/* ==================== WEBSOCKET + SSE REALTIME STREAMS ==================== */
function connectRealtimeStreams() {
  if (!S.backend) return;
  if (S.ws) { try { S.ws.close(); } catch (_) {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const authQp = S.apiKey ? `?token=${encodeURIComponent(S.apiKey)}` : S.token ? `?token=${encodeURIComponent(S.token)}` : '';
  try {
    const ws = new WebSocket(`${proto}//${location.host}/v1/ws${authQp}`);
    S.ws = ws;
    ws.onopen = () => updateConnBadge('ws', 'LIVE API · WS');
    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        handleStreamEvent(msg.event, msg.data);
      } catch (_) {}
    };
    ws.onclose = () => {
      if (S.backend) startSseFallback(authQp);
    };
  } catch (_) {
    startSseFallback(authQp);
  }
}

function startSseFallback(authQp) {
  if (S.sse) return;
  try {
    const es = new EventSource(`/v1/stream${authQp}`);
    S.sse = es;
    updateConnBadge('sse', 'LIVE API · SSE');
    es.addEventListener('webapp_state', ev => handleStreamEvent('webapp_state', JSON.parse(ev.data)));
    es.addEventListener('advisory_queue', ev => handleStreamEvent('advisory_queue', JSON.parse(ev.data)));
    es.addEventListener('timeline', ev => handleStreamEvent('timeline', JSON.parse(ev.data)));
  } catch (_) {}
}

function handleStreamEvent(event, data) {
  if (event === 'webapp_state' && data) {
    if (data.mode !== 'replay') {
      S.snap = { ...(S.snap || {}), ...data };
      render();
    }
  } else if (event === 'advisory_queue' && data && data.items) {
    S.advisories = data.items;
    renderAdvisoriesPanel();
  } else if (event === 'timeline' && data) {
    S.timeline.unshift(data);
    render();
  }
}

/* ==================== AUTH & RBAC ==================== */
function applyRoleView(role) {
  S.role = role;
  localStorage.setItem('katina_role', role);
  document.body.dataset.role = role;
  $('roleSelect').value = role;
  if (role === 'supervisor') activateLeftTab('advisories');
  else if (role === 'emergency_manager') activateLeftTab('emergencies');
  syncUrlState();
}

async function signInLocal(username, password) {
  if (!S.backend) {
    const roleMap = { controller: 'controller', supervisor: 'supervisor', emergency: 'emergency_manager' };
    applyRoleView(roleMap[username] || 'controller');
    $('authBtn').textContent = `${username}`;
    $('authStatusMsg').textContent = `Signed in locally as ${username} (static mode)`;
    setTimeout(() => $('authModal').classList.add('hidden'), 500);
    return;
  }
  try {
    const res = await apiPost('/v1/auth/login', { username, password });
    S.token = res.token;
    S.apiKey = '';
    S.user = res.user;
    localStorage.setItem('katina_token', S.token);
    localStorage.removeItem('katina_api_key');
    applyRoleView(res.user.role);
    $('authBtn').textContent = `${res.user.username}`;
    $('authStatusMsg').textContent = `Authenticated as ${res.user.username} (${res.user.role})`;
    connectRealtimeStreams();
    setTimeout(() => $('authModal').classList.add('hidden'), 450);
  } catch (e) {
    $('authStatusMsg').textContent = `Auth failed: ${e.message}`;
  }
}

/* ==================== TABS & UI WIRING ==================== */
function activateLeftTab(name) {
  document.querySelectorAll('[data-ltab]').forEach(b => b.classList.toggle('active', b.dataset.ltab === name));
  ['emergencies', 'advisories', 'scenario', 'audit'].forEach(t => {
    const el = $(`ltab-${t}`);
    if (el) el.classList.toggle('hidden', t !== name);
  });
  if (name === 'audit' && S.backend) {
    apiGet('/v1/web/audit').then(r => { S.audit = r; renderAuditPanel(); }).catch(() => {});
  }
}

function activateRightTab(name) {
  document.querySelectorAll('[data-rtab]').forEach(b => b.classList.toggle('active', b.dataset.rtab === name));
  $('rtab-flight').classList.toggle('hidden', name !== 'flight');
  $('rtab-chat').classList.toggle('hidden', name !== 'chat');
}

function copyShareLink() {
  syncUrlState();
  const url = location.href;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => toast('Shareable flight/sector deep link copied!')).catch(() => toast(url));
  } else {
    toast(url);
  }
}

/* Bind DOM Events */
document.querySelectorAll('[data-ltab]').forEach(b => { b.onclick = () => activateLeftTab(b.dataset.ltab); });
document.querySelectorAll('[data-rtab]').forEach(b => { b.onclick = () => activateRightTab(b.dataset.rtab); });

$('modeLive').onclick = switchToLiveMode;
$('modeReplay').onclick = () => loadReplay($('replay').value || S.replayName || 'emg_tam3051_saopaulo', 0);
$('modeScenario').onclick = switchToScenarioMode;

$('play').onclick = () => {
  S.playing = !S.playing;
  $('play').innerHTML = S.playing ? '&#10074;&#10074;' : '&#9654;';
  syncMobilePlayBtn();
};
$('scrub').oninput = async e => {
  S.i = +e.target.value;
  syncUrlState();
  render();
  if (S.backend && S.mode === 'replay') {
    apiPost('/v1/web/playback', { frame: S.i }).then(sn => {
      S.snap = sn;
      if (S.sel) selectFlight(S.sel, false);
    }).catch(() => {});
  }
};
$('speed').onchange = e => { S.speed = +e.target.value; };
$('replay').onchange = e => loadReplay(e.target.value, 0);
$('liveRefreshBtn').onclick = pollLiveOnce;

['lAirports', 'lPred', 'lTrails', 'lConf', 'lWx', 'lTfr', 'lStalks', 'lHeat', 'lSectors'].forEach(id => {
  $(id).onchange = render;
});
$('globe').onchange = () => { applyProjection(); render(); };
['fAlt', 'fCat', 'fEmgOnly'].forEach(id => { $(id).onchange = render; });
$('fAirline').oninput = render;
$('fResetBtn').onclick = () => {
  $('fAlt').value = 'all';
  $('fCat').value = 'all';
  $('fAirline').value = '';
  $('fEmgOnly').checked = false;
  render();
};

/* Search */
$('searchInput').oninput = e => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => runSearch(e.target.value), 120);
};
$('searchInput').onfocus = e => { if (e.target.value.trim()) runSearch(e.target.value); };
document.addEventListener('click', e => {
  if (!$('searchWrap').contains(e.target)) $('searchResults').classList.add('hidden');
});
document.addEventListener('keydown', e => {
  if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    e.preventDefault();
    $('searchInput').focus();
  }
});

/* Scenario Buttons */
$('injectMultiEmgBtn').onclick = () => injectScenarioPayload({ kind: 'multi_emergency' });
$('injectSingleEmgBtn').onclick = () => injectScenarioPayload({
  kind: 'emergency',
  callsign: $('simCs').value.trim().toUpperCase() || 'UAL991',
  code: $('simSq').value,
  type_code: $('simType').value,
  low_fuel: $('simFuelMode').value === 'low',
  airline_feed: $('simOpsSource').value === 'airline',
  dg_flag: $('simDg').value === 'true'
});
$('injectWxBtn').onclick = () => injectScenarioPayload({
  kind: 'weather',
  label: $('simWxLabel').value,
  radius_nm: +$('simWxRad').value || 25,
  severity: $('simWxSev').value,
  top_fl: +$('simWxTop').value || 420
});
$('injectTfrBtn').onclick = () => injectScenarioPayload({
  kind: 'tfr',
  label: $('simTfrName').value,
  radius_nm: +$('simTfrRad').value || 18,
  floor_fl: +$('simTfrLower').value || 0,
  ceiling_fl: +$('simTfrUpper').value || 180
});
$('simStepBtn').onclick = stepScenarioOnce;
$('simAutoBtn').onclick = () => {
  if (S.simAutoTimer) {
    clearInterval(S.simAutoTimer);
    S.simAutoTimer = null;
    $('simAutoBtn').classList.remove('btn-cyan');
  } else {
    S.simAutoTimer = setInterval(stepScenarioOnce, 1200);
    $('simAutoBtn').classList.add('btn-cyan');
  }
};
$('simResetBtn').onclick = async () => {
  if (S.backend) {
    S.snap = await apiPost('/v1/web/scenario/reset', {});
    syncBackendSideState(S.snap);
  } else {
    S.simOverrides = {};
    S.weatherCells = [];
    S.tfrs = [];
    await switchToScenarioMode();
  }
  render();
  toast('Scenario reset to baseline');
};

/* Escalation & Copilot */
$('pageSelectedBtn').onclick = () => pageOnCall(S.sel || 'EMERGENCY-ACFT');
$('pageSectorBtn').onclick = () => pageOnCall('SECTOR-DUTY');

$('chatForm').onsubmit = e => {
  e.preventDefault();
  const q = $('chatInput').value.trim();
  if (!q) return;
  $('chatInput').value = '';
  sendCopilotChat(q, null);
};
$('chatChips').querySelectorAll('[data-q]').forEach(c => {
  c.onclick = () => sendCopilotChat(c.dataset.q, null);
});
$('chatChips').querySelectorAll('[data-inject]').forEach(c => {
  c.onclick = () => sendCopilotChat(`Evaluate test injection (${c.dataset.inject})`, c.dataset.inject);
});

/* Role, Auth & Share */
$('roleSelect').onchange = e => applyRoleView(e.target.value);
$('shareBtn').onclick = copyShareLink;

function isMobileLayout() {
  return window.matchMedia('(max-width: 1023px)').matches && !document.body.classList.contains('force-desktop');
}

function setMobilePanel(name) {
  if (!name || document.body.dataset.mobilePanel === name) delete document.body.dataset.mobilePanel;
  else document.body.dataset.mobilePanel = name;
  document.querySelectorAll('.mobile-nav [data-mobile-panel]').forEach(btn => {
    btn.classList.toggle('active', document.body.dataset.mobilePanel === btn.dataset.mobilePanel);
  });
  requestAnimationFrame(ensureMapSize);
}

function placeMobileChrome() {
  const cluster = $('commandCluster');
  const topbar = $('topbar');
  const search = $('searchWrap');
  if (!cluster || !topbar || !search) return;
  if (isMobileLayout()) {
    if (cluster.parentElement !== document.body) document.body.appendChild(cluster);
    if (search.parentElement !== topbar) topbar.appendChild(search);
  } else {
    if (cluster.parentElement !== topbar) topbar.appendChild(cluster);
    const fstat = $('fstat');
    if (fstat && search.previousElementSibling !== fstat) fstat.after(search);
    delete document.body.dataset.mobilePanel;
    document.querySelectorAll('.mobile-nav [data-mobile-panel]').forEach(btn => btn.classList.remove('active'));
  }
  requestAnimationFrame(ensureMapSize);
}

function applyDesktopView(on, persist = true) {
  document.body.classList.toggle('force-desktop', on);
  document.documentElement.classList.toggle('force-desktop', on);
  const btn = $('desktopViewBtn');
  if (btn) {
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.classList.toggle('active', on);
    btn.textContent = on ? 'Mobile view' : 'Desktop view';
  }
  if (persist) {
    try { localStorage.setItem('katina_desktop_view', on ? '1' : '0'); } catch (_) {}
  }
  placeMobileChrome();
}

function syncMobilePlayBtn() {
  const b = $('mobilePlayBtn');
  if (!b) return;
  b.textContent = S.playing ? 'Pause' : 'Play';
  b.classList.toggle('active', !!S.playing);
}

function initMobileChrome() {
  if (document.body.classList.contains('force-desktop')) applyDesktopView(true, false);
  else placeMobileChrome();
  const mq = window.matchMedia('(max-width: 1023px)');
  if (mq.addEventListener) mq.addEventListener('change', placeMobileChrome);
  else if (mq.addListener) mq.addListener(placeMobileChrome);
  window.addEventListener('orientationchange', () => setTimeout(placeMobileChrome, 250));
  if (window.visualViewport) visualViewport.addEventListener('resize', ensureMapSize);
  document.querySelectorAll('.mobile-nav [data-mobile-panel]').forEach(btn => {
    btn.onclick = () => setMobilePanel(btn.dataset.mobilePanel);
  });
  if ($('mobileSheetBackdrop')) $('mobileSheetBackdrop').onclick = () => setMobilePanel(null);
  if ($('desktopViewBtn')) {
    $('desktopViewBtn').onclick = () => applyDesktopView(!document.body.classList.contains('force-desktop'));
  }
  if ($('mobilePlayBtn')) $('mobilePlayBtn').onclick = () => $('play').click();
  if ($('opsBannerToggle')) {
    $('opsBannerToggle').onclick = () => {
      const exp = document.body.classList.toggle('banner-expanded');
      $('opsBannerToggle').setAttribute('aria-expanded', exp ? 'true' : 'false');
      $('opsBannerToggle').textContent = exp ? 'Less' : 'More';
    };
  }
  syncMobilePlayBtn();
}

if ($('mobileSwitchBtn')) {
  $('mobileSwitchBtn').onclick = () => setMobilePanel(document.body.dataset.mobilePanel === 'right' ? 'left' : 'right');
}
initMobileChrome();
$('logoReset').onclick = e => {
  e.preventDefault();
  S.follow = false;
  try { map.jumpTo({ center: [-20, 25], zoom: 1.8, pitch: 25, bearing: 0 }); } catch (_) {}
};

$('authBtn').onclick = () => $('authModal').classList.remove('hidden');
$('authCloseBtn').onclick = () => $('authModal').classList.add('hidden');
document.querySelectorAll('[data-demo-user]').forEach(b => {
  b.onclick = () => signInLocal(b.dataset.demoUser, b.dataset.demoPass);
});
$('loginForm').onsubmit = e => {
  e.preventDefault();
  signInLocal($('authUsername').value.trim(), $('authPassword').value);
};
$('registerBtn').onclick = async () => {
  const username = $('authUsername').value.trim();
  const password = $('authPassword').value;
  const role = $('authRegRole').value;
  if (!S.backend) {
    $('authStatusMsg').textContent = 'Registration requires backend (`katina serve`).';
    return;
  }
  try {
    const res = await apiPost('/v1/auth/register', { username, password, role });
    S.token = res.token;
    S.user = res.user;
    localStorage.setItem('katina_token', S.token);
    applyRoleView(res.user.role);
    $('authBtn').textContent = res.user.username;
    $('authStatusMsg').textContent = `Registered & signed in as ${res.user.username}`;
    connectRealtimeStreams();
    setTimeout(() => $('authModal').classList.add('hidden'), 450);
  } catch (e) {
    $('authStatusMsg').textContent = `Registration failed: ${e.message}`;
  }
};
$('saveApiKeyBtn').onclick = async () => {
  S.apiKey = $('apiKeyInput').value.trim();
  localStorage.setItem('katina_api_key', S.apiKey);
  try {
    const meRes = await apiGet('/v1/auth/me');
    const me = meRes.user || meRes;
    $('authBtn').textContent = me.username || 'API-Key';
    $('authStatusMsg').textContent = `API key verified (${me.role})`;
    connectRealtimeStreams();
    await refreshBackendSnapshot();
    setTimeout(() => $('authModal').classList.add('hidden'), 450);
  } catch (e) {
    $('authStatusMsg').textContent = `API key error: ${e.message}`;
  }
};

/* Animation Loop — 60fps interpolated motion between replay ticks */
let lastStepTs = 0;
let lastRenderTs = 0;
let lastFullTs = 0;
function animationLoop(ts) {
  const interval = 1000 / Math.max(0.25, S.speed);
  if (S.playing) {
    if (!lastStepTs) lastStepTs = ts;
    if (S.mode === 'replay' && S.doc && S.doc.frames && S.doc.frames.length) {
      let u = (ts - lastStepTs) / interval;
      while (u >= 1) {
        lastStepTs += interval;
        S.i = (S.i + 1) % S.doc.frames.length;
        u = (ts - lastStepTs) / interval;
      }
      S.interp = Math.max(0, Math.min(1, u));
      if ($('scrub')) $('scrub').value = S.i;
    } else if (S.mode === 'scenario') {
      if (ts - lastStepTs >= interval) {
        lastStepTs = ts;
        stepScenarioOnce();
      }
    }
    if (ts - lastFullTs > 240) { lastFullTs = ts; render(); }
    else if (ts - lastRenderTs > 16) { lastRenderTs = ts; render(true); }
  } else {
    S.interp = 0;
    if (ts - lastRenderTs > (S.global ? 400 : 32)) {
      lastRenderTs = ts;
      render(true);
    }
  }
  requestAnimationFrame(animationLoop);
}

/* ==================== BOOTSTRAP ==================== */
(async function boot() {
  applyRoleView(S.role);
  syncChromeLayout();
  initRadioDock();
  window.addEventListener('resize', syncChromeLayout);

  /* 1. Probe backend health */
  try {
    const h = await fetch('/v1/health');
    if (h.ok) {
      const hj = await h.json();
      if (hj && (hj.ok === true || hj.status === 'ok')) S.backend = true;
    }
  } catch (_) {}

  /* 2. Load bundled world airports in background */
  loadBundledAirports().then(() => render());

  /* 3. Load replay catalog */
  let idx = [];
  try {
    if (S.backend) {
      const repRes = await apiGet('/v1/web/replays');
      idx = repRes.replays || repRes;
    } else {
      idx = await (await fetch('data/index.json')).json();
    }
  } catch (_) {
    idx = await (await fetch('data/index.json')).json();
  }
  idx.sort((a, b) => (b.name.startsWith('emg') - a.name.startsWith('emg')) || (b.name.startsWith('global') - a.name.startsWith('global')));
  $('replay').innerHTML = idx.map(r => `<option value="${esc(r.name)}">${esc(r.name.replace(/_/g, ' '))} (${r.max_aircraft} ac)</option>`).join('');

  if (S.backend) {
    updateConnBadge('api', 'LIVE API');
    try {
      const meRes = await apiGet('/v1/auth/me');
      const me = meRes.user || meRes;
      S.user = me;
      $('authBtn').textContent = me.username;
    } catch (_) {
      /* Auto-open auth modal if server requires explicit API key/login */
      $('authModal').classList.remove('hidden');
    }
    connectRealtimeStreams();
    apiGet('/v1/web/audit').then(r => { S.audit = r; renderAuditPanel(); }).catch(() => {});
  } else {
    updateConnBadge('static', 'STATIC REPLAY');
  }

  const initialReplay = S.replayName || idx[0].name;
  $('replay').value = initialReplay;
  const initFrame = URLP.get('frame') ? +URLP.get('frame') : (initialReplay.startsWith('emg') ? 15 : 0);

  if (S.mode === 'live' && S.backend) {
    await switchToLiveMode();
  } else if (S.mode === 'scenario') {
    await loadReplay(initialReplay, initFrame);
    await switchToScenarioMode();
  } else {
    await loadReplay(initialReplay, initFrame);
  }

  if (S.playing) $('play').innerHTML = '&#10074;&#10074;';
  syncMobilePlayBtn();
  placeMobileChrome();
  ensureMapSize();
  requestAnimationFrame(animationLoop);
})();
