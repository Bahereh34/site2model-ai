// The 3D model cut open at a section, as a native Rhino file (.3dm).
// Unlike the clipped view on screen, everything in front of the cut is really removed.
// Units are feet: X = east, Y = north of the study center, Z = real elevation, the same as the contour DXF.
import ClipperLib from 'clipper-lib';
import * as THREE from 'three';
import { buildRoads } from './roads.jsx';
import { cutAxes } from './section.jsx';
import { shape } from './trees.jsx';
import { feet } from './units.js';

const LAYERS = {
  'Cut lines': '#d9381e', 'Site boundary': '#d9381e', Ground: '#a58d6c', Buildings: '#d8d6cc', 'Proposed design': '#ec9b54', Streets: '#5d686f', 'Unpaved roads': '#a3927a',
  Curbs: '#b9bcb6', Sidewalks: '#cfc9ba', Paths: '#d2b083', Steps: '#b77b5b', Crosswalks: '#e6e7e3', 'Tree trunks': '#7a5c43', 'Tree crowns': '#5f8f58',
};
const ROAD_LAYERS = {road: 'Streets', local: 'Streets', unpaved: 'Unpaved roads', edge: 'Curbs', sidewalk: 'Sidewalks', path: 'Paths', steps: 'Steps', crossing: 'Crosswalks'};
const MM = 1000, EPS = 1e-6;

// Collects triangles and quads; points that coincide become one vertex, so that solids are closed.
function mesher() {
  const points = [], faces = [], index = new Map();
  const id = p => { const key = p.map(v => Math.round(v*1e4)).join(); if (!index.has(key)) { index.set(key, points.length); points.push(p); } return index.get(key); };
  return {points, faces, add: (...corners) => { const f = corners.map(id); if (new Set(f).size === f.length) faces.push(f); }};
}
// The part of a flat convex face behind the cut, in [u, depth, z].
function behind(face) {
  const result = [];
  face.forEach((p, i) => {
    const q = face[(i+1)%face.length];
    if (p[1] >= 0) result.push(p);
    if ((p[1] > 0 && q[1] < 0) || (p[1] < 0 && q[1] > 0)) { const t = p[1]/(p[1]-q[1]); result.push([p[0]+(q[0]-p[0])*t, 0, p[2]+(q[2]-p[2])*t]); }
  });
  return result;
}
const fan = (mesh, face) => { for (let i = 2; i < face.length; i++) mesh.add(face[0], face[i-1], face[i]); };

// Cuts a closed convex solid and closes it again with a flat face.
function cutConvex(triangles) {
  const mesh = mesher(), rim = [];
  const cut = triangles.some(t => t.some(p => p[1] < 0));
  for (const t of triangles) {
    const face = behind(t); if (face.length < 3) continue;
    fan(mesh, face);
    if (cut) rim.push(...face.filter(p => Math.abs(p[1]) < EPS));
  }
  if (rim.length > 2) {
    const u = rim.reduce((s, p) => s+p[0], 0)/rim.length, z = rim.reduce((s, p) => s+p[2], 0)/rim.length, seen = new Set();
    const ring = rim.map(p => ({p, a: Math.atan2(p[2]-z, p[0]-u)})).sort((a, b) => a.a-b.a).map(q => q.p).filter(p => { const k = `${Math.round(p[0]*1e4)},${Math.round(p[2]*1e4)}`; return !seen.has(k) && seen.add(k); });
    fan(mesh, ring);
  }
  return mesh;
}

// Footprints behind the cut, as [{outer, holes}] in [u, depth].
function cutFootprint(part, axes, far) {
  const path = ring => ring.map(p => ({X: Math.round(axes.u(p)*MM), Y: Math.round(axes.depth(p)*MM)}));
  const big = 1e7, clipper = new ClipperLib.Clipper(), tree = new ClipperLib.PolyTree(), odd = ClipperLib.PolyFillType.pftEvenOdd;
  clipper.StrictlySimple = true;
  clipper.AddPaths([part.outline, ...(part.holes || [])].map(path), ClipperLib.PolyType.ptSubject, true);
  clipper.AddPath([{X: -big, Y: 0}, {X: big, Y: 0}, {X: big, Y: Math.round(far*MM)+big}, {X: -big, Y: Math.round(far*MM)+big}], ClipperLib.PolyType.ptClip, true);
  clipper.Execute(ClipperLib.ClipType.ctIntersection, tree, odd, odd);
  const ring = r => r.map(p => [p.X/MM, p.Y/MM]);
  return ClipperLib.JS.PolyTreeToExPolygons(tree).filter(x => Math.abs(ClipperLib.Clipper.Area(x.outer)) > .05*MM*MM).map(x => ({outer: ring(x.outer), holes: x.holes.filter(h => h.length > 2).map(ring)}));
}

