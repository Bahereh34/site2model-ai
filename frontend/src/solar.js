// Clear-sky solar radiation on the ground, with shading from terrain, buildings and trees.
// A preview estimate: clear sky, no clouds, simple diffuse light, roofs not shown.

import { pointInPolygon } from './runoff.js';

export function solarPosition(latitude, hour, date = new Date()) {
  const start = new Date(date.getFullYear(), 0, 0);
  const day = Math.floor((date - start) / 86400000);
  const declination = 23.44 * Math.sin((2 * Math.PI * (day - 81)) / 365) * Math.PI / 180;
  const lat = latitude * Math.PI / 180;
  const hourAngle = (hour - 12) * 15 * Math.PI / 180;
  const altitude = Math.asin(Math.sin(lat)*Math.sin(declination) + Math.cos(lat)*Math.cos(declination)*Math.cos(hourAngle));
  const azimuth = Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle)*Math.sin(lat) - Math.tan(declination)*Math.cos(lat)) + Math.PI;
  return { altitude, azimuth };
}

// Clear-sky direct normal (Meinel air-mass model) and diffuse horizontal, W/m2.
function clearSky(altitude) {
  if (altitude <= 0) return {direct:0, diffuse:0};
  const airMass = 1 / (Math.sin(altitude) + .50572 * (altitude*180/Math.PI + 6.07995) ** -1.6364);
  const direct = 1353 * .7 ** (airMass ** .678);
  return {direct, diffuse: .1 * direct * Math.sin(altitude) + 20 * Math.sin(altitude)};
}

const TREE_EXTINCTION = .12; // per metre of crown: a 10 m crown lets about 30% through

// Builds an n x n grid over [-radius, radius]: ground height, slope normal, and the
// obstacles (bottom, top, kind) standing on each cell.
function buildGrid({terrain, buildings, trees, unknownHeight, radius, n}) {
  const cell = 2*radius/n, size = n*n;
  const ground = new Float32Array(size), bottom = new Float32Array(size).fill(Infinity), top = new Float32Array(size).fill(-Infinity), kind = new Uint8Array(size);
  const height = (e, nn) => {
    if (!terrain || terrain.status === 'disabled') return 0;
    const {n:tn, radius_m:r, elevations_m:h} = terrain;
    const x = Math.max(0, Math.min(tn-1, (e+r)/(2*r)*(tn-1))), y = Math.max(0, Math.min(tn-1, (nn+r)/(2*r)*(tn-1)));
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(tn-1, x0+1), y1 = Math.min(tn-1, y0+1), a = x-x0, b = y-y0;
    return (1-a)*(1-b)*h[y0*tn+x0] + a*(1-b)*h[y0*tn+x1] + (1-a)*b*h[y1*tn+x0] + a*b*h[y1*tn+x1];
  };
  const center = i => [-radius + ((i%n)+.5)*cell, -radius + (Math.floor(i/n)+.5)*cell];
  for (let i=0; i<size; i++) { const [e, nn] = center(i); ground[i] = height(e, nn); }
  const box = (x0, x1, y0, y1, visit) => {
    const c0 = Math.max(0, Math.floor((x0+radius)/cell)), c1 = Math.min(n-1, Math.floor((x1+radius)/cell));
    const r0 = Math.max(0, Math.floor((y0+radius)/cell)), r1 = Math.min(n-1, Math.floor((y1+radius)/cell));
    for (let r=r0; r<=r1; r++) for (let c=c0; c<=c1; c++) visit(r*n+c, -radius+(c+.5)*cell, -radius+(r+.5)*cell);
  };
  for (const b of buildings) {
    if (!b.outline || b.outline.length < 3) continue;
    const xs = b.outline.map(p=>p[0]), ys = b.outline.map(p=>p[1]), h = b.height_m ?? unknownHeight;
    box(Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys), (i, x, y) => {
      if (!pointInPolygon([x, y], b.outline)) return;
      bottom[i] = -Infinity; top[i] = Math.max(top[i], ground[i] + h); kind[i] = 1;
    });
  }
  for (const t of trees) {
    const [tx, ty] = t.position, r = t.crown_diameter_m/2, h = t.height_m;
    const conifer = t.leaf_type === 'needleleaved', crownHeight = h*(conifer ? .85 : .7);
    box(tx-r, tx+r, ty-r, ty+r, (i, x, y) => {
      if (kind[i] === 1 || (x-tx)**2 + (y-ty)**2 > r*r) return;
      const g = height(tx, ty);
      bottom[i] = Math.min(bottom[i], g + h - crownHeight); top[i] = Math.max(top[i], g + h); kind[i] = 2;
    });
  }
  // Ground normals from the height grid (x = east, y = north, z = up).
  const normal = new Float32Array(size*3);
  for (let r=0; r<n; r++) for (let c=0; c<n; c++) {
    const i = r*n+c;
    const dzdx = (ground[r*n+Math.min(n-1,c+1)] - ground[r*n+Math.max(0,c-1)]) / (cell*(Math.min(n-1,c+1)-Math.max(0,c-1)));
    const dzdy = (ground[Math.min(n-1,r+1)*n+c] - ground[Math.max(0,r-1)*n+c]) / (cell*(Math.min(n-1,r+1)-Math.max(0,r-1)));
    const len = Math.hypot(dzdx, dzdy, 1);
    normal[i*3] = -dzdx/len; normal[i*3+1] = -dzdy/len; normal[i*3+2] = 1/len;
  }
  let maxTop = -Infinity;
  for (let i=0; i<size; i++) maxTop = Math.max(maxTop, top[i], ground[i]);
  return {n, radius, cell, ground, bottom, top, kind, normal, maxTop};
}

