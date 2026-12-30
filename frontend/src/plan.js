// A black and white plan of the site and its surroundings, as lines: the drawing on the page and the Rhino file use the same ones.
// Coordinates are local [east, north] meters from the study center.
import ClipperLib from 'clipper-lib';
import { clip } from './clip.js';
import { pointInPolygon } from './runoff.js';
import { siteContours } from './topo.js';
import { feet } from './units.js';

const MM = 1000, {ClipType, PolyType, PolyFillType, JoinType, EndType} = ClipperLib, NOT_BUILT = new Set(['construction', 'proposed', 'corridor', 'elevator']), PATHS = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway', 'bridleway']), CURB = .15, isPath = r => PATHS.has(r.type);
// Line weights are in meters on the ground, so that the drawing looks the same at every size.
export const PLAN_LAYERS = {
  Contours: ['#c3c9ca', .1], Lawns: ['#c4c9ca', .1], Trees: ['#9aa1a3', .12], Paths: ['#6d7577', .13], Crosswalks: ['#8b9294', .12], Streets: ['#3f474a', .2], Steps: ['#3a4144', .1],
  Fences: ['#9aa1a3', .1], Hedges: ['#9aa1a3', .1], Walls: ['#1f2629', .22], Water: ['#6d7577', .14], Equipment: ['#6d7577', .1], Buildings: ['#0c1113', .42], 'Proposed design': ['#d9381e', .5], Doors: ['#0c1113', .1], 'Site boundary': ['#d9381e', .35],
};

const inMm = ring => ring.map(([x, y]) => ({X: Math.round(x*MM), Y: Math.round(y*MM)})), inM = ring => ring.map(p => [p.X/MM, p.Y/MM]);
function combine(type, subject, other = []) {
  const c = new ClipperLib.Clipper(), out = new ClipperLib.Paths(), fill = PolyFillType.pftNonZero;
  c.AddPaths(subject, PolyType.ptSubject, true); if (other.length) c.AddPaths(other, PolyType.ptClip, true);
  c.Execute(type, out, fill, fill); return out;
}
const union = paths => combine(ClipType.ctUnion, paths), minus = (a, b) => b.length ? combine(ClipType.ctDifference, a, b) : a;
const solid = rings => rings.map(inMm).map(r => ClipperLib.Clipper.Orientation(r) ? r : r.reverse());
function grow(paths, meters, join, end) { const o = new ClipperLib.ClipperOffset(2, 10), out = new ClipperLib.Paths(); o.AddPaths(paths, join, end); o.Execute(out, meters*MM); return out; }
// Rounds the inside corners where streets or paths meet, without filling islands or narrow gaps.
function roundCorners(paths, r) {
  const closed = grow(grow(paths, r, JoinType.jtRound, EndType.etClosedPolygon), -r, JoinType.jtRound, EndType.etClosedPolygon);
  const added = minus(closed, paths).filter(p => { const a = ClipperLib.Clipper.Area(p); return a > 0 && a < 1.2*r*r*MM*MM; });
  return union([...paths, ...grow(added, .01, JoinType.jtMiter, EndType.etClosedPolygon)]);
}
// The pieces of open lines outside some areas (rings that do not overlap, holes included).
// Clipper is not used here: with open lines it can loop forever.
function outside(lines, areas) {
  if (!areas.length || !lines.length) return lines;
  const size = 4, rows = new Map(), row = y => Math.floor(y/size);
  for (const area of areas) { const r = inM(area); r.forEach((a, i) => { const b = r[(i+1)%r.length], e = [a[0], a[1], b[0], b[1]]; for (let k = row(Math.min(a[1], b[1])); k <= row(Math.max(a[1], b[1])); k++) { if (!rows.has(k)) rows.set(k, []); rows.get(k).push(e); } }); }
  const covered = (x, y) => { let hit = false; for (const [ax, ay, bx, by] of rows.get(row(y)) || []) if ((ay > y) !== (by > y) && x < (bx-ax)*(y-ay)/(by-ay)+ax) hit = !hit; return hit; };
  const result = [];
  for (const line of lines) {
    let piece = null;
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i-1], dx = line[i][0]-x, dy = line[i][1]-y, stops = [0, 1], w = Math.min(x, x+dx), e = Math.max(x, x+dx);
      for (let k = row(Math.min(y, y+dy)); k <= row(Math.max(y, y+dy)); k++) for (const [ax, ay, bx, by] of rows.get(k) || []) {
        if ((ax < w && bx < w) || (ax > e && bx > e)) continue;
        const ex = bx-ax, ey = by-ay, d = dx*ey-dy*ex; if (!d) continue;
        const t = ((ax-x)*ey-(ay-y)*ex)/d, u = ((ax-x)*dy-(ay-y)*dx)/d; if (t > 0 && t < 1 && u >= 0 && u <= 1) stops.push(t);
      }
      stops.sort((a, b) => a-b);
      const at = t => t === 0 ? line[i-1] : t === 1 ? line[i] : [x+dx*t, y+dy*t];
      for (let k = 1; k < stops.length; k++) {
        const a = stops[k-1], b = stops[k]; if (b-a < 1e-9) continue;
        if (covered(x+dx*(a+b)/2, y+dy*(a+b)/2)) piece = null;
        else if (piece) piece.push(at(b)); else result.push(piece = [at(a), at(b)]);
      }
    }
  }
  return result;
}