// Everything behind the cut, as a list of solids, meshes and lines in meters: [u, depth, height].
export function sectionModel(local, cut, heightAt, fallback) {
  const axes = cutAxes(cut), [u0, u1] = axes.range(local.box), across = axes.across(local.box), far = cut.along === 'we' ? across[1]-cut.at : cut.at-across[0];
  const z = (u, d) => heightAt(...axes.at(u, d)), items = [], toCut = ([e, n, h]) => [axes.u([e, n]), axes.depth([e, n]), h], scene = p => toCut([p[0], -p[2], p[1]]);
  const add = (type, layer, name, data) => items.push({type, layer, name, ...data});
  const mesh = (layer, name, m) => m.faces.length && add('mesh', layer, name, {points: m.points, faces: m.faces});

  // The ground: a closed block, with its cut face at depth 0.
  const base = -Math.max(4, local.half*.05), step = Math.max(2*local.half/(local.terrain.n-1), Math.max(u1-u0, far)/250), nu = Math.ceil((u1-u0)/step), nd = Math.max(1, Math.ceil(far/step));
  const at = (i, j) => { const u = u0+(u1-u0)*i/nu, d = far*j/nd; return [u, d, z(u, d)]; }, down = p => [p[0], p[1], base], ground = mesher();
  for (let j = 0; j < nd; j++) for (let i = 0; i < nu; i++) ground.add(at(i, j), at(i+1, j), at(i+1, j+1), at(i, j+1));
  const rim = [...Array.from({length: nu}, (_, i) => at(i, 0)), ...Array.from({length: nd}, (_, j) => at(nu, j)), ...Array.from({length: nu}, (_, i) => at(nu-i, nd)), ...Array.from({length: nd}, (_, j) => at(0, nd-j))];
  rim.forEach((p, i) => { const q = rim[(i+1)%rim.length]; ground.add(down(p), down(q), q, p); ground.add([(u0+u1)/2, far/2, base], down(q), down(p)); });
  mesh('Ground', 'Ground', ground);
  add('line', 'Cut lines', 'Ground cut', {closed: true, points: [...Array.from({length: nu+1}, (_, i) => at(i, 0)), [u1, 0, base], [u0, 0, base]]});

  // Buildings stand on the same levels as in the 3D view.
  for (const b of local.buildings) {
    if (b.outline.length < 3) continue;
    const middle = [0, 1].map(k => b.outline.reduce((s, p) => s+p[k], 0)/b.outline.length), level = heightAt(...middle), low = Math.min(level, ...b.outline.map(p => heightAt(...p)));
    const parts = b.parts?.length ? b.parts : [{outline: b.outline, base_m: 0, top_m: b.height_m ?? fallback}], name = b.name || (b.proposed ? 'Proposed design' : 'Building');
    const notes = {Height: b.height_m == null ? 'assumed' : b.height_source || 'recorded', Source: String(b.id ?? '')};
    for (const part of parts) {
      const bottom = part.base_m > 0 ? level+part.base_m : low, top = level+part.top_m;
      if (top-bottom < .05) continue;
      for (const form of cutFootprint(part, axes, far)) {
        add('solid', b.proposed ? 'Proposed design' : 'Buildings', name, {...form, bottom, top, notes});
        for (const ring of [form.outer, ...form.holes]) ring.forEach((p, i) => { const q = ring[(i+1)%ring.length]; if (p[1] === 0 && q[1] === 0 && Math.abs(p[0]-q[0]) > .01) add('line', 'Cut lines', `${name} cut`, {closed: true, points: [[p[0], 0, bottom], [q[0], 0, bottom], [q[0], 0, top], [p[0], 0, top]]}); });
      }
    }
  }

  // Streets and paths are thin surfaces on the ground.
  const roads = {};
  for (const [kind, {positions}] of Object.entries(buildRoads(local.roads, local.terrain).layers)) {
    const m = roads[ROAD_LAYERS[kind]] ??= mesher();
    for (let i = 0; i < positions.length; i += 9) {
      const t = [0, 3, 6].map(k => scene(positions.slice(i+k, i+k+3))), up = (t[1][0]-t[0][0])*(t[2][1]-t[0][1])-(t[1][1]-t[0][1])*(t[2][0]-t[0][0]), face = behind(up < 0 ? t.reverse() : t);
      if (face.length > 2) fan(m, face);
    }
  }
  for (const [layer, m] of Object.entries(roads)) mesh(layer, layer, m);

  const unit = {trunk: new THREE.CylinderGeometry(.64, 1, 1, 6), round: new THREE.IcosahedronGeometry(1, 1), cone: new THREE.ConeGeometry(1, 1, 9)};
  const triangles = Object.fromEntries(Object.entries(unit).map(([k, g]) => { const flat = g.index ? g.toNonIndexed() : g, a = flat.attributes.position, p = Array.from({length: a.count}, (_, i) => [a.getX(i), a.getY(i), a.getZ(i)]); g.dispose(); return [k, Array.from({length: p.length/3}, (_, i) => p.slice(i*3, i*3+3))]; }));
  for (const tree of local.trees) {
    const back = axes.depth(tree.position); if (back < -tree.crown_diameter_m/2) continue;
    const s = shape(tree, heightAt), put = (kind, [p, size]) => cutConvex(triangles[kind].map(t => t.map(v => scene(v.map((c, k) => p[k]+c*size[k])))));
    mesh('Tree trunks', 'Tree trunk', put('trunk', s.trunk)); mesh('Tree crowns', 'Tree crown', put(s.conifer ? 'cone' : 'round', s.crown));
  }

  // The site boundary on the ground, as far as it lies behind the cut.
  const edge = local.points.flatMap((p, i) => { const q = local.points[(i+1)%local.points.length], n = Math.max(1, Math.ceil(Math.hypot(q[0]-p[0], q[1]-p[1])/2)); return Array.from({length: n}, (_, k) => { const e = p[0]+(q[0]-p[0])*k/n, y = p[1]+(q[1]-p[1])*k/n; return toCut([e, y, 0]); }); });
  const first = edge.findIndex((p, i) => p[1] >= 0 && edge.at(i-1)[1] < 0), whole = edge.every(p => p[1] >= 0), lift = p => [p[0], p[1], z(p[0], p[1])+.2];
  if (edge.length && whole) add('line', 'Site boundary', 'Site boundary', {closed: true, points: edge.map(lift)});
  else if (first >= 0) {
    let run = [];
    const cross = (p, q) => { const t = p[1]/(p[1]-q[1]); return [p[0]+(q[0]-p[0])*t, 0]; };
    for (let k = 0; k < edge.length; k++) {
      const p = edge[(first+k)%edge.length], before = edge.at((first+k)%edge.length-1), next = edge[(first+k+1)%edge.length];
      if (p[1] < 0) continue;
      if (before[1] < 0) run = [cross(before, p)];
      run.push(p);
      if (next[1] < 0) { run.push(cross(p, next)); add('line', 'Site boundary', 'Site boundary', {closed: false, points: run.map(lift)}); }
    }
  }
  const [e0, n0] = axes.at(0, 0), [e1, n1] = axes.at(.45, 1); // the first view looks at the cut face, a little from above and from the side
  return {items, look: [e1-e0, n1-n0, -.55], place: ([u, d, h]) => { const [e, n] = axes.at(u, d); return [feet(e+local.center[0]), feet(n+local.center[1]), feet(h+local.low)]; }};
}

