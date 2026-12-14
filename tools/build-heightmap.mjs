// Builds assets/terrain.png from AWS Terrarium elevation tiles (Mapzen / Terrain Tiles, open data).
// R,G channels = (elevation_m + 500) as 16-bit; B = 255 for Taiwan-administered land, 0 otherwise.
// Usage: node tools/build-heightmap.mjs <node_modules dir with pngjs> <out.png>
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(process.argv[2] + '/');
const { PNG } = require('pngjs');
const OUT = process.argv[3];
const Z = 9, LON0 = 118.0, LON1 = 122.3, LAT0 = 21.7, LAT1 = 26.6;
const W = 1024, H = Math.round(W * (LAT1 - LAT0) / (LON1 - LON0));
const tx = lon => (lon + 180) / 360 * 2 ** Z;
const ty = lat => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** Z; };
const tiles = new Map();
async function tile(x, y) {
  const k = x + ',' + y; if (tiles.has(k)) return tiles.get(k);
  const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`);
  if (!res.ok) throw new Error('tile ' + k + ' ' + res.status);
  const png = PNG.sync.read(Buffer.from(await res.arrayBuffer()));
  tiles.set(k, png); return png;
}
function elevAt(png, px, py) { const i = (py * 256 + px) * 4; return png.data[i] * 256 + png.data[i + 1] + png.data[i + 2] / 256 - 32768; }
// Regions administered by Taiwan (used so the mainland coast is not drawn).
const circles = [
  [24.44, 118.37, .12], [24.43, 118.245, .05], [24.427, 118.505, .025], [24.162, 118.234, .025], // 金門, 北椗, 東椗
  [24.992, 119.453, .035],                                                                     // 烏坵
  [26.155, 119.935, .05], [26.225, 119.99, .05], [25.968, 119.982, .035], [25.965, 119.935, .03], // 南竿 北竿 東莒 西莒
  [26.37, 120.49, .05], [26.34, 120.18, .015],                                                   // 東引 亮島
];
// 我們的範圍：方框 [lat0, lat1, lon0, lon1] 與圓 [lat, lon, r]（度）
const boxes = [
  [21.8, 25.0, 119.85, 123],   // 本島中南部、綠島、蘭嶼、小琉球
  [25.0, 25.75, 120.6, 123],   // 本島北部、基隆嶼、彭佳嶼
  [23.1, 23.85, 119.2, 119.8], // 澎湖
];
// 回傳離「我們的範圍」有多遠（度，範圍內為 0）
function outside(lat, lon) {
  const k = Math.cos(lat * Math.PI / 180);
  let d = Infinity;
  for (const [a0, a1, o0, o1] of boxes) {
    const dy = Math.max(a0 - lat, 0, lat - a1), dx = Math.max(o0 - lon, 0, lon - o1) * k;
    d = Math.min(d, Math.hypot(dx, dy));
  }
  for (const [a, o, r] of circles) d = Math.min(d, Math.max(0, Math.hypot(lat - a, (lon - o) * k) - r));
  return d;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const out = new PNG({ width: W, height: H });
for (let j = 0; j < H; j++) {
  const lat = LAT1 - (j + .5) / H * (LAT1 - LAT0);
  for (let i = 0; i < W; i++) {
    const lon = LON0 + (i + .5) / W * (LON1 - LON0);
    const fx = tx(lon), fy = ty(lat), X = Math.floor(fx), Y = Math.floor(fy);
    const png = await tile(X, Y);
    let e = elevAt(png, Math.min(255, Math.floor((fx - X) * 256)), Math.min(255, Math.floor((fy - Y) * 256)));
    const out_ = outside(lat, lon);
    const own = out_ === 0 && e > 0;
    if (!own && e > 0) e = -5;                       // 範圍外的陸地當成海
    if (!own) e = e + (Math.min(e, -120) - e) * smooth(0.02, 0.22, out_); // 越遠越深，大陸沿岸淺灘自然淡出
    const v = Math.max(0, Math.min(65535, Math.round(e + 500)));
    const k = (j * W + i) * 4;
    out.data[k] = v >> 8; out.data[k + 1] = v & 255; out.data[k + 2] = own ? 255 : 0; out.data[k + 3] = 255;
  }
}
fs.writeFileSync(OUT, PNG.sync.write(out));
console.log('wrote', OUT, W, 'x', H, 'tiles', tiles.size);
