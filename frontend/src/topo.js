// Fine site topography: contour polylines, runoff arrows and DXF export.
// Coordinates are local [east, north] meters and real elevations in meters.
import { pointInPolygon } from './runoff.js';
import { feet, meters } from './units.js';

const MIN_LOOP = 12; // m; smaller closed rings are bumps of a few feet, not landform

// Contour polylines inside the polygon. Marching triangles: every crossing sits on one
// numbered grid edge, so neighbouring pieces join exactly.
export function siteContours(topo, polygon, intervalFeet = 1) {
  const {nx, ny, step_m: step, min_east: e0, min_north: n0, elevations_m: z} = topo, interval = meters(intervalFeet);
  const levels = new Map();
  const cross = (level, i, j, type, low) => {
    const t = (level-z[i])/(z[j]-z[i]), xi = i%nx, yi = Math.floor(i/nx), xj = j%nx, yj = Math.floor(j/nx);
    return {id: low*3+type, p: [e0+(xi+(xj-xi)*t)*step, n0+(yi+(yj-yi)*t)*step]};
  };
  const triangle = edges => {
    const values = edges.map(([i]) => z[i]);
    if (values.some(v => v == null)) return;
    const low = Math.min(...values), high = Math.max(...values);
    for (let k = Math.ceil(low/interval); k*interval <= high; k++) {
      const level = k*interval, ends = [];
      for (const [i, j, type, base] of edges) if ((z[i] >= level) !== (z[j] >= level)) ends.push(cross(level, i, j, type, base));
      if (ends.length !== 2 || !pointInPolygon([(ends[0].p[0]+ends[1].p[0])/2, (ends[0].p[1]+ends[1].p[1])/2], polygon)) continue;
      if (!levels.has(k)) levels.set(k, []);
      levels.get(k).push(ends);
    }
  };
  for (let r = 0; r < ny-1; r++) for (let c = 0; c < nx-1; c++) {
    // Edge types: 0 along a row, 1 along a column, 2 diagonal.
    const a = r*nx+c, b = a+1, d = a+nx, f = d+1;
    triangle([[a, d, 1, a], [d, b, 2, a], [b, a, 0, a]]);
    triangle([[b, d, 2, a], [d, f, 0, d], [f, b, 1, b]]);
  }
  const lines = [];
  for (const [k, segments] of levels) {
    for (const {points, closed} of joinSegments(segments)) {
      let length = 0;
      for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0]-points[i-1][0], points[i][1]-points[i-1][1]);
      if (closed && length < MIN_LOOP) continue;
      lines.push({feet: k*intervalFeet, elevation: k*interval, index: k%5 === 0, closed, length, points});
    }
  }
  return lines.sort((a, b) => a.feet-b.feet);
}

function joinSegments(segments) {
  const at = new Map(), used = new Uint8Array(segments.length), result = [];
  segments.forEach((s, i) => s.forEach(end => at.has(end.id) ? at.get(end.id).push(i) : at.set(end.id, [i])));
  const walk = id => {
    const points = [];
    for (;;) {
      const next = at.get(id).find(i => !used[i]);
      if (next === undefined) return {points, id};
      used[next] = 1;
      const [a, b] = segments[next], end = a.id === id ? b : a;
      points.push(end.p); id = end.id;
    }
  };
  segments.forEach((s, i) => {
    if (used[i]) return;
    used[i] = 1;
    const ahead = walk(s[1].id), closed = ahead.id === s[0].id, behind = closed ? {points: []} : walk(s[0].id);
    result.push({closed, points: [...behind.points.reverse(), s[0].p, s[1].p, ...ahead.points]});
  });
  return result;
}

export function elevationAt(topo, east, north) {
  const {nx, ny, step_m: step, min_east: e0, min_north: n0, elevations_m: z} = topo;
  const x = (east-e0)/step, y = (north-n0)/step, c = Math.min(nx-2, Math.floor(x)), r = Math.min(ny-2, Math.floor(y));
  if (x < 0 || y < 0 || x > nx-1 || y > ny-1) return null;
  const i = r*nx+c, a = x-c, b = y-r, v = [z[i], z[i+1], z[i+nx], z[i+nx+1]];
  return v.some(q => q == null) ? null : (1-b)*((1-a)*v[0]+a*v[1])+b*((1-a)*v[2]+a*v[3]);
}

