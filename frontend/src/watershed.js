// Watersheds from the drainage directions that the backend measures from lidar ground.
// Every cell points to its lowest neighbour, so each one can be followed to where its
// water leaves the study area. Coordinates are local [east, north] meters; row 0 is south.
import { pointInPolygon } from './runoff.js';

const STEPS = [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
export const SHED_COLORS = ['#4e79c4','#e39a3b','#59a567','#b569b0','#d3625c','#3fa7a7','#a98a5b','#7d6fc9'];
export const OTHER_COLOR = '#a9b4b8';
const MERGE = 60, SMALL = .03; // m between outlets of one watershed; share of the area worth naming

export function prepareDrainage({n, step_m: step, half_m: half, directions}) {
  const down = new Int32Array(n*n).fill(-1), inflows = new Uint8Array(n*n), order = new Int32Array(n*n);
  for (let i = 0; i < n*n; i++) {
    const d = STEPS[directions.charCodeAt(i)-48];
    if (!d) continue;
    const c = i%n+d[0], r = Math.floor(i/n)+d[1];
    if (c >= 0 && r >= 0 && c < n && r < n) { down[i] = r*n+c; inflows[down[i]]++; }
  }
  let tail = 0; // cells sorted from the ridges down
  for (let i = 0; i < n*n; i++) if (!inflows[i]) order[tail++] = i;
  for (let k = 0; k < tail; k++) { const j = down[order[k]]; if (j >= 0 && --inflows[j] === 0) order[tail++] = j; }
  const upstream = new Float64Array(n*n).fill(step*step); // m2 draining through each cell, itself included
  for (const i of order) if (down[i] >= 0) upstream[down[i]] += upstream[i];
  return {n, step, half, down, order, upstream, at: i => [-half+(i%n+.5)*step, -half+(Math.floor(i/n)+.5)*step]};
}

// Runoff depth (mm) on each cell; NaN outside the study circle.
function depthAt(map, e, n) {
  const c = Math.floor((e+map.radius)/(2*map.radius)*map.n), r = Math.floor((n+map.radius)/(2*map.radius)*map.n);
  return c < 0 || r < 0 || c >= map.n || r >= map.n ? NaN : map.depth[r*map.n+c];
}

// Groups cells by where their water finally leaves the area marked in `inside`.
function groupByExit(d, inside, distance) {
  const exit = new Int32Array(inside.length).fill(-1);
  for (let k = d.order.length-1; k >= 0; k--) {
    const i = d.order[k], j = d.down[i];
    exit[i] = j >= 0 && exit[j] >= 0 ? exit[j] : inside[i] ? i : -1;
  }
  const size = new Map();
  for (let i = 0; i < inside.length; i++) if (inside[i]) size.set(exit[i], (size.get(exit[i])||0)+1);
  // Outlets close together are one watershed; the largest one gives its position.
  const groups = [], group = new Map();
  for (const [cell, cells] of [...size].sort((a, b) => b[1]-a[1])) {
    const [e, n] = d.at(cell);
    let g = groups.find(g => Math.hypot(g.outlet[0]-e, g.outlet[1]-n) < distance);
    if (!g) groups.push(g = {outlet: [e, n], outletCell: cell, cells: 0});
    g.cells += cells; group.set(cell, g);
  }
  // Mark each outlet where the most water passes, not where the most cells happen to end.
  for (const [cell, g] of group) if (d.upstream[cell] > d.upstream[g.outletCell]) { g.outletCell = cell; g.outlet = d.at(cell); }
  return {exit, group, groups: groups.sort((a, b) => b.cells-a.cells)};
}

// Named watersheds of the study circle, with area and storm runoff volume.
export function studyWatersheds(d, map, radius) {
  const cell = d.step*d.step, inside = new Uint8Array(d.down.length);
  let total = 0;
  for (let i = 0; i < inside.length; i++) { const [e, n] = d.at(i); if (e*e+n*n <= radius*radius) { inside[i] = 1; total++; } }
  const {exit, group, groups} = groupByExit(d, inside, MERGE);
  const named = groups.filter(g => g.cells >= total*SMALL).slice(0, SHED_COLORS.length);
  const sheds = named.map((g, k) => ({name: String.fromCharCode(65+k), color: SHED_COLORS[k], outlet: g.outlet, area_m2: g.cells*cell, volume_m3: 0, incoming_m2: 0, center: [0, 0]}));
  const other = {name: 'Other', color: OTHER_COLOR, area_m2: 0, volume_m3: 0};
  const index = new Map(named.map((g, k) => [g, k])), label = new Int16Array(inside.length).fill(-1);
  for (let i = 0; i < inside.length; i++) {
    const g = exit[i] >= 0 ? group.get(exit[i]) : null, k = g ? index.get(g) : undefined;
    if (!inside[i]) { if (k !== undefined) sheds[k].incoming_m2 += cell; continue; }
    const shed = k === undefined ? other : sheds[k], [e, n] = d.at(i), depth = depthAt(map, e, n);
    label[i] = k ?? SHED_COLORS.length;
    if (k === undefined) other.area_m2 += cell; else { shed.center[0] += e/g.cells; shed.center[1] += n/g.cells; }
    if (!Number.isNaN(depth)) shed.volume_m3 += depth/1000*cell;
  }
  // The label goes on the watershed's own cell nearest its middle.
  const best = sheds.map(() => Infinity), spot = sheds.map(s => s.center);
  for (let i = 0; i < label.length; i++) {
    const k = label[i];
    if (k < 0 || k >= sheds.length) continue;
    const [e, n] = d.at(i), q = Math.hypot(e-sheds[k].center[0], n-sheds[k].center[1]);
    if (q < best[k]) { best[k] = q; spot[k] = [e, n]; }
  }
  sheds.forEach((s, k) => { s.center = spot[k]; });
  return {sheds, other, label, total_m2: total*cell};
}

// Land uphill that drains onto the project site, and where water leaves the site.
export function siteDrainage(d, map, polygon, radius) {
  const cell = d.step*d.step, size = d.down.length, inside = new Uint8Array(size), through = new Uint8Array(size);
  const xs = polygon.map(p => p[0]), ys = polygon.map(p => p[1]), box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let cells = 0;
  for (let i = 0; i < size; i++) {
    const [e, n] = d.at(i);
    if (e >= box[0] && e <= box[1] && n >= box[2] && n <= box[3] && pointInPolygon([e, n], polygon)) { inside[i] = 1; cells++; }
  }
  if (!cells) return null;
  let incoming = 0, volume = 0, beyond = false, known = 0, depths = 0;
  for (let i = 0; i < map.depth.length; i++) if (!Number.isNaN(map.depth[i])) { known++; depths += map.depth[i]; }
  const average = known ? depths/known : 0; // for land outside the study circle, where ground cover is not mapped
  for (let k = d.order.length-1; k >= 0; k--) {
    const i = d.order[k], j = d.down[i];
    if (j >= 0 && (inside[j] || through[j])) through[i] = 1;
    if (inside[i] || !through[i]) continue;
    const [e, n] = d.at(i), depth = depthAt(map, e, n);
    incoming += cell; volume += (Number.isNaN(depth) ? average : depth)/1000*cell;
    if (Math.max(Math.abs(e), Math.abs(n)) > d.half-1.5*d.step) beyond = true;
  }
  const leaving = groupByExit(d, inside, 25), kept = leaving.groups.filter(g => g.cells >= cells*.05).slice(0, 4);
  const outlets = kept.map((g, k) => ({name: String(k+1), at: g.outlet, share: g.cells/cells}));
  // Which outlet each part of the site drains to; the last number is the small remainder.
  const areas = Int16Array.from(inside, (v, i) => { if (!v) return -1; const k = kept.indexOf(leaving.group.get(leaving.exit[i])); return k < 0 ? 4 : k; });
  // Uphill land by the place where its water first reaches the site.
  const entry = new Int32Array(size).fill(-1), arriving = new Map(), inlets = [];
  for (let k = d.order.length-1; k >= 0; k--) {
    const i = d.order[k], j = d.down[i];
    if (inside[i] || !through[i]) continue;
    entry[i] = inside[j] ? i : entry[j];
    arriving.set(entry[i], (arriving.get(entry[i])||0)+cell);
  }
  for (const [i, area] of [...arriving].sort((a, b) => b[1]-a[1])) {
    const at = d.at(i), near = inlets.find(q => Math.hypot(q.at[0]-at[0], q.at[1]-at[1]) < 25);
    if (near) near.area_m2 += area; else inlets.push({at, area_m2: area});
  }
  const label = Int16Array.from(inside, (v, i) => v ? 1 : through[i] ? 0 : -1);
  return {incoming_m2: incoming, incoming_m3: volume, reaches_edge: beyond, outlets, inlets: inlets.filter(q => q.area_m2 >= 400 && q.area_m2 >= incoming*.03).sort((a, b) => b.area_m2-a.area_m2).slice(0, 5), areas, label};
}

// Drainage lines as [from, to] pairs inside the study circle, in three sizes (m2 upstream).
export const STREAM_SIZES = [5000, 20000, 80000];
export function drainageLines(d, radius) {
  const lines = STREAM_SIZES.map(() => []);
  for (let i = 0; i < d.down.length; i++) {
    const j = d.down[i], k = STREAM_SIZES.findLastIndex(s => d.upstream[i] >= s);
    if (j < 0 || k < 0) continue;
    const a = d.at(i), b = d.at(j);
    if (a[0]**2+a[1]**2 <= radius*radius && b[0]**2+b[1]**2 <= radius*radius) lines[k].push(a, b);
  }
  return lines;
}

// Parts of a closed boundary that lie inside the study circle, as [from, to] pairs.
export function clipBoundary(rings, radius) {
  const result = [];
  for (const ring of rings) for (let i = 1; i < ring.length; i++) {
    const [a, b] = [ring[i-1], ring[i]], steps = Math.max(1, Math.ceil(Math.hypot(b[0]-a[0], b[1]-a[1])/8));
    for (let s = 0; s < steps; s++) {
      const [p, q] = [s, s+1].map(t => [a[0]+(b[0]-a[0])*t/steps, a[1]+(b[1]-a[1])*t/steps]);
      if (Math.hypot(...p) < radius && Math.hypot(...q) < radius) result.push(p, q);
    }
  }
  return result;
}

const smooth = (points, closed, passes = 2) => {
  for (let k = 0; k < passes; k++) {
    const n = points.length;
    points = points.map((p, i) => {
      if (!closed && (i === 0 || i === n-1)) return p;
      const a = points[(i-1+n)%n], b = points[(i+1)%n];
      return [(a[0]+2*p[0]+b[0])/4, (a[1]+2*p[1]+b[1])/4];
    });
  }
  return points;
};

// Outline rings (outer edges and holes) of the cells numbered k, with the grid steps smoothed.
export function areaRings(d, label, k) {
  const {n, step, half} = d, next = new Map(), rings = [], add = (a, b) => next.has(a) ? next.get(a).push(b) : next.set(a, [b]);
  const at = (c, r) => c >= 0 && r >= 0 && c < n && r < n && label[r*n+c] === k;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (label[r*n+c] !== k) continue;
    const a = r*(n+1)+c, b = a+1, e = a+n+1, f = e+1; // corners: SW, SE, NW, NE
    if (!at(c, r-1)) add(a, b); if (!at(c+1, r)) add(b, f); if (!at(c, r+1)) add(f, e); if (!at(c-1, r)) add(e, a);
  }
  for (const start of next.keys()) while (next.get(start).length) {
    const ring = []; let v = start;
    do { ring.push([-half+(v%(n+1))*step, -half+Math.floor(v/(n+1))*step]); v = next.get(v).pop(); } while (v !== start);
    if (ring.length > 8) rings.push(smooth(ring, true, 4));
  }
  return rings;
}

// Smooth drainage lines through cells with at least `least` m2 uphill. A line ends where it
// joins a larger one or its size class changes: {points, size}.
export function drainagePaths(d, least, sizes, within) {
  const used = new Uint8Array(d.down.length), result = [], ok = i => i >= 0 && d.upstream[i] >= least && within(d.at(i)), size = i => sizes.findLastIndex(s => d.upstream[i] >= s);
  for (const start of d.order) {
    if (used[start] || !ok(start)) continue;
    let i = start, points = [d.at(i)], k = size(i);
    used[i] = 1;
    for (;;) {
      const j = d.down[i];
      if (!ok(j)) break;
      points.push(d.at(j));
      if (used[j]) break;
      used[j] = 1; i = j;
      if (size(j) !== k) { result.push({points: smooth(points, false, 3), size: k}); points = [d.at(j)]; k = size(j); }
    }
    if (points.length > 1) result.push({points: smooth(points, false, 3), size: k});
  }
  return result;
}
