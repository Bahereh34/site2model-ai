// Walking and car routes from the mapped streets and paths.
// "Main" walks are an estimate: the paths that the most shortest walks between buildings share.
const WALKS = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway', 'bridleway', 'track']);
const CARS = {motorway: 2, trunk: 2, primary: 2, secondary: 2, tertiary: 2, residential: 1, unclassified: 1, living_street: 1, service: 0};
export const WALK_COLOR = '#e8590c', CAR_COLOR = '#2b4fb3';

const key = p => `${p[0]},${p[1]}`, gap = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1]);
const carRank = road => CARS[road.type.replace(/_link$/, '')];

// Part of segment a-b inside the study circle, or null.
export function clipSegment(a, b, radius) {
  const dx = b[0]-a[0], dy = b[1]-a[1], A = dx*dx+dy*dy, B = a[0]*dx+a[1]*dy, D = B*B-A*(a[0]*a[0]+a[1]*a[1]-radius*radius);
  if (!A || D <= 0) return null;
  const t0 = Math.max(0, (-B-Math.sqrt(D))/A), t1 = Math.min(1, (-B+Math.sqrt(D))/A);
  if (t0 >= t1) return null;
  const at = t => t === 0 ? a : t === 1 ? b : [a[0]+dx*t, a[1]+dy*t];
  return [at(t0), at(t1)];
}

// Cuts lines to the circle; each result keeps the fields of its line.
function clipLines(list, radius) {
  const result = [];
  for (const line of list) {
    let points = null;
    for (let i = 1; i < line.points.length; i++) {
      const part = clipSegment(line.points[i-1], line.points[i], radius);
      if (!part) { points = null; continue; }
      if (points && points.at(-1) === part[0]) points.push(part[1]); else result.push({...line, points: points = part});
    }
  }
  return result;
}

// Shortest walks from one node, then how many targets lie beyond each segment.
function shareWalks(graph, start, targets, use) {
  const {edges} = graph, n = edges.length, dist = new Float64Array(n).fill(Infinity), via = new Int32Array(n).fill(-1), from = new Int32Array(n).fill(-1), done = new Uint8Array(n), order = [];
  const heap = [[0, start]]; dist[start] = 0;
  while (heap.length) {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) { let c = 2*i+1; if (c >= heap.length) break; if (c+1 < heap.length && heap[c+1][0] < heap[c][0]) c++; if (heap[c][0] >= last[0]) break; heap[i] = heap[c]; i = c; }
      heap[i] = last;
    }
    const v = top[1];
    if (done[v]) continue;
    done[v] = 1; order.push(v);
    for (const [to, cost, id] of edges[v]) {
      const d = dist[v]+cost;
      if (d >= dist[to]) continue;
      dist[to] = d; via[to] = id; from[to] = v;
      let i = heap.length; const item = [d, to]; heap.push(item);
      while (i) { const p = (i-1) >> 1; if (heap[p][0] <= d) break; heap[i] = heap[p]; i = p; }
      heap[i] = item;
    }
  }
  const beyond = new Float64Array(n);
  for (let i = order.length-1; i > 0; i--) { const v = order[i]; beyond[v] += targets[v]; use[via[v]] += beyond[v]; beyond[from[v]] += beyond[v]; }
}

