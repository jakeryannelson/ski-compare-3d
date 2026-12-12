// Pages: home (US map + list), one resort in 3D, and compare (2 or 3 side by side).
import * as ml from '../vendor/maplibre-gl.mjs';
import { $, el, fmt, compass, store, isImperial, setImperial, onUnits, fetchJson, MISSING } from './util.js';
import { getWeather, onWeather, refreshWeather, startAutoRefresh, freshSnow, REFRESH_MS } from './weather.js';
import { ResortView, DIFF, COVER, LIFT_LABEL, loadResortData } from './resortview.js';
import { GOOD_CM, THIN_CM, snowProfile, runCoverage } from './snowmodel.js';

const PASS = { ikon: 'Ikon', epic: 'Epic' };
const STATE_NAMES = { CO: 'Colorado' };
let RESORTS = [];
const byId = (id) => RESORTS.find((r) => r.id === id);
const app = $('#app');
let page = null;

// ------------------------------------------------------------ small parts
const passTag = (r) => el('span', { class: `tag tag-${r.pass}` }, PASS[r.pass] || r.pass);
const host = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
};
function officialLink(r, cls = 'official') {
  if (!r.conditions || !r.conditions.startsWith('https://')) return null;
  return el('a', { class: cls, href: r.conditions, target: '_blank', rel: 'noopener' }, `Official conditions at ${host(r.conditions)} ↗`);
}
function unitToggle() {
  const b = el('button', { class: 'chipbtn', type: 'button', 'aria-label': 'Switch units', onclick: () => setImperial(!isImperial()) });
  const paint = () => { b.textContent = isImperial() ? '°F · in' : '°C · cm'; };
  paint();
  onUnits(paint);
  return b;
}
function updatedText(ws) {
  const list = ws.filter(Boolean);
  if (!list.length) return 'Loading weather\u2026';
  const newest = Math.max(...list.map((w) => w.lastTriedAt || w.fetchedAt));
  if (!list.some((w) => w.source)) return `Weather unavailable \u00b7 tried ${fmt.time(newest)} \u00b7 next try ${fmt.time(newest + REFRESH_MS)}`;
  const good = Math.max(...list.filter((w) => w.source).map((w) => w.fetchedAt));
  return `Weather updated ${fmt.time(good)} \u00b7 next check ${fmt.time(newest + REFRESH_MS)}`;
}
function sourceNote(w) {
  if (!w) return 'Waiting for weather…';
  if (w.staleError) return `Could not refresh (${w.staleError}). Showing the last reading from ${fmt.dateTime(w.fetchedAt)}.`;
  if (w.source === 'open-meteo') return `Open-Meteo, model time ${fmt.dateTime(w.dataTime)}`;
  if (w.source === 'nws') return `National Weather Service forecast grid (Open-Meteo unavailable: ${w.error}). Snow depth and past snowfall are not in this source.`;
  return `Weather is unavailable right now (${w.error || 'no response'}). Nothing is shown rather than guessed.`;
}
function freezingNote(r, w) {
  const f = w && w.summit.freezingM;
  if (f == null) return '';
  if (f < r.base.elev) return 'below the base';
  if (f > r.summit.elev) return 'above the summit';
  return 'between base and summit';
}
function depthBest(w) {
  if (!w) return { cm: null, note: '' };
  if (w.snotel && w.snotel.depthCm != null) return { cm: w.snotel.depthCm, note: 'SNOTEL' };
  if (w.summit.depthCm != null) return { cm: w.summit.depthCm, note: 'model' };
  return { cm: w.base.depthCm, note: w.base.depthCm != null ? 'model' : '' };
}

// ------------------------------------------------------------- about sheet
function aboutSheet() {
  const close = () => dlg.remove();
  const dlg = el('div', { class: 'sheet-wrap', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'About the data', onclick: (e) => { if (e.target === dlg) close(); } },
    el('section', { class: 'sheet' },
      el('button', { class: 'iconbtn sheet-x', type: 'button', 'aria-label': 'Close', onclick: close }, '×'),
      el('h2', null, 'Where the data comes from'),
      el('dl', { class: 'srcs' },
        el('dt', null, 'Runs, lifts, names, difficulty'),
        el('dd', null, 'OpenStreetMap piste and aerialway data, © OpenStreetMap contributors (ODbL), fetched through the Overpass API and refreshed weekly. Names and ratings are shown exactly as mapped. A run with no name in OpenStreetMap is drawn without a label.'),
        el('dt', null, 'Terrain'),
        el('dd', null, 'AWS Terrain Tiles (Mapzen terrarium elevation; USGS 3DEP and other public sources). Shown at true scale, no vertical exaggeration. Base and summit are the lowest and highest lift stations in the data.'),
        el('dt', null, 'Weather'),
        el('dd', null, 'Open-Meteo forecast API (CC BY 4.0): temperature, wind, visibility, freezing level, modelled snow depth and snowfall. If it is unavailable the National Weather Service API (api.weather.gov) fills in temperature, wind, visibility and snow level. Refreshed every 15 minutes while the page is open.'),
        el('dt', null, 'Measured snow depth'),
        el('dd', null, 'USDA NRCS SNOTEL: the nearest automated station, with its distance and elevation shown. It is a single point, often not on the ski area itself.'),
        el('dt', null, 'Fresh snow'),
        el('dd', null, 'When a SNOTEL station is within 10 km, fresh snow is measured: the station\u2019s depth is sampled every 6 hours and the rises are added up over 24 hours, 72 hours and 7 days. Snow settles, so this reads a little low. With no station close enough, the number is Open-Meteo\u2019s modelled snowfall at the summit and is tagged \u201cmodel\u201d. Models can miss a storm by a wide margin, so check the resort\u2019s report.'),
        el('dt', null, 'Coverage estimate (good / thin / bare)'),
        el('dd', null, `This app's own estimate, not a resort report. Depth starts from the SNOTEL reading (if a station is within 10 km) or the Open-Meteo model, is scaled with elevation using the model's base-to-summit difference, then reduced on steep south-facing slopes, more so after thaw hours in the last 72 hours. A run is judged at its lower third: good at ${fmt.snow(GOOD_CM)} or more, thin from ${fmt.snow(THIN_CM)}, bare below. Snowmaking and grooming are not modelled, so groomed runs are often better than this says. The white and bare areas on the 3D surface use the same estimate.`),
        el('dt', null, 'Map engine and type'),
        el('dd', null, 'MapLibre GL JS (BSD-3-Clause). Noto Sans (SIL Open Font License). State outlines from the US Census via us-atlas.'),
      ),
      el('p', { class: 'fine' }, 'Not affiliated with Ikon Pass, Epic Pass, or any resort. Always check the resort’s own report before you go.'),
    ));
  document.body.append(dlg);
  dlg.querySelector('.sheet-x').focus();
}
const credits = () => el('footer', { class: 'credits' },
  'Runs and lifts © ', el('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap'), ' contributors · Terrain: ',
  el('a', { href: 'https://registry.opendata.aws/terrain-tiles/', target: '_blank', rel: 'noopener' }, 'AWS Terrain Tiles'), ' · Weather: ',
  el('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener' }, 'Open-Meteo'), ', ',
  el('a', { href: 'https://www.weather.gov/documentation/services-web-api', target: '_blank', rel: 'noopener' }, 'NWS'), ' · Snow depth: ',
  el('a', { href: 'https://www.nrcs.usda.gov/wps/portal/wcc/home/', target: '_blank', rel: 'noopener' }, 'USDA SNOTEL'), ' · ',
  el('a', { href: 'https://maplibre.org/', target: '_blank', rel: 'noopener' }, 'MapLibre'), ' · ',
  el('button', { class: 'linkbtn', type: 'button', onclick: aboutSheet }, 'About the data'));