// Share of direct sun reaching the ground of cell i (0 = full shade, 1 = full sun).
function transmission(grid, i, sun) {
  const {n, cell, ground, bottom, top, kind, maxTop} = grid;
  const de = Math.sin(sun.azimuth), dn = Math.cos(sun.azimuth), rise = Math.tan(sun.altitude) * cell;
  let x = (i%n)+.5, y = Math.floor(i/n)+.5, z = ground[i] + .3, t = 1;
  if (kind[i] === 2 && z < top[i]) t *= Math.exp(-TREE_EXTINCTION * (top[i] - Math.max(z, bottom[i])) / Math.max(.2, Math.sin(sun.altitude)));
  for (let step=0; step<600 && z <= maxTop; step++) {
    x += de; y += dn; z += rise;
    if (x < 0 || y < 0 || x >= n || y >= n) break;
    const j = Math.floor(y)*n + Math.floor(x);
    if (z < ground[j]) return 0; // terrain blocks
    if (z < top[j] && z > bottom[j]) {
      if (kind[j] === 1) return 0;
      t *= Math.exp(-TREE_EXTINCTION * cell / Math.cos(sun.altitude));
      if (t < .02) return 0;
    }
  }
  return t;
}

function irradiance(grid, sun, out, weight, tally) {
  const sky = clearSky(sun.altitude);
  if (!sky.direct) return;
  const sx = Math.sin(sun.azimuth)*Math.cos(sun.altitude), sy = Math.cos(sun.azimuth)*Math.cos(sun.altitude), sz = Math.sin(sun.altitude);
  const {n, normal} = grid;
  for (let i=0; i<n*n; i++) {
    if (Number.isNaN(out[i])) continue;
    if (grid.kind[i] === 1) { out[i] = NaN; continue; } // under a roof
    const cos = normal[i*3]*sx + normal[i*3+1]*sy + normal[i*3+2]*sz;
    const share = cos > 0 ? transmission(grid, i, sun) : 0;
    const direct = sky.direct * Math.max(0, cos) * share;
    if (tally) { tally.cells++; if (share > .5) tally.sunlit++; }
    const skyView = (1 + normal[i*3+2]) / 2 * (grid.kind[i] === 2 ? .5 : 1);
    out[i] += weight * (direct + sky.diffuse * skyView);
  }
}

// mode 'hour': W/m2 at the given solar hour. mode 'day': kWh/m2 over the whole day.
export function solarMap({terrain, buildings, trees, unknownHeight, radius, latitude, hour, date, mode, n = 200}) {
  const grid = buildGrid({terrain, buildings, trees, unknownHeight, radius, n});
  const values = new Float32Array(n*n);
  for (let i=0; i<n*n; i++) { const x = -radius+((i%n)+.5)*grid.cell, y = -radius+(Math.floor(i/n)+.5)*grid.cell; if (x*x+y*y > radius*radius) values[i] = NaN; }
  let sunHours = 0;
  const tally = {cells:0, sunlit:0};
  if (mode === 'day') {
    for (let h=4.25; h<20; h+=.5) { const sun = solarPosition(latitude, h, date); if (sun.altitude > 0) { sunHours += .5; irradiance(grid, sun, values, .5/1000); } }
  } else irradiance(grid, solarPosition(latitude, hour, date), values, 1, tally);
  let sum = 0, count = 0, max = 0;
  for (const v of values) if (!Number.isNaN(v)) { sum += v; count++; max = Math.max(max, v); }
  // Scale for the legend: the unshaded flat-ground value, so colors compare across hours.
  let scale = 0;
  if (mode === 'day') { for (let h=4.25; h<20; h+=.5) { const s = solarPosition(latitude, h, date), k = clearSky(s.altitude); scale += .5/1000*(k.direct*Math.max(0,Math.sin(s.altitude)) + k.diffuse); } }
  else { const s = solarPosition(latitude, hour, date), k = clearSky(s.altitude); scale = k.direct*Math.max(0,Math.sin(s.altitude)) + k.diffuse; }
  return {n, radius, values, mean: count ? sum/count : 0, max, scale: Math.max(scale, max, 1e-6), unit: mode === 'day' ? 'kWh/m²' : 'W/m²', sunHours, sunlitShare: tally.cells ? tally.sunlit/tally.cells : null};
}

// Solar-time sunrise and sunset (hours), or null during polar day/night.
export function sunTimes(latitude, date = new Date()) {
  const start = new Date(date.getFullYear(), 0, 0);
  const day = Math.floor((date - start) / 86400000);
  const declination = 23.44 * Math.sin((2 * Math.PI * (day - 81)) / 365) * Math.PI / 180;
  const x = -Math.tan(latitude * Math.PI / 180) * Math.tan(declination);
  if (x <= -1 || x >= 1) return null;
  const h = Math.acos(x) * 180 / Math.PI / 15;
  return {sunrise: 12 - h, sunset: 12 + h};
}