export function studyRoutes(roads, buildings, radius) {
  const open = roads.filter(r => r.path.length > 1 && !r.area), walks = open.filter(r => WALKS.has(r.type) && r.walkers !== 'closed'), cars = open.filter(r => carRank(r) !== undefined && r.cars !== 'closed');
  const ids = new Map(), at = [], graph = {edges: []}, segments = [];
  const node = p => { const k = key(p); let i = ids.get(k); if (i === undefined) { ids.set(k, i = at.length); at.push(p); graph.edges.push([]); } return i; };
  const reach = radius*1.15;
  const add = (road, street) => {
    for (let i = 1; i < road.path.length; i++) {
      const p = road.path[i-1], q = road.path[i], length = gap(p, q);
      if (!length || Math.hypot(...p) > reach || Math.hypot(...q) > reach) continue;
      const a = node(p), b = node(q), id = segments.length, cost = length*(street ? 1.5 : road.type === 'steps' ? 1.2 : 1); // paths are preferred to streets
      segments.push({road, street, i, length}); graph.edges[a].push([b, cost, id]); graph.edges[b].push([a, cost, id]);
    }
  };
  walks.filter(r => r.walkers !== 'limited').forEach(r => add(r, false));
  cars.filter(r => !/^(motorway|trunk)/.test(r.type)).forEach(r => add(r, true));

  // Every building of some size counts once, at the closest point of the network.
  const targets = new Float64Array(at.length);
  for (const b of buildings) {
    const area = Math.abs(b.outline.reduce((s, p, i) => { const q = b.outline[(i+1)%b.outline.length]; return s+p[0]*q[1]-q[0]*p[1]; }, 0)/2);
    if (area < 80) continue;
    let best = 45, found = -1;
    at.forEach((p, i) => { if (Math.abs(p[0]-b.outline[0][0]) > 250 || Math.abs(p[1]-b.outline[0][1]) > 250) return; for (const q of b.outline) { const d = gap(p, q); if (d < best) { best = d; found = i; } } });
    if (found >= 0) targets[found]++;
  }
  // So does each place where paths leave the study area, one per 60 m of its edge.
  const gates = [];
  for (const s of segments) {
    const p = s.road.path[s.i-1], q = s.road.path[s.i];
    if ((Math.hypot(...p) > radius) === (Math.hypot(...q) > radius) || gates.some(g => gap(g, p) < 60)) continue;
    gates.push(p); targets[ids.get(key(p))]++;
  }
  const use = new Float64Array(segments.length);
  targets.forEach((count, i) => { if (count) shareWalks(graph, i, targets, use); });

  // The busiest tenth of the path length is "main", the next quarter "secondary".
  const ranked = segments.map((s, id) => id).filter(id => !segments[id].street && use[id] > 0).sort((a, b) => use[b]-use[a]);
  const total = segments.reduce((sum, s) => sum+(s.street ? 0 : s.length), 0);
  let run = 0, main = Infinity, second = Infinity;
  for (const id of ranked) { run += segments[id].length; if (run <= total*.1) main = use[id]; if (run <= total*.35) second = use[id]; }
  const walking = [], byRoad = new Map();
  segments.forEach((s, id) => { if (!byRoad.has(s.road)) byRoad.set(s.road, new Map()); byRoad.get(s.road).set(s.i, use[id] >= main ? 2 : use[id] >= second ? 1 : 0); });
  for (const road of [...walks, ...cars]) {
    const street = !WALKS.has(road.type), sizes = byRoad.get(road);
    let line = null;
    for (let i = 1; i < road.path.length; i++) {
      const size = sizes?.get(i) ?? 0;
      if (street && !size) { line = null; continue; }
      if (line?.size === size) line.points.push(road.path[i]);
      else walking.push(line = {points: [road.path[i-1], road.path[i]], size, street, steps: road.type === 'steps', crossing: road.footway === 'crossing'});
    }
  }
  walking.sort((a, b) => a.size-b.size);
  const driving = cars.map(r => ({points: r.oneway === -1 ? [...r.path].reverse() : r.path, size: carRank(r), oneway: !!r.oneway, limited: r.cars === 'limited', name: r.name, width_m: r.width_m})).sort((a, b) => a.size-b.size);
  const walkLines = clipLines(walking, radius), carLines = clipLines(driving, radius);
  const lengthOf = list => list.reduce((sum, l) => sum+l.points.reduce((s, p, i) => i ? s+gap(p, l.points[i-1]) : 0, 0), 0);
  const crossings = [];
  for (const r of walks) if (r.footway === 'crossing') { const p = middle(r.path); if (Math.hypot(...p.at) < radius && !crossings.some(c => gap(c.at, p.at) < 6)) crossings.push(p); }
  return {walks: walkLines, cars: carLines, crossings, arrows: onewayArrows(carLines, radius*.12), places: targets.reduce((a, b) => a+b, 0),
    walk_m: lengthOf(walkLines.filter(l => !l.street)), main_walk_m: lengthOf(walkLines.filter(l => l.size === 2)), car_m: lengthOf(carLines), main_car_m: lengthOf(carLines.filter(l => l.size === 2)), oneway_m: lengthOf(carLines.filter(l => l.oneway))};
}

// Middle of a line, with its direction and length.
export function middle(points, share = .5) {
  const length = points.reduce((s, p, i) => i ? s+gap(p, points[i-1]) : 0, 0);
  let left = length*share;
  for (let i = 1; i < points.length; i++) {
    const d = gap(points[i], points[i-1]);
    if (d >= left && d > 0) { const t = left/d, a = points[i-1], b = points[i]; return {at: [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t], direction: [(b[0]-a[0])/d, (b[1]-a[1])/d], length}; }
    left -= d;
  }
  return {at: points.at(-1), direction: [1, 0], length};
}

export function onewayArrows(cars, spacing) {
  const result = [];
  for (const line of cars) {
    if (!line.oneway) continue;
    const {length} = middle(line.points), count = Math.max(1, Math.round(length/spacing));
    if (length < 8) continue;
    for (let i = 0; i < count; i++) { const m = middle(line.points, (i+.5)/count); if (!result.some(r => gap(r.at, m.at) < spacing*.3)) result.push(m); }
  }
  return result;
}

// Where routes cross the boundary of the selected area. Nearby points are merged.
export function siteEntries(routes, polygon, merge) {
  const find = list => {
    const found = [];
    for (const line of [...list].sort((a, b) => b.size-a.size)) for (let i = 1; i < line.points.length; i++) {
      const p = line.points[i-1], q = line.points[i];
      polygon.forEach((a, k) => {
        const b = polygon[(k+1)%polygon.length], rx = q[0]-p[0], ry = q[1]-p[1], sx = b[0]-a[0], sy = b[1]-a[1], cross = rx*sy-ry*sx;
        if (!cross) return;
        const t = ((a[0]-p[0])*sy-(a[1]-p[1])*sx)/cross, u = ((a[0]-p[0])*ry-(a[1]-p[1])*rx)/cross;
        if (t < 0 || t > 1 || u < 0 || u > 1) return;
        const at = [p[0]+rx*t, p[1]+ry*t], l = Math.hypot(sx, sy);
        const turn = Math.sign(polygon.reduce((s, c, j) => { const d = polygon[(j+1)%polygon.length]; return s+c[0]*d[1]-d[0]*c[1]; }, 0)) || 1;
        if (!found.some(f => gap(f.at, at) < merge)) found.push({at, inward: [-sy/l*turn, sx/l*turn], size: line.size});
      });
    }
    return found;
  };
  return {walks: find(routes.walks.filter(l => !l.street)), cars: find(routes.cars)};
}
