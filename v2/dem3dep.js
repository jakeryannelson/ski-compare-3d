// USGS 3DEP elevation (free, public ImageServer, no key): measured terrain at up to
// 1 m where lidar exists. Requests come back as uncompressed float32 GeoTIFFs; we
// read them directly and keep them in Cache Storage so a resort loads fast next time.
const SERVICE = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';
const CACHE = 'ski3d-3dep-v1';
const R = 6378137; const C = 2 * Math.PI * R;

/** Web Mercator metres from the frame's normalized tile coords. */
export const toMerc = (u, v) => [(u - 0.5) * C, (0.5 - v) * C];

function readTiff(buf) {
  const dv = new DataView(buf); const le = dv.getUint8(0) === 0x49;
  const ifd = dv.getUint32(4, le); const n = dv.getUint16(ifd, le); const T = {};
  const arr = (type, cnt, off) => { const out = []; const sz = type === 3 ? 2 : 4; const base = cnt * sz <= 4 ? off : dv.getUint32(off, le);
    for (let i = 0; i < cnt; i++) out.push(type === 3 ? dv.getUint16(base + i * 2, le) : dv.getUint32(base + i * 4, le)); return out; };
  for (let i = 0; i < n; i++) { const o = ifd + 2 + i * 12; const tag = dv.getUint16(o, le); const type = dv.getUint16(o + 2, le); const cnt = dv.getUint32(o + 4, le); if (type === 3 || type === 4) T[tag] = arr(type, cnt, o + 8); }
  const W = T[256][0]; const H = T[257][0];
  if ((T[259] || [1])[0] !== 1) throw new Error('compressed tiff');
  if ((T[258] || [32])[0] !== 32) throw new Error('not float32');
  const out = new Float32Array(W * H);
  if (T[322]) { // tiled
    const tw = T[322][0]; const th = T[323][0]; const offs = T[324]; const across = Math.ceil(W / tw);
    offs.forEach((off, k) => { const tx = (k % across) * tw; const ty = Math.floor(k / across) * th;
      for (let y = 0; y < th && ty + y < H; y++) for (let x = 0; x < tw && tx + x < W; x++) out[(ty + y) * W + tx + x] = dv.getFloat32(off + (y * tw + x) * 4, le); });
  } else { // strips
    const offs = T[273]; const rps = (T[278] || [H])[0];
    offs.forEach((off, k) => { for (let y = 0; y < rps && k * rps + y < H; y++) for (let x = 0; x < W; x++) out[(k * rps + y) * W + x] = dv.getFloat32(off + (y * W + x) * 4, le); });
  }
  return { W, H, data: out };
}

/**
 * Elevation grid over a Web Mercator box: rows north to south, `w` x `h` samples
 * at pixel centers. Resolves null on failure (the caller keeps the coarser terrain).
 */
export async function fetch3dep(x0, y0, x1, y1, w, h, { timeoutMs = 60000 } = {}) {
  const q = new URLSearchParams({ bbox: [x0, y0, x1, y1].map((v) => v.toFixed(1)).join(','), bboxSR: '3857', imageSR: '3857', size: `${w},${h}`,
    format: 'tiff', pixelType: 'F32', noData: '-9999', interpolation: 'RSP_BilinearInterpolation', f: 'image' });
  const url = `${SERVICE}?${q}`;
  let cache = null; try { cache = await caches.open(CACHE); } catch { /* private mode */ }
  try {
    let res = cache && await cache.match(url);
    if (!res) {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
      res = await fetch(url, { signal: ctl.signal }); clearTimeout(t);
      if (!res.ok) return null;
      if (cache) await cache.put(url, res.clone());
    }
    const tif = readTiff(await res.arrayBuffer());
    if (tif.W !== w || tif.H !== h) return null;
    let bad = 0; for (let i = 0; i < tif.data.length; i += 97) if (!(tif.data[i] > -500 && tif.data[i] < 9000)) bad++;
    if (bad > tif.data.length / 97 * 0.02) return null;
    return tif.data;
  } catch { return null; }
}