// A line next to another one, to its left.
function beside(path, offset) {
  return path.map((p, i) => { const a = path[Math.max(0, i-1)], b = path[Math.min(path.length-1, i+1)], l = Math.hypot(b[0]-a[0], b[1]-a[1]) || 1; return [p[0]-(b[1]-a[1])/l*offset, p[1]+(b[0]-a[0])/l*offset]; });
}

// Treads across a flight of steps. Their number is not mapped, so they are spaced evenly.
function treads(path, width) {
  const lines = [], step = .4; let rest = step/2;
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i-1], dx = path[i][0]-x, dy = path[i][1]-y, l = Math.hypot(dx, dy); if (!l) continue;
    for (; rest < l; rest += step) { const p = [x+dx*rest/l, y+dy*rest/l], n = [-dy/l*width/2, dx/l*width/2]; lines.push([[p[0]+n[0], p[1]+n[1]], [p[0]-n[0], p[1]-n[1]]]); }
    rest -= l;
  }
  return lines;
}

// The point of an outline farthest from its walls, and the free width there.
function labelSpot(outline, box) {
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]), [w, s, e, n] = [Math.max(box[0], Math.min(...xs)), Math.max(box[1], Math.min(...ys)), Math.min(box[2], Math.max(...xs)), Math.min(box[3], Math.max(...ys))];
  let best = null;
  for (let j = 1; j < 24; j++) for (let i = 1; i < 24; i++) {
    const p = [w+(e-w)*i/24, s+(n-s)*j/24]; if (!pointInPolygon(p, outline)) continue;
    let left = p[0], right = p[0]; while (left > w && pointInPolygon([left-.5, p[1]], outline)) left -= .5; while (right < e && pointInPolygon([right+.5, p[1]], outline)) right += .5;
    const gap = Math.min(...outline.map((a, k) => { const b = outline[(k+1)%outline.length], dx = b[0]-a[0], dy = b[1]-a[1], t = Math.max(0, Math.min(1, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy || 1))); return Math.hypot(p[0]-a[0]-t*dx, p[1]-a[1]-t*dy); }));
    const wide = right-left, score = Math.min(wide, 45)+3*Math.min(gap, 6);
    if (!best || score > best.score) best = {score, wide, gap, at: [(left+right)/2, p[1]]};
  }
  return best;
}
// Splits a name over lines and picks the size that fits the building.
function label(name, spot) {
  const words = name.toUpperCase().split(/\s+/);
  let best = null;
  for (let rows = 1; rows <= Math.min(3, words.length); rows++) {
    const limit = Math.ceil(words.join(' ').length/rows), lines = ['']; for (const w of words) { const last = lines.at(-1); if (last && `${last} ${w}`.length > limit+3 && lines.length < rows) lines.push(w); else lines[lines.length-1] = last ? `${last} ${w}` : w; }
    const size = Math.min(2.2, spot.wide*.9/(Math.max(...lines.map(l => l.length))*.68), spot.gap*2/(lines.length*1.25));
    if (!best || size > best.size+.05) best = {lines, size};
  }
  return best.size >= .9 ? {...best, at: spot.at} : null;
}