// Writes the model with the rhino3dm library. Rhino 7 and newer can open it.
export function write3dm(rhino, {items, place, colors = LAYERS, flat = false, look = null}, title) {
  const file = new rhino.File3dm(), settings = file.settings(), layers = {};
  settings.modelUnitSystem = rhino.UnitSystem.Feet; settings.modelAbsoluteTolerance = .001;
  const layer = (name, color, parent) => {
    const l = new rhino.Layer(), rgb = parseInt(color.slice(1), 16); l.name = name; l.color = {r: rgb>>16, g: rgb>>8&255, b: rgb&255, a: 255};
    if (parent) l.parentLayerId = parent;
    const index = file.layers().add(l); l.delete(); return index;
  };
  const root = file.layers().get(layer(title, '#14282e')).id;
  for (const [name, color] of Object.entries(colors)) if (items.some(i => i.layer === name)) layers[name] = layer(name, color, root);
  const apart = (p, q) => Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]) > .002; // Rhino rejects repeated points
  const curve = (all, closed) => { const points = all.filter((p, i) => !i || apart(p, all[i-1])); if (closed && points.length > 2 && !apart(points[0], points.at(-1))) points.pop(); const list = new rhino.Point3dList(); for (const p of closed ? [...points, points[0]] : points) list.add(...p); const c = new rhino.PolylineCurve(list); list.delete(); return c; };
  for (const item of items) {
    let geometry; const attributes = new rhino.ObjectAttributes(); attributes.layerIndex = layers[item.layer]; attributes.name = item.name;
    if (item.type === 'text') { file.objects().addTextDot(item.name, place(item.at), attributes); attributes.delete(); continue; }
    if (item.type === 'line') geometry = curve(item.points.map(place), item.closed);
    else if (item.type === 'circle') { const c = new rhino.Circle(place(item.at), feet(item.radius)); geometry = c.toNurbsCurve(); c.delete(); }
    else if (item.type === 'mesh') {
      geometry = new rhino.Mesh(); const v = geometry.vertices(), f = geometry.faces();
      for (const p of item.points) v.add(...place(p));
      for (const c of item.faces) if (c.length === 4) f.addQuadFace(...c); else f.addTriFace(...c);
      geometry.normals().computeNormals();
    } else {
      const flat = ring => { const c = curve(ring.map(p => { const [x, y] = place([...p, 0]); return [x, y, 0]; }), true); return c; };
      const bottom = place([0, 0, item.bottom])[2], top = place([0, 0, item.top])[2];
      geometry = new rhino.Extrusion(); geometry.setPathAndUp([0, 0, bottom], [0, 0, top], [0, 1, 0]);
      const rings = [item.outer, ...item.holes].map(flat), ok = geometry.setOuterProfile(rings[0], true) && rings.slice(1).every(r => geometry.addInnerProfile(r)) && geometry.isValid;
      rings.forEach(r => r.delete());
      if (!ok) throw new Error(`the shape of “${item.name}” could not be converted`);
    }
    for (const [k, v] of Object.entries(item.notes || {})) if (v) attributes.setUserString(k, v);
    file.objects().add(geometry, attributes); geometry.delete(); attributes.delete();
  }
  // Rhino opens on these views. Without them it looks at the origin, which can be far from the drawing.
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], reach = (p, d = 0) => p.forEach((v, k) => { low[k] = Math.min(low[k], v-(k < 2 ? d : 0)); high[k] = Math.max(high[k], v+(k < 2 ? d : 0)); });
  for (const i of items) { if (i.type === 'solid') for (const p of i.outer) { reach(place([...p, i.bottom])); reach(place([...p, i.top])); } else if (i.points) i.points.forEach(p => reach(place(p))); else if (i.type === 'circle') reach(place(i.at), feet(i.radius)); }
  if (items.length) {
    const middle = low.map((v, k) => (v+high[k])/2), size = Math.max(1, Math.hypot(...low.map((v, k) => high[k]-v))/2);
    for (const name of [flat ? 'Top' : 'Perspective']) {
      const top = name === 'Top', port = top ? rhino.ViewportInfo.defaultTop() : rhino.ViewportInfo.defaultPerspective(), view = new rhino.ViewInfo();
      const slope = Math.tan(.3), away = top ? size*2 : size/Math.sin(.3), d = top ? [0, 0, -1] : look || [.4, 1, -.6], l = Math.hypot(...d);
      port.setCameraLocation(middle.map((v, k) => v-d[k]/l*away)); port.setCameraDirection(d.map(v => v/l*away)); port.setCameraUp(top ? [0, 1, 0] : [0, 0, 1]);
      const near = top ? size*.01 : Math.max(.1, (away-size)*.5), h = top ? Math.max(high[1]-low[1], (high[0]-low[0])/1.5)*.53 : near*slope;
      port.setFrustum(-h*1.5, h*1.5, -h, h, near, away+size*4); port.targetPoint = middle;
      view.name = name; view.setViewport(port); file.views().add(view); view.delete(); port.delete();
    }
  }
  const options = new rhino.File3dmWriteOptions(); options.version = 7;
  const bytes = file.toByteArrayOptions(options); options.delete(); file.delete();
  return bytes;
}

let library;
// Makes the file for a model from sectionModel() or planModel(). The Rhino library is loaded on first use.
export async function rhinoFile(model, title) {
  library ??= Promise.all([import('rhino3dm/rhino3dm.module.min.js'), import('rhino3dm/rhino3dm.wasm?url')]).then(([m, wasm]) => m.default({locateFile: () => wasm.default}));
  let rhino; try { rhino = await library; } catch (e) { library = null; throw e; }
  return write3dm(rhino, model, title);
}