// ----------------------------------------------------------- weather block
function statBox(label, value, sub) {
  return el('div', { class: 'stat' }, el('span', { class: 'stat-l' }, label), el('b', { class: 'stat-v' }, value), sub ? el('span', { class: 'stat-s' }, sub) : null);
}
function weatherBlock(r, w) {
  const b = w ? w.base : null;
  const s = w ? w.summit : null;
  const sn = w ? w.snotel : null;
  const wrap = el('div', { class: 'wx' });
  // snow depth
  const depth = el('div', { class: 'wx-sec' }, el('h3', null, 'Snow depth'));
  if (sn && sn.depthCm != null) {
    depth.append(el('div', { class: 'stats' },
      statBox('Measured', fmt.snow(sn.depthCm), `${sn.name} SNOTEL · ${fmt.elev(sn.elevM)} · ${fmt.dist(sn.km * 1000)} away · ${sn.hourly ? fmt.dateTime(sn.at) : fmt.day(sn.date)}`),
      statBox('Model, summit', fmt.snow(s.depthCm), `Open-Meteo · base ${fmt.snow(b.depthCm)}`)));
  } else {
    depth.append(el('div', { class: 'stats' },
      statBox('Model, summit', fmt.snow(s && s.depthCm), 'Open-Meteo'),
      statBox('Model, base', fmt.snow(b && b.depthCm), 'Open-Meteo')));
    if (r.snotel) depth.append(el('p', { class: 'fine' }, `No recent reading from ${r.snotel.name} SNOTEL${w && w.snotelError ? ` (${w.snotelError})` : ''}.`));
    else depth.append(el('p', { class: 'fine' }, 'No SNOTEL station within 15 km.'));
  }
  // new snow: measured SNOTEL depth gain where a station is close, else the model
  const fresh = ['snow24', 'snow72', 'snow168'].map((k) => freshSnow(w, k));
  const measured = fresh.filter((x) => x.src === 'snotel').length;
  const freshBox = (label, k, x) => statBox(label, fmt.snow(x.cm), x.src === 'snotel'
    ? `measured \u00b7 model ${fmt.snow(s && s[k])}`
    : x.src === 'model' ? `model, summit \u00b7 base ${fmt.snow(b && b[k])}` : '');
  const fall = el('div', { class: 'wx-sec' }, el('h3', null, 'New snow ', el('i', null, measured === 3 ? 'measured' : measured ? 'measured + modelled' : 'modelled')),
    el('div', { class: 'stats three' }, freshBox('24 hours', 'snow24', fresh[0]), freshBox('72 hours', 'snow72', fresh[1]), freshBox('7 days', 'snow168', fresh[2])),
    el('p', { class: 'fine' }, measured
      ? `Measured = rise in snow depth at ${sn.name} SNOTEL, ${fmt.dist(sn.km * 1000)} from the lifts. Settling makes it read a little low. The model figure is Open-Meteo at the summit.`
      : 'Open-Meteo\u2019s modelled snowfall at the summit. No SNOTEL station close enough to measure it, so treat it as rough.'));
  const nws = w && w.source === 'nws';
  const where = (pt, lift) => (nws && pt && pt.gridElev != null ? `NWS grid cell, ${fmt.elev(pt.gridElev)}` : fmt.elev(lift));
  const now = el('div', { class: 'wx-sec' }, el('h3', null, 'Right now'),
    el('div', { class: 'stats' },
      statBox('Base temp', fmt.temp(b && b.tempC), where(b, r.base.elev)),
      statBox('Summit temp', fmt.temp(s && s.tempC), where(s, r.summit.elev)),
      statBox('Wind, summit', s && s.windKmh != null ? `${fmt.speed(s.windKmh)} ${compass(s.windDir)}` : MISSING, s && s.gustKmh != null ? `from ${fmt.deg(s.windDir)} \u00b7 gusts ${fmt.speed(s.gustKmh)}` : (s && s.windDir != null ? `from ${fmt.deg(s.windDir)}` : '')),
      statBox('Visibility', fmt.vis(s && s.visM), 'at the summit'),
      statBox(nws ? 'Snow level' : 'Freezing level', fmt.elev(s && s.freezingM), freezingNote(r, w))));
  wrap.append(depth, fall, now, el('p', { class: 'fine src' }, sourceNote(w)));
  return wrap;
}
function coverageBlock(r, counts, profile) {
  const sec = el('div', { class: 'wx-sec cover' }, el('h3', null, 'Run coverage ', el('i', null, 'estimate')));
  if (counts && profile && profile.ok) {
    const total = counts.good + counts.thin + counts.bare;
    const bar = el('div', { class: 'coverbar', role: 'img', 'aria-label': `Estimated ${counts.good} good, ${counts.thin} thin, ${counts.bare} bare` });
    for (const k of ['good', 'thin', 'bare']) if (counts[k]) bar.append(el('span', { style: `flex:${counts[k]};background:${COVER[k].color}` }));
    sec.append(bar, el('div', { class: 'coverkey' },
      ...['good', 'thin', 'bare'].map((k) => el('span', null, el('i', { style: `background:${COVER[k].color}` }), `${COVER[k].label} ${counts[k]}`)),
      el('span', { class: 'mut' }, `of ${total} mapped segments`)));
    sec.append(el('p', { class: 'fine' }, `Depth anchored to ${profile.anchor === 'snotel' ? 'the SNOTEL reading' : 'the Open-Meteo model'}, adjusted for elevation, slope aspect and the last 72 hours of temperatures.`));
  } else {
    sec.append(el('p', { class: 'fine' }, counts ? `No estimate: ${(profile && profile.why) || 'no snow depth data right now'}.` : 'Loading trail data…'));
  }
  sec.append(el('p', { class: 'warn' }, 'This is an estimate, not the resort’s official report. Snowmaking and grooming are not included.'));
  const link = officialLink(r);
  if (link) sec.append(link);
  sec.append(el('button', { class: 'linkbtn', type: 'button', onclick: aboutSheet }, 'How this is estimated'));
  return sec;
}

