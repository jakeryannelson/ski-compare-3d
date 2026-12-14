// Season timeline: the snowpack from bare ground to peak base, day by day, from the
// resort's nearest SNOTEL station (measured daily snow depth). "Typical" is estimated
// from the station's 1991-2020 median snow water equivalent at a typical density.
const AWDB = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
const DENSITY = 0.28; // typical Colorado settled snowpack density, used only for the "typical" curve
const iso = (d) => d.toISOString().slice(0, 10);

export async function loadSeasons(triplet, now = new Date()) {
  const y = now.getUTCMonth() >= 8 ? now.getUTCFullYear() : now.getUTCFullYear() - 1; // season starts in the fall
  const begin = `${y - 1}-10-01`;
  const url = `${AWDB}?${new URLSearchParams({ stationTriplets: triplet, elements: 'SNWD,WTEQ', duration: 'DAILY', beginDate: begin, endDate: iso(now), centralTendencyType: 'MEDIAN' })}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`SNOTEL ${res.status}`);
  const body = await res.json();
  const st = body[0]; if (!st) throw new Error('no station');
  const el = (code) => (st.data || []).find((d) => d.stationElement.elementCode === code);
  const snwd = el('SNWD'); const wteq = el('WTEQ');
  const depth = new Map((snwd?.values || []).filter((v) => v.value != null).map((v) => [v.date, v.value]));
  const medSwe = new Map((wteq?.values || []).filter((v) => v.median != null).map((v) => [v.date.slice(5), v.median]));
  const mk = (startYear, endDate) => {
    const days = []; const d0 = new Date(Date.UTC(startYear, 9, 1)); const end = new Date(Date.UTC(startYear + 1, 5, 30));
    for (let d = new Date(d0); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const k = iso(d); const known = endDate ? k <= endDate : true;
      days.push({ date: k, depth: known && depth.has(k) ? depth.get(k) : null, typical: medSwe.has(k.slice(5)) ? Math.round(medSwe.get(k.slice(5)) / DENSITY) : null });
    }
    // fill short gaps so the line doesn't break on a missing day
    for (let i = 1; i < days.length - 1; i++) if (days[i].depth == null && days[i - 1].depth != null && days[i + 1].depth != null) days[i].depth = (days[i - 1].depth + days[i + 1].depth) / 2;
    // new snow per day: positive change in depth (settling hides some; this is a lower bound)
    for (let i = 0; i < days.length; i++) { const a = days[i - 1]?.depth; const b = days[i].depth; days[i].newSnow = a != null && b != null ? Math.max(0, b - a) : null; }
    return days;
  };
  // "today" is the station's latest daily reading (the UTC date can run a day ahead of Colorado)
  const current = mk(y, iso(now)); let today = current[0].date;
  current.forEach((d) => { if (d.depth != null) today = d.date; });
  return { last: mk(y - 1, null), current, today, station: triplet };
}

/** Readout for a day index: base inches, new snow in the last 24 h and 72 h, and whether it's melting. */
export function readDay(days, i, key = 'depth') {
  const d = days[Math.max(0, Math.min(days.length - 1, i))];
  const v = d[key];
  let n24 = 0; let n72 = 0; let drop = 0;
  if (key === 'depth') {
    n24 = d.newSnow || 0;
    for (let k = 0; k < 3; k++) n72 += days[i - k]?.newSnow || 0;
    const a = days[i - 7]?.depth; if (a != null && v != null) drop = Math.max(0, a - v);
  }
  const m = +d.date.slice(5, 7);
  const spring = m >= 3 && m <= 6;
  return { date: d.date, base: v, new24: n24, new72: n72, melt: spring ? Math.min(1, drop / 8) : 0 };
}

/** Draw the season as a glowing area chart with new-snow ticks and a playhead. */
export function drawSeason(cv, days, key, idx, todayIdx) {
  const dpr = Math.min(2, devicePixelRatio || 1); const W = cv.clientWidth; const H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const vals = days.map((d) => d[key]); const max = Math.max(24, ...vals.filter((v) => v != null), ...days.map((d) => d.typical || 0)) * 1.12;
  const X = (i) => 8 + (i / (days.length - 1)) * (W - 16); const Y = (v) => H - 16 - (v / max) * (H - 26);
  // month ticks
  g.font = '500 10px Barlow, system-ui'; g.fillStyle = 'rgba(200,225,255,.45)'; g.textAlign = 'center';
  days.forEach((d, i) => { if (d.date.endsWith('-01')) { g.fillRect(X(i), H - 14, 1, 4); g.fillText(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+d.date.slice(5, 7) - 1], X(i) + 12, H - 3); } });
  // typical, as a faint dashed reference
  if (key !== 'typical') { g.setLineDash([3, 4]); g.strokeStyle = 'rgba(160,200,255,.35)'; g.lineWidth = 1; g.beginPath(); let s = false; days.forEach((d, i) => { if (d.typical == null) return; s ? g.lineTo(X(i), Y(d.typical)) : g.moveTo(X(i), Y(d.typical)); s = true; }); g.stroke(); g.setLineDash([]); }
  // depth area with a soft glow
  const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(150,215,255,.55)'); grd.addColorStop(1, 'rgba(150,215,255,.02)');
  g.beginPath(); let started = false; let lastI = 0;
  vals.forEach((v, i) => { if (v == null) return; if (!started) { g.moveTo(X(i), Y(0)); started = true; } g.lineTo(X(i), Y(v)); lastI = i; });
  if (started) { g.lineTo(X(lastI), Y(0)); g.closePath(); g.fillStyle = grd; g.fill(); }
  g.shadowColor = 'rgba(140,210,255,.9)'; g.shadowBlur = 8; g.strokeStyle = '#bfe6ff'; g.lineWidth = 1.6; g.beginPath(); started = false;
  vals.forEach((v, i) => { if (v == null) return; started ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); started = true; }); g.stroke(); g.shadowBlur = 0;
  // new snow ticks
  if (key === 'depth') days.forEach((d, i) => { if (d.newSnow >= 1) { const h = Math.min(H * 0.5, d.newSnow * 3); g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(X(i) - 0.75, Y(d.depth) - h - 2, 1.5, h); } });
  // today
  if (todayIdx != null) { g.fillStyle = 'rgba(240,106,36,.9)'; g.fillRect(X(todayIdx) - 0.5, 6, 1, H - 22); }
  // playhead
  const x = X(idx); g.fillStyle = '#fff'; g.fillRect(x - 1, 2, 2, H - 18); g.beginPath(); g.arc(x, Y(vals[idx] ?? days[idx].typical ?? 0), 4.5, 0, Math.PI * 2); g.fillStyle = '#fff'; g.shadowColor = '#9fd8ff'; g.shadowBlur = 12; g.fill(); g.shadowBlur = 0;
  return { X, idxAt: (px) => Math.round(((px - 8) / (W - 16)) * (days.length - 1)) };
}