export function planModel({ siteModel, details, topo, points, box, interval }) {
  const near = ([x, y]) => x > box[0]-30 && x < box[2]+30 && y > box[1]-30 && y < box[3]+30, touches = list => list.some(near) || list.some((p, i) => i && clip([list[i-1], p], box, [0, 0]).length);
  const lines = {}, put = (layer, list) => { for (const l of list) if (l.length > 1) for (const piece of clip(l, box, [0, 0])) (lines[layer] ??= []).push(piece); }, ring = r => [...r, r[0]], rings = paths => paths.map(inM).map(ring);
  const buildings = siteModel.buildings.filter(b => b.outline?.length > 2 && touches(ring(b.outline))), walls = union(solid(buildings.map(b => b.outline)));

  // Streets and surface parking become one paved area, paths and sidewalks another.
  const roads = siteModel.roads.filter(r => r.path.length > 1 && r.width_m > 0 && !r.tunnel && !NOT_BUILT.has(r.type) && touches(r.path));
  const strip = (r, end) => grow([inMm(r.path)], r.width_m/2, JoinType.jtRound, end), areaOf = r => r.path.length > 3 ? solid([r.path]) : [];
  const streets = [], paths = [], stairs = [], crossings = [];
  for (const r of roads) {
    if (r.area) (isPath(r) ? paths : streets).push(...areaOf(r));
    else if (r.type === 'steps') stairs.push(r);
    else if (r.footway === 'crossing') crossings.push(r);
    else if (isPath(r)) paths.push(...strip(r, EndType.etOpenRound));
    else streets.push(...strip(r, EndType.etOpenRound));
  }
  for (const r of roads) if (!r.area && !isPath(r)) for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const walk = r.sidewalks?.[side]; if (walk?.status !== 'attached') continue;
    paths.push(...grow([inMm(beside(r.path, sign*(r.width_m/2+CURB+(walk.verge_m || 0)+walk.width_m/2)))], walk.width_m/2, JoinType.jtMiter, EndType.etOpenButt));
  }
  const areas = (details?.areas || []).filter(a => touches(ring(a.points))), flight = union(stairs.flatMap(r => strip(r, EndType.etOpenButt)));
  const paved = minus(roundCorners(union([...streets, ...solid(areas.filter(a => a.kind === 'parking').map(a => a.points))]), 2.5), walls);
  const walks = minus(minus(roundCorners(union(paths), .8), union([...paved, ...flight])), walls);
  const tidy = list => list.filter(p => Math.abs(ClipperLib.Clipper.Area(p)) > .4*MM*MM);
  // Where a path meets a street both share an edge; it is drawn once, as the street.
  const band = grow(paved, .04, JoinType.jtMiter, EndType.etClosedPolygon);
  put('Streets', outside(rings(tidy(paved)), grow(walls, .04, JoinType.jtMiter, EndType.etClosedPolygon)));
  put('Paths', outside(rings(tidy(walks)), union([...band, ...grow(walls, .04, JoinType.jtMiter, EndType.etClosedPolygon)])));
  put('Crosswalks', crossings.flatMap(r => [1, -1].map(k => beside(r.path, k*r.width_m/2))));
  put('Steps', outside([...rings(flight), ...stairs.flatMap(r => treads(r.path, r.width_m))], walls));

  const lawnEdges = areas.filter(a => a.kind === 'lawn').map(a => ring(a.points));
  put('Lawns', [paved, walks, flight].reduce((list, area) => outside(list, grow(area, .6, JoinType.jtMiter, EndType.etClosedPolygon)), outside(lawnEdges, walls)));
  for (const [kind, layer] of [['water', 'Water'], ['equipment', 'Equipment']]) put(layer, areas.filter(a => a.kind === kind).map(a => ring(a.points)));
  for (const [kind, layer] of [['wall', 'Walls'], ['fence', 'Fences'], ['hedge', 'Hedges']]) put(layer, (details?.lines || []).filter(l => l.kind === kind).map(l => l.points));
  for (const b of buildings) put(b.proposed ? 'Proposed design' : 'Buildings', [ring(b.outline)]);

  const inside = ([x, y]) => x > box[0] && x < box[2] && y > box[1] && y < box[3], frame = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]], contours = [];
  if (topo) {
    const heights = new Map(); for (const c of siteContours(topo, frame, interval)) { if (!heights.has(c.feet)) heights.set(c.feet, []); heights.get(c.feet).push(c.closed ? ring(c.points) : c.points); }
    for (const [level, list] of heights) for (const p of outside(list, walls)) contours.push({feet: level, points: p});
  }
  put('Contours', contours.map(c => c.points));
  const levels = [], length = p => p.reduce((s, q, i) => i ? s+Math.hypot(q[0]-p[i-1][0], q[1]-p[i-1][1]) : 0, 0);
  for (const c of [...contours].sort((a, b) => length(b.points)-length(a.points))) for (const share of [.5, .2, .8]) {
    const at = c.points[Math.floor((c.points.length-1)*share)];
    if (length(c.points) < 18 || !(at[0] > box[0]+5 && at[0] < box[2]-5 && at[1] > box[1]+3 && at[1] < box[3]-3) || levels.some(q => Math.hypot(q.at[0]-at[0], q.at[1]-at[1]) < (q.feet === c.feet ? 55 : 14))) continue;
    levels.push({at, feet: c.feet});
  }

  // A door is a small triangle that points into the building.
  const doors = [];
  for (const p of (details?.entrances || []).filter(inside)) {
    let best = null;
    for (const b of buildings) b.outline.forEach((a, i) => {
      const q = b.outline[(i+1)%b.outline.length], dx = q[0]-a[0], dy = q[1]-a[1], l = Math.hypot(dx, dy); if (l < .05) return;
      const t = Math.max(0, Math.min(1, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(l*l))), at = [a[0]+dx*t, a[1]+dy*t], d = Math.hypot(p[0]-at[0], p[1]-at[1]);
      if (d < 1.5 && (!best || d < best.d)) { let n = [-dy/l, dx/l]; if (!pointInPolygon([a[0]+dx/2+n[0]*.1, a[1]+dy/2+n[1]*.1], b.outline)) n = [-n[0], -n[1]]; best = {d, at, n}; }
    });
    if (best) { const {at: [x, y], n: [a, b]} = best, k = .75; doors.push([[x+a*k*1.5, y+b*k*1.5], [x-b*k, y+a*k], [x+b*k, y-a*k]]); }
  }
  put('Site boundary', [ring(points)]);
  const labels = buildings.filter(b => b.name || b.proposed).map(b => { const spot = labelSpot(b.outline, box); return spot && label(b.proposed ? 'Proposed building' : b.name, spot); }).filter(Boolean);
  const trees = (siteModel.trees || []).filter(t => inside(t.position)).map(t => ({at: t.position, radius: t.crown_diameter_m/2}));
  return {box, lines, trees, doors, levels, labels, fills: buildings.map(b => ({outline: b.outline, proposed: b.proposed}))};
}

// The same drawing for Rhino, flat at elevation 0. X and Y match the section model and the contour DXF.
export function planItems(plan) {
  const items = [];
  for (const [layer, list] of Object.entries(plan.lines)) for (const l of list) { const closed = l.length > 3 && Math.hypot(l[0][0]-l.at(-1)[0], l[0][1]-l.at(-1)[1]) < .002; items.push({type: 'line', layer, name: layer, closed, points: closed ? l.slice(0, -1) : l}); }
  for (const t of plan.trees) items.push({type: 'circle', layer: 'Trees', name: 'Tree', at: t.at, radius: t.radius});
  for (const d of plan.doors) items.push({type: 'line', layer: 'Doors', name: 'Door', closed: true, points: d});
  for (const l of plan.labels) items.push({type: 'text', layer: 'Building names', name: l.lines.join(' '), at: l.at});
  for (const l of plan.levels) items.push({type: 'text', layer: 'Contour heights', name: `${l.feet} ft`, at: l.at});
  return {items, flat: true, place: ([e, n]) => [feet(e), feet(n), 0], colors: {...Object.fromEntries(Object.entries(PLAN_LAYERS).map(([k, [color]]) => [k, color])), 'Building names': '#0c1113', 'Contour heights': '#8b9294'}};
}