// ==================================================================== HOME
function homePage() {
  const f = { pass: 'all', st: 'all', sort: 'snow24', ...(store.get('home-filters') || {}) };
  const picked = new Set((store.get('compare-pick') || []).filter(byId));
  const states = [...new Set(RESORTS.map((r) => r.state))].sort();
  if (!states.includes(f.st)) f.st = 'all';
  let map = null;
  let markers = [];
  const list = el('div', { class: 'cards' });
  const upd = el('p', { class: 'upd', role: 'status' });
  const compareBtn = el('button', { class: 'cta', type: 'button', onclick: () => { location.hash = `#compare/${[...picked].join(',')}`; } });

  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Filter by pass' },
    ...[['all', 'All passes'], ['ikon', 'Ikon'], ['epic', 'Epic']].map(([k, t]) => el('button', { type: 'button', dataset: { k }, onclick: () => { f.pass = k; save(); } }, t)));
  const stSel = el('select', { 'aria-label': 'Filter by state', onchange: (e) => { f.st = e.target.value; save(); } },
    el('option', { value: 'all' }, 'All states'), ...states.map((s) => el('option', { value: s }, STATE_NAMES[s] || s)));
  const sortSel = el('select', { 'aria-label': 'Sort', onchange: (e) => { f.sort = e.target.value; save(); } },
    ...[['snow24', 'Fresh snow, 24 h'], ['snow72', 'Fresh snow, 72 h'], ['snow168', 'Fresh snow, 7 days'], ['depth', 'Snow depth'], ['name', 'Name']].map(([k, t]) => el('option', { value: k }, t)));
  function save() { store.set('home-filters', f); render(); fit(); }

  const visible = () => RESORTS.filter((r) => (f.pass === 'all' || r.pass === f.pass) && (f.st === 'all' || r.state === f.st));
  function sorted() {
    const rs = visible();
    const val = (r) => {
      const w = getWeather(r.id);
      if (f.sort === 'depth') return depthBest(w).cm;
      return freshSnow(w, f.sort).cm;
    };
    if (f.sort === 'name') return rs.sort((a, b) => a.name.localeCompare(b.name));
    return rs.map((r) => [r, val(r)]).sort((a, b) => (b[1] == null ? -1 : b[1]) - (a[1] == null ? -1 : a[1]) || a[0].name.localeCompare(b[0].name)).map((x) => x[0]);
  }

  function card(r) {
    const w = getWeather(r.id);
    const s = w ? w.summit : null;
    const d = depthBest(w);
    const f24 = freshSnow(w, 'snow24');
    const open = () => { location.hash = `#r/${r.id}`; };
    const cb = el('input', { type: 'checkbox', onchange: (e) => {
      if (e.target.checked) {
        if (picked.size >= 3) { e.target.checked = false; return; }
        picked.add(r.id);
      } else picked.delete(r.id);
      store.set('compare-pick', [...picked]);
      paintCompare();
    } });
    cb.checked = picked.has(r.id);
    return el('article', { class: 'card' },
      el('button', { class: 'card-main', type: 'button', onclick: open, 'aria-label': `Open ${r.name} in 3D` },
        el('span', { class: 'card-head' }, el('strong', null, r.name), passTag(r), el('span', { class: 'st' }, r.state)),
        el('span', { class: 'card-snow' }, el('b', null, fmt.snowNum(f24.cm)), el('i', null, `${fmt.snowUnit()} · 24 h`), f24.src ? el('em', { class: `srctag src-${f24.src}` }, f24.src === 'snotel' ? 'measured' : 'model') : null),
        el('span', { class: 'card-row' },
          el('span', null, el('i', null, '72 h'), fmt.snow(freshSnow(w, 'snow72').cm)),
          el('span', null, el('i', null, '7 days'), fmt.snow(freshSnow(w, 'snow168').cm)),
          el('span', null, el('i', null, `Depth${d.note ? ` (${d.note})` : ''}`), fmt.snow(d.cm)),
          el('span', null, el('i', null, 'Summit'), fmt.temp(s && s.tempC)))),
      el('label', { class: 'pick' }, cb, 'Compare'));
  }

  function paintCompare() {
    const n = picked.size;
    compareBtn.parentElement.hidden = n === 0;
    compareBtn.disabled = n < 2;
    compareBtn.textContent = n < 2 ? `Pick ${2 - n} more to compare` : `Compare ${n} mountains`;
  }

  function render() {
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === f.pass)));
    stSel.value = f.st;
    sortSel.value = f.sort;
    const rs = sorted();
    list.replaceChildren(...rs.map(card));
    if (!rs.length) list.append(el('p', { class: 'fine' }, 'No mountains match these filters yet.'));
    upd.textContent = updatedText(RESORTS.map((r) => getWeather(r.id)));
    paintCompare();
    paintMarkers();
  }

  function paintMarkers() {
    if (!map) return;
    markers.forEach((m) => m.remove());
    markers = visible().map((r) => {
      const w = getWeather(r.id);
      const n = freshSnow(w, 'snow24').cm;
      const e = el('button', { class: `pin pin-${r.pass}`, type: 'button', 'aria-label': `${r.name}, ${PASS[r.pass]} pass. Open in 3D`, onclick: () => { location.hash = `#r/${r.id}`; } },
        el('span', { class: 'pin-dot' }), el('span', { class: 'pin-l' }, r.name, n != null ? el('b', null, ` ${fmt.snowNum(n)}${isImperial() ? '\u2033' : ' cm'}`) : null));
      const m = new ml.Marker({ element: e, anchor: 'center' }).setLngLat(r.summit.at).addTo(map);
      m.snow = n == null ? -1 : n;
      return m;
    });
    placeLabels();
  }
  // keep pin labels from sitting on top of each other: try right, left, above, below
  function placeLabels() {
    if (!map) return;
    const placed = [];
        const items = markers.map((m) => ({ m, p: map.project(m.getLngLat()), l: m.getElement().querySelector('.pin-l') }));
    items.forEach((it) => placed.push({ x: it.p.x - 9, y: it.p.y - 9, w: 18, h: 18 }));
    const overlap = (a) => placed.reduce((sum, b) => sum + Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), 0);
    const W = mapEl.clientWidth;
    for (const it of [...items].sort((a, b) => b.m.snow - a.m.snow)) {
      const w = it.l.offsetWidth || 90;
      const h = it.l.offsetHeight || 22;
      const opts = { right: { x: it.p.x + 12, y: it.p.y - h / 2 }, left: { x: it.p.x - 12 - w, y: it.p.y - h / 2 }, top: { x: it.p.x - w / 2, y: it.p.y - 12 - h }, bottom: { x: it.p.x - w / 2, y: it.p.y + 12 } };
      let side = 'right';
      let bestScore = Infinity;
      for (const k of Object.keys(opts)) {
        const o = opts[k];
        const off = Math.max(0, -o.x) + Math.max(0, o.x + w - W) + Math.max(0, -o.y) + Math.max(0, o.y + h - mapEl.clientHeight); // keep labels on screen
        const score = overlap({ ...o, w, h }) + off * h;
        if (score < bestScore) { bestScore = score; side = k; }
      }
      it.m.getElement().dataset.side = side;
      placed.push({ ...opts[side], w, h });
    }
  }
  function fit() {
    if (!map) return;
    const rs = visible();
    if (!rs.length) return;
    const b = new ml.LngLatBounds();
    rs.forEach((r) => b.extend(r.summit.at));
    const small = mapEl.clientWidth < 600;
    map.fitBounds(b, { padding: small ? { top: 50, bottom: 50, left: 70, right: 90 } : { top: 80, bottom: 80, left: 110, right: 140 }, maxZoom: small ? 7.4 : 6.6, duration: 600 });
  }

  const mapEl = el('div', { class: 'usmap', 'aria-label': 'Map of resorts' });
  const root = el('div', { class: 'home' },
    el('header', { class: 'hbar' },
      el('div', { class: 'brand' }, el('h1', null, 'Ski Compare 3D'), el('p', null, 'Ikon and Epic mountains in 3D, with live weather')),
      el('div', { class: 'hbar-r' }, unitToggle(), el('button', { class: 'chipbtn wide-only', type: 'button', onclick: aboutSheet }, 'About the data'))),
    el('div', { class: 'home-body' },
      el('div', { class: 'mapwrap' }, mapEl),
      el('aside', { class: 'side' },
        el('div', { class: 'filters' }, seg, el('div', { class: 'selrow' }, stSel, sortSel)),
        el('p', { class: 'rollout' }, `${RESORTS.length} Colorado mountains so far. The rest of the Ikon and Epic US list is being added next.`),
        list,
        el('p', { class: 'fine' }, '“Measured” fresh snow is the rise in snow depth at the nearest SNOTEL station (within 10 km). “Model” is Open-Meteo’s estimate at the summit, used when no station is close. Neither is the resort’s own count.'),
        upd,
        el('div', { class: 'cmpbar' }, compareBtn))),
    credits());
  app.append(root);

  try {
    map = new ml.Map({
      container: mapEl, attributionControl: false, center: [-98.5, 39.5], zoom: 3, minZoom: 2.4, maxZoom: 9, dragRotate: false, pitchWithRotate: false,
      style: { version: 8, glyphs: new URL('fonts/{fontstack}/{range}.pbf', document.baseURI).href.replace(/%7B/g, '{').replace(/%7D/g, '}'),
        sources: { states: { type: 'geojson', data: 'data/us-states.json' } },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#d6e0ea' } },
          { id: 'st-fill', type: 'fill', source: 'states', paint: { 'fill-color': '#f7f9fb' } },
          { id: 'st-line', type: 'line', source: 'states', paint: { 'line-color': '#aebccb', 'line-width': 0.8 } },
          { id: 'st-name', type: 'symbol', source: 'states', minzoom: 3.2, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 7, 15], 'text-transform': 'uppercase', 'text-letter-spacing': 0.12, 'text-max-width': 7 }, paint: { 'text-color': '#93a3b5' } },
        ] },
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new ml.NavigationControl({ showCompass: false }), 'bottom-left');
    map.once('load', () => { paintMarkers(); fit(); });
    map.on('moveend', placeLabels);
  } catch {
    mapEl.textContent = 'The map needs WebGL, which this browser has switched off. The list still works.';
    mapEl.classList.add('nomap');
  }
  render();
  return {
    resorts: () => RESORTS,
    onWeather: render,
    onUnits: render,
    destroy() { markers.forEach((m) => m.remove()); if (map) map.remove(); },
  };
}