const FLAT = .005; // below 0.5% the direction is within the noise of the scan

// Arrows pointing straight downhill (across the contours), on an even grid inside the
// site. Roofs drain through gutters, so arrows are left out inside building outlines.
export function runoffArrows(topo, polygon, area, outlines = []) {
  const spacing = Math.max(5, Math.sqrt(area/70)), reach = Math.max(topo.step_m, spacing/3), arrows = [];
  const xs = polygon.map(p => p[0]), ys = polygon.map(p => p[1]);
  let flat = 0;
  for (let n = Math.min(...ys)+spacing/2; n < Math.max(...ys); n += spacing) for (let e = Math.min(...xs)+spacing/2; e < Math.max(...xs); e += spacing) {
    if (!pointInPolygon([e, n], polygon) || outlines.some(o => pointInPolygon([e, n], o))) continue;
    const [w, x, s, t] = [[-reach, 0], [reach, 0], [0, -reach], [0, reach]].map(([a, b]) => elevationAt(topo, e+a, n+b));
    if ([w, x, s, t].some(v => v == null)) continue;
    const de = (w-x)/(2*reach), dn = (s-t)/(2*reach), slope = Math.hypot(de, dn);
    if (slope < FLAT) { flat++; continue; }
    arrows.push({at: [e, n], direction: [de/slope, dn/slope], slope});
  }
  return {arrows, flat, length: spacing*.62};
}

// The ends of an arrow's shaft and head, as [east, north].
export function arrowShape({at: [e, n], direction: [x, y]}, length) {
  const h = length/2, head = length*.36, wide = head*.55, tip = [e+x*h, n+y*h], neck = [tip[0]-x*head, tip[1]-y*head];
  return {tail: [e-x*h, n-y*h], neck, tip, left: [neck[0]-y*wide, neck[1]+x*wide], right: [neck[0]+y*wide, neck[1]-x*wide]};
}

// AutoCAD R12 DXF in feet: X = east, Y = north of the study center, Z = real elevation.
export function siteDxf(lines, {arrows, length}, topo, polygon) {
  const out = [], put = (...pairs) => { for (let i = 0; i < pairs.length; i += 2) out.push(pairs[i], pairs[i+1]); };
  const f = v => feet(v).toFixed(3);
  const polyline = (layer, points, closed) => {
    put(0, 'POLYLINE', 8, layer, 66, 1, 10, 0, 20, 0, 30, 0, 70, 8+(closed ? 1 : 0));
    for (const [x, y, z] of points) put(0, 'VERTEX', 8, layer, 10, f(x), 20, f(y), 30, f(z), 70, 32);
    put(0, 'SEQEND', 8, layer);
  };
  const layers = [['CONTOUR_1FT', 34], ['CONTOUR_INDEX_5FT', 32], ['RUNOFF_ARROWS', 5], ['SITE_BOUNDARY', 1]];
  put(999, topo.note, 0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 2, 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, layers.length);
  for (const [name, color] of layers) put(0, 'LAYER', 2, name, 70, 0, 62, color, 6, 'CONTINUOUS');
  put(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const line of lines) polyline(line.index ? 'CONTOUR_INDEX_5FT' : 'CONTOUR_1FT', (line.closed ? line.points.slice(0, -1) : line.points).map(p => [...p, line.elevation]), line.closed);
  for (const arrow of arrows) {
    const ground = elevationAt(topo, ...arrow.at), s = arrowShape(arrow, length), lift = p => [...p, elevationAt(topo, ...p) ?? ground];
    polyline('RUNOFF_ARROWS', [s.tail, s.tip].map(lift)); polyline('RUNOFF_ARROWS', [s.left, s.tip, s.right].map(lift));
  }
  const edge = polygon.map(p => elevationAt(topo, ...p)), known = edge.filter(v => v != null), mean = known.reduce((a, b) => a+b, 0)/(known.length || 1);
  polyline('SITE_BOUNDARY', polygon.map((p, i) => [...p, edge[i] ?? mean]), true);
  put(0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n')+'\r\n';
}