// ================================================================== RESORT
function infoCard(info, onClose) {
  if (!info) return null;
  const rows = [];
  const add = (k, v) => { if (v != null && v !== '' && v !== MISSING) rows.push(el('div', null, el('dt', null, k), el('dd', null, v))); };
  let title;
  let tag;
  if (info.kind === 'lift') {
    title = info.name || 'Lift with no name in OpenStreetMap';
    tag = el('span', { class: 'dtag lift' }, LIFT_LABEL[info.type] || info.type);
    add('Bottom', fmt.elev(info.bot)); add('Top', fmt.elev(info.top));
    add('Vertical', info.top != null && info.bot != null ? fmt.vert(info.top - info.bot) : null);
    add('Length', fmt.dist(info.len));
    add('Seats per chair', info.occ);
  } else {
    title = info.name || 'Run with no name in OpenStreetMap';
    const d = DIFF[info.dc];
    tag = el('span', { class: `dtag d-${d.key}` }, d.label);
    add('Top', fmt.elev(info.top)); add('Bottom', fmt.elev(info.bot));
    add('Vertical', info.top != null && info.bot != null ? fmt.vert(info.top - info.bot) : null);
    if (info.len) add('Length', fmt.dist(info.len));
    add('Faces', info.aspect != null ? compass(info.aspect) : null);
    add('Avg. slope', info.slope != null ? `${Math.round(info.slope)}°` : null);
    const flags = [info.park && 'terrain park', info.glade && 'gladed', info.snowmaking && 'snowmaking', info.grooming && `grooming: ${info.grooming}`].filter(Boolean);
    if (flags.length) add('Tagged', flags.join(', '));
  }
  const c = el('div', { class: 'info', role: 'status' },
    el('button', { class: 'iconbtn info-x', type: 'button', 'aria-label': 'Close', onclick: onClose }, '×'),
    el('div', { class: 'info-h' }, el('strong', null, title), tag),
    el('dl', null, ...rows));
  if (info.kind !== 'lift') {
    c.append(info.cov
      ? el('p', { class: 'info-cov' }, el('i', { style: `background:${COVER[info.cov.level].color}` }), `Coverage estimate: ${COVER[info.cov.level].label.toLowerCase()} (about ${fmt.snow(info.cov.cm)} effective depth). Not the resort’s report.`)
      : el('p', { class: 'info-cov' }, 'Coverage estimate: no snow depth data right now.'));
  }
  return c;
}

function runsTab(view, onPick) {
  const wrap = el('div', { class: 'runs' });
  const q = el('input', { type: 'search', placeholder: 'Find a run or lift', 'aria-label': 'Find a run or lift', oninput: paint });
  let diff = 'all';
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by difficulty' },
    ...[['all', 'All'], [1, 'Green'], [2, 'Blue'], [3, 'Black'], [4, 'Double black'], ['lifts', 'Lifts']].map(([k, t]) =>
      el('button', { type: 'button', dataset: { k: String(k) }, onclick: () => { diff = k; paint(); } }, t)));
  const ul = el('ul', { class: 'runlist' });
  const note = el('p', { class: 'fine' });
  function paint() {
    chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === String(diff))));
    const term = q.value.trim().toLowerCase();
    const items = [];
    if (diff === 'lifts') {
      const lifts = [...view.liftIndex.values()].filter((l) => l.n && (!term || l.n.toLowerCase().includes(term))).sort((a, b) => a.n.localeCompare(b.n));
      for (const l of lifts) {
        items.push(el('li', null, el('button', { type: 'button', onclick: () => onPick(l.id, true) },
          el('i', { class: 'sw lift' }), el('span', { class: 'rn' }, l.n), el('span', { class: 'rval' }, `${LIFT_LABEL[l.t] || l.t}${l.top != null ? ` · ${fmt.vert(l.top - l.bot)}` : ''}`))));
      }
      const unnamed = [...view.liftIndex.values()].filter((l) => !l.n).length;
      note.textContent = unnamed ? `${unnamed} lift${unnamed > 1 ? 's have' : ' has'} no name in OpenStreetMap and ${unnamed > 1 ? 'are' : 'is'} drawn unlabeled.` : '';
    } else {
      const all = view.runList();
      const named = all.filter((g) => g.name && (diff === 'all' || g.dc === diff) && (!term || g.name.toLowerCase().includes(term)))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const g of named) {
        const d = DIFF[g.dc];
        items.push(el('li', null, el('button', { type: 'button', onclick: () => onPick(g.id, false) },
          el('i', { class: `sw d-${d.key}` }), el('span', { class: 'rn' }, g.name, g.park ? el('em', null, 'park') : null, g.glade ? el('em', null, 'glade') : null),
          el('span', { class: 'rval' }, g.top != null && g.bot != null ? fmt.vert(g.top - g.bot) : ''),
          g.cov ? el('span', { class: 'cv', style: `background:${COVER[g.cov].color}`, title: `Coverage estimate: ${COVER[g.cov].label}` }, COVER[g.cov].label) : null)));
      }
      const unnamed = all.filter((g) => !g.name).length;
      note.textContent = `${named.length} named run${named.length === 1 ? '' : 's'} listed.${unnamed ? ` ${unnamed} mapped segments have no name in OpenStreetMap and are drawn unlabeled.` : ''}`;
    }
    ul.replaceChildren(...items);
    if (!items.length) ul.append(el('li', { class: 'fine' }, 'Nothing matches.'));
  }
  wrap.append(q, chips, ul, note);
  paint();
  return { node: wrap, repaint: paint };
}

function layersTab(view) {
  const toggle = (key, label) => {
    const cb = el('input', { type: 'checkbox', onchange: (e) => view.setLayerGroup(key, e.target.checked) });
    cb.checked = view.vis[key];
    return el('label', { class: 'tog' }, cb, label);
  };
  const mode = el('div', { class: 'seg', role: 'group', 'aria-label': 'Color runs by' },
    ...[['difficulty', 'Difficulty'], ['coverage', 'Coverage estimate']].map(([k, t]) => el('button', { type: 'button', dataset: { k }, 'aria-pressed': String(view.mode === k), onclick: (e) => {
      view.setColorMode(k);
      mode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
      legend.replaceChildren(...legendItems());
    } }, t)));
  const legendItems = () => (view.mode === 'coverage'
    ? [...['good', 'thin', 'bare'].map((k) => el('span', null, el('i', { class: 'sw', style: `background:${COVER[k].color}` }), `${COVER[k].label} (estimate)`)), el('span', null, el('i', { class: 'sw', style: 'background:#7d8794' }), 'No estimate')]
    : [1, 2, 3, 4, 0].map((k) => el('span', null, el('i', { class: `sw d-${DIFF[k].key}` }), DIFF[k].label)));
  const legend = el('div', { class: 'legend' }, ...legendItems());
  return el('div', { class: 'layers' },
    el('h3', null, 'Color runs by'), mode, legend,
    el('div', { class: 'legend' }, el('span', null, el('i', { class: 'sw lift' }), 'Lift'), el('span', null, el('i', { class: 'sw wind' }), 'Wind direction on ridges'),
      el('span', null, el('i', { class: 'sw snowsw' }), 'Estimated snow cover'), el('span', null, el('i', { class: 'sw baresw' }), 'Estimated bare ground')),
    el('h3', null, 'Show'),
    el('div', { class: 'togs' }, toggle('runs', 'Runs'), toggle('lifts', 'Lifts'), toggle('labels', 'Names'), toggle('wind', 'Wind arrows'), toggle('fx', 'Falling snow and fog')),
    el('p', { class: 'fine' }, 'Drag to move, two fingers or right-drag to rotate and tilt, pinch or scroll to zoom. Terrain is true scale.'));
}

function viewControls(view) {
  const b = (what, label, text) => el('button', { class: 'iconbtn', type: 'button', 'aria-label': label, title: label, onclick: () => view.nudge(what) }, text);
  return el('div', { class: 'ctl' }, b('left', 'Rotate left', '↺'), b('right', 'Rotate right', '↻'), b('tilt', 'Switch between tilted and top-down', '3D'), b('in', 'Zoom in', '+'), b('out', 'Zoom out', '−'), b('home', 'Reset view', '⌂'));
}

function resortPage(id) {
  const r = byId(id);
  if (!r) {
    app.append(el('div', { class: 'missing' }, el('h1', null, 'That mountain isn’t here yet'), el('a', { href: '#' }, 'Back to all mountains')));
    return { resorts: () => [], destroy() {} };
  }
  document.title = `${r.name} · Ski Compare 3D`;
  const stage = el('div', { class: 'stage' });
  const infoHost = el('div', { class: 'infohost' });
  const upd = el('span', { class: 'upd', role: 'status' });
  const body = el('div', { class: 'tabbody' });
  const strip = el('div', { class: 'strip' });
  let tab = store.get('resort-tab') || 'weather';
  let runs = null;
  const panel = el('section', { class: 'panel', 'aria-label': `${r.name} details` });
  panel.dataset.open = String(window.innerWidth >= 860 || store.get('panel-open') === true);

  const view = new ResortView(stage, r, {
    onSelect: (info) => {
      const c = infoCard(info, () => view.select(null));
      infoHost.replaceChildren(...(c ? [c] : []));
    },
    onReady: () => paint(),
  });
  view.setWeather(getWeather(r.id));
  view.ready.then(() => paint()).catch(() => paint());

  const tabs = el('div', { class: 'tabs', role: 'tablist' },
    ...[['weather', 'Weather'], ['runs', 'Runs & lifts'], ['layers', 'Map']].map(([k, t]) => el('button', { type: 'button', role: 'tab', dataset: { k }, onclick: () => {
      tab = k; store.set('resort-tab', k); panel.dataset.open = 'true'; paint();
    } }, t)));
  const grab = el('button', { class: 'grab', type: 'button', 'aria-label': 'Show or hide details', onclick: () => {
    const open = panel.dataset.open !== 'true';
    panel.dataset.open = String(open);
    store.set('panel-open', open);
  } }, el('span', { class: 'grip' }), strip);

  function paint() {
    const w = getWeather(r.id);
    upd.textContent = updatedText([w]);
    const s = w ? w.summit : null;
    const d = depthBest(w);
    const f24 = freshSnow(w, 'snow24');
    strip.replaceChildren(
      el('span', null, el('i', null, `24 h snow${f24.src === 'model' ? ' (model)' : ''}`), fmt.snow(f24.cm)),
      el('span', null, el('i', null, `Depth${d.note ? ` (${d.note})` : ''}`), fmt.snow(d.cm)),
      el('span', null, el('i', null, 'Summit'), fmt.temp(s && s.tempC)),
      el('span', null, el('i', null, 'Wind'), s && s.windKmh != null ? `${fmt.speed(s.windKmh)} ${compass(s.windDir)}` : MISSING));
    tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.k === tab)));
    if (tab === 'weather') {
      body.replaceChildren(weatherBlock(r, w), coverageBlock(r, view.data ? view.counts : null, view.profile));
    } else if (tab === 'runs') {
      if (!view.data) body.replaceChildren(el('p', { class: 'fine' }, 'Loading trail data…'));
      else if (!runs || !body.contains(runs.node)) {
        runs = runsTab(view, (rid, isLift) => { view.focus(rid, isLift); if (window.innerWidth < 860) panel.dataset.open = 'false'; });
        body.replaceChildren(runs.node);
      } else runs.repaint();
    } else if (!body.querySelector('.layers')) {
      body.replaceChildren(layersTab(view));
    }
    if (view.selected) view.select(view.selected.id, view.selected.isLift);
  }

  const st = r.stats;
  app.append(el('div', { class: 'resort' },
    stage,
    el('header', { class: 'rbar' },
      el('a', { class: 'back', href: '#', 'aria-label': 'Back to all mountains' }, '←'),
      el('div', { class: 'rtitle' }, el('h1', null, r.name), el('span', { class: 'rsub' }, passTag(r), ` ${STATE_NAMES[r.state] || r.state} · ${st.namedDistinct} named runs · ${st.lifts} lifts in OpenStreetMap`)),
      el('div', { class: 'rbar-r' }, upd, el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Refresh weather now', title: 'Refresh weather now', onclick: () => refreshWeather([r], { force: true }) }, '⟳'), unitToggle())),
    viewControls(view),
    infoHost,
    el('div', { class: 'panel-wrap' }, panel)));
  panel.append(grab, tabs, body);
  paint();
  return {
    resorts: () => [r],
    onWeather() { view.setWeather(getWeather(r.id)); paint(); },
    onUnits() { runs = null; paint(); if (view.wx) view.setWeather(view.wx); },
    destroy() { view.destroy(); document.title = 'Ski Compare 3D'; },
  };
}

// ================================================================= COMPARE
function comparePage(ids) {
  let rs = [...new Set(ids)].map(byId).filter(Boolean).slice(0, 3);
  document.title = 'Compare · Ski Compare 3D';
  const narrow = () => window.innerWidth < 760;
  const views = new Map();
  const covs = new Map(); // id -> {counts, profile}
  const tableHost = el('div', { class: 'cmp-table-wrap' });
  const mapsHost = el('div', { class: 'cmp-maps' });
  const tabsHost = el('div', { class: 'cmp-tabs', role: 'tablist' });
  const upd = el('span', { class: 'upd', role: 'status' });
  let active = rs[0] ? rs[0].id : null;

  const setIds = (list) => { location.hash = list.length ? `#compare/${list.map((r) => r.id).join(',')}` : '#'; };
  const addSel = el('select', { 'aria-label': 'Add a mountain', onchange: (e) => { if (e.target.value) setIds([...rs, byId(e.target.value)]); } },
    el('option', { value: '' }, 'Add a mountain…'), ...RESORTS.filter((r) => !rs.includes(r)).map((r) => el('option', { value: r.id }, r.name)));
  addSel.hidden = rs.length >= 3 || RESORTS.length <= rs.length;

  async function coverage(r) {
    try {
      const data = await loadResortData(r);
      const p = snowProfile(data, getWeather(r.id));
      const c = { good: 0, thin: 0, bare: 0 };
      if (p.ok) for (const run of [...data.runs, ...data.areas]) { const v = runCoverage(run, p); if (v) c[v.level]++; }
      covs.set(r.id, { counts: c, profile: p });
    } catch { covs.delete(r.id); }
  }

  function table() {
    const W = rs.map((r) => getWeather(r.id));
    const row = (label, cells, cls) => el('tr', { class: cls || null }, el('th', { scope: 'row' }, label), ...cells.map((c) => el('td', null, c)));
    const best = (vals) => { const m = Math.max(...vals.map((v) => (v == null ? -Infinity : v))); return vals.map((v) => v != null && v === m && m > 0 && vals.filter((x) => x === m).length === 1); };
    const snowRow = (label, key) => {
      const xs = W.map((w) => freshSnow(w, key));
      const bst = best(xs.map((x) => x.cm));
      return row(label, xs.map((x, i) => el('span', null, bst[i] ? el('b', { class: 'best' }, fmt.snow(x.cm)) : fmt.snow(x.cm), x.src ? el('em', { class: `srctag src-${x.src}` }, x.src === 'snotel' ? 'measured' : 'model') : null)));
    };
    const t = el('table', { class: 'cmp-table' },
      el('thead', null, el('tr', null, el('th', null, ''), ...rs.map((r) => el('th', { scope: 'col' },
        el('a', { href: `#r/${r.id}` }, r.name), ' ', passTag(r),
        rs.length > 1 ? el('button', { class: 'iconbtn sm', type: 'button', 'aria-label': `Remove ${r.name}`, onclick: () => setIds(rs.filter((x) => x !== r)) }, '×') : null)))),
      el('tbody', null,
        snowRow('Fresh snow, 24 h', 'snow24'), snowRow('72 h', 'snow72'), snowRow('7 days', 'snow168'),
        row('Snow depth', W.map((w, i) => { const d = depthBest(w); return d.cm == null ? MISSING : `${fmt.snow(d.cm)} ${d.note === 'SNOTEL' ? `(SNOTEL, ${fmt.dist(rs[i].snotel.km * 1000)} away)` : '(model)'}`; })),
        row('Summit temp', W.map((w) => fmt.temp(w && w.summit.tempC))),
        row('Base temp', W.map((w) => fmt.temp(w && w.base.tempC))),
        row('Wind, summit', W.map((w) => (w && w.summit.windKmh != null ? `${fmt.speed(w.summit.windKmh)} ${compass(w.summit.windDir)}` : MISSING))),
        row('Visibility', W.map((w) => fmt.vis(w && w.summit.visM))),
        row('Freezing level', W.map((w) => fmt.elev(w && w.summit.freezingM))),
        row('Coverage estimate', rs.map((r) => {
          const c = covs.get(r.id);
          if (!c) return 'Loading…';
          if (!c.profile.ok) return MISSING;
          return el('span', { class: 'covmini' }, ...['good', 'thin', 'bare'].map((k) => el('span', null, el('i', { style: `background:${COVER[k].color}` }), `${c.counts[k]} ${k}`)));
        }), 'est'),
        row('Summit (top lift)', rs.map((r) => fmt.elev(r.summit.elev))),
        row('Base (lowest lift)', rs.map((r) => fmt.elev(r.base.elev))),
        row('Lift-served vertical', rs.map((r) => fmt.vert(r.summit.elev - r.base.elev))),
        row('Named runs in OSM', rs.map((r) => String(r.stats.namedDistinct))),
        row('Lifts in OSM', rs.map((r) => String(r.stats.lifts))),
        row('Official report', rs.map((r) => officialLink(r, 'official sm') || MISSING))));
    tableHost.replaceChildren(t, el('p', { class: 'fine' }, 'Fresh snow marked “measured” is the rise in depth at the nearest SNOTEL station; “model” is Open-Meteo at the summit. Coverage is this app’s estimate, not a resort report. Elevations come from the terrain data at the lowest and highest lift stations.'));
    upd.textContent = updatedText(W);
  }

  function mountMaps() {
    const want = narrow() ? rs.filter((r) => r.id === active) : rs;
    for (const [id, v] of views) if (!want.find((r) => r.id === id)) { v.view.destroy(); v.cell.remove(); views.delete(id); }
    mapsHost.dataset.n = String(want.length);
    for (const r of want) {
      if (views.has(r.id)) continue;
      const stage = el('div', { class: 'stage' });
      const info = el('div', { class: 'infohost' });
      const view = new ResortView(stage, r, { compact: true, onSelect: (i) => { const c = infoCard(i, () => view.select(null)); info.replaceChildren(...(c ? [c] : [])); } });
      view.setWeather(getWeather(r.id));
      const cell = el('div', { class: 'cmp-cell' }, el('div', { class: 'cmp-h' }, el('strong', null, r.name), passTag(r), el('a', { href: `#r/${r.id}` }, 'Open full view')), el('div', { class: 'cmp-stage' }, stage, viewControls(view), info));
      mapsHost.append(cell);
      views.set(r.id, { view, cell });
    }
    tabsHost.hidden = !narrow() || rs.length < 2;
    tabsHost.replaceChildren(...rs.map((r) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(r.id === active), onclick: () => { active = r.id; mountMaps(); } }, r.name)));
  }

  let lastNarrow = narrow();
  const onResize = () => { if (narrow() !== lastNarrow) { lastNarrow = narrow(); mountMaps(); } };
  window.addEventListener('resize', onResize);

  app.append(el('div', { class: 'compare' },
    el('header', { class: 'hbar' },
      el('div', { class: 'brand' }, el('a', { class: 'back', href: '#', 'aria-label': 'Back to all mountains' }, '←'), el('h1', null, 'Compare')),
      el('div', { class: 'hbar-r' }, upd, addSel, unitToggle())),
    rs.length < 2 ? el('p', { class: 'rollout' }, 'Pick at least two mountains to compare.') : null,
    tableHost, tabsHost, mapsHost, credits()));
  table();
  mountMaps();
  Promise.all(rs.map(coverage)).then(table);
  return {
    resorts: () => rs,
    onWeather() { for (const r of rs) { const v = views.get(r.id); if (v) v.view.setWeather(getWeather(r.id)); } Promise.all(rs.map(coverage)).then(table); table(); },
    onUnits() { table(); for (const v of views.values()) if (v.view.wx) v.view.setWeather(v.view.wx); },
    destroy() { window.removeEventListener('resize', onResize); for (const v of views.values()) v.view.destroy(); document.title = 'Ski Compare 3D'; },
  };
}

// ================================================================== ROUTER
function route() {
  if (page && page.destroy) page.destroy();
  document.querySelectorAll('.sheet-wrap').forEach((n) => n.remove());
  app.replaceChildren();
  window.scrollTo(0, 0);
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  if (h.startsWith('r/')) page = resortPage(h.slice(2));
  else if (h.startsWith('compare/')) page = comparePage(h.slice(8).split(',').filter(Boolean));
  else page = homePage();
  document.body.dataset.page = h.startsWith('r/') ? 'resort' : h.startsWith('compare/') ? 'compare' : 'home';
  const rs = page.resorts();
  if (rs.length) refreshWeather(rs);
}

async function boot() {
  try {
    RESORTS = await fetchJson('data/resorts.json');
  } catch (e) {
    app.replaceChildren(el('div', { class: 'missing' }, el('h1', null, 'Could not load the resort list'), el('p', null, e.message)));
    return;
  }
  onWeather(() => page && page.onWeather && page.onWeather());
  onUnits(() => page && page.onUnits && page.onUnits());
  window.addEventListener('hashchange', route);
  route();
  startAutoRefresh(() => (page ? page.resorts() : []));
}
boot();
