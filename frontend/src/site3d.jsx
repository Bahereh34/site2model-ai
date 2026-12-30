// Interactive 3D view of one drawn site: a finely modelled block of ground with the analyses on it.
// Everything is moved so that the middle of the site is at the origin.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { Line, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { clip } from './clip.js';
import { Roads } from './roads.jsx';
import { RoutesOverlay } from './routes.jsx';
import { CAR_COLOR, siteEntries, WALK_COLOR } from './routes.js';
import { CutControls, SectionCut, SectionDownload } from './section.jsx';
import { SiteTopography } from './sitetopo.jsx';
import { solarPosition } from './solar.js';
import { elevationAt } from './topo.js';
import { Trees } from './trees.jsx';
import { acres, feet, ft, ft3, solarBtu } from './units.js';
import { drainagePaths } from './watershed.js';
import { WIND_LEVELS } from './wind.js';
import { useWind, WindCard, WindPanel, windPicture, WindScene } from './wind.jsx';

export const SLOPES = [[0, '#eef6f2', 'Under 2%: nearly level'], [.02, '#c3e2d6', '2 to 5%: gentle, easy to walk'], [.05, '#86c3b0', '5 to 8.3%: ramp range'], [.0833, '#439885', '8.3 to 15%: steep'], [.15, '#17594f', 'Over 15%: very steep']];
export const slopeClass = v => SLOPES.findLastIndex(([min]) => v >= min);
export const hexRgb = c => c.match(/\w\w/g).map(h => parseInt(h, 16));
const ZONES = ['#f6d28b', '#bfe0c2', '#cfd3f3', '#f3c6c0', '#e7eaea'].map(hexRgb), GROUND = hexRgb('#c3cfbd'), WATER = ['#5b9be0', '#2370cd', '#0b3f8a'];
export const SUN_DATES = [['March 21', 2], ['June 21', 5], ['December 21', 11]];
const MARGIN = 55; // m of surroundings on each side of the site

export function bounds(points, margin) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return [Math.min(...xs)-margin, Math.min(...ys)-margin, Math.max(...xs)+margin, Math.max(...ys)+margin];
}

// A picture of a value over the box, `width` pixels wide. color() returns [r, g, b] or null.
export function raster([west, south, east, north], width, color) {
  const height = Math.round(width*(north-south)/(east-west)), canvas = document.createElement('canvas'), g = canvas.getContext('2d');
  canvas.width = width; canvas.height = height;
  const image = g.createImageData(width, height);
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
    const rgb = color(west+(c+.5)/width*(east-west), north-(r+.5)/height*(north-south)), i = (r*width+c)*4;
    if (rgb) { image.data[i] = rgb[0]; image.data[i+1] = rgb[1]; image.data[i+2] = rgb[2]; image.data[i+3] = 255; }
  }
  g.putImageData(image, 0, 0);
  return canvas;
}

// Color of a sun map at a place in study coordinates. Roofs hold no value and are skipped.
export function sunPainter({map: {n, radius, values}, center}, paint) {
  const cell = 2*radius/n;
  return (e, north) => {
    const x = (e-center[0]+radius)/cell-.5, y = (north-center[1]+radius)/cell-.5, x0 = Math.floor(x), y0 = Math.floor(y), a = x-x0, b = y-y0;
    let sum = 0, weight = 0;
    for (let k = 0; k < 4; k++) {
      const c = x0+(k&1), r = y0+(k>>1), w = (k&1 ? a : 1-a)*(k>>1 ? b : 1-b), v = c < 0 || r < 0 || c >= n || r >= n ? NaN : values[r*n+c];
      if (v === v) { sum += v*w; weight += w; }
    }
    return weight > 0 ? paint(sum/weight) : null;
  };
}

// The square around the site that the 3D view shows, and the part of it inside the study area.
export function siteWindow(points, radius, margin = MARGIN) {
  const [w, s, e, n] = bounds(points, 0), center = [(w+e)/2, (s+n)/2], half = Math.max(e-w, n-s)/2+margin;
  return {center, half, box: [Math.max(-radius, center[0]-half), Math.max(-radius, center[1]-half), Math.min(radius, center[0]+half), Math.min(radius, center[1]+half)]};
}

export function localSite({ siteModel, points, routes, lines, arrows, drainage }, wide, margin) {
  const coarse = siteModel.terrain, {center, half, box} = siteWindow(points, siteModel.location.radius_m, margin), [cx, cy] = center, shift = ([e, n]) => [e-cx, n-cy];
  const n = Math.min(401, Math.max(121, Math.round(2*half/.8)+1)), datum = coarse?.datum_min_m ?? 0, off = !coarse || coarse.status === 'disabled', heights = new Array(n*n);
  const plain = (e, y) => {
    if (off) return datum;
    const {n: m, radius_m: r, elevations_m: h} = coarse, u = Math.max(0, Math.min(m-1.001, (e+r)/(2*r)*(m-1))), v = Math.max(0, Math.min(m-1.001, (y+r)/(2*r)*(m-1))), c = Math.floor(u), q = Math.floor(v), a = u-c, b = v-q, i = q*m+c;
    return datum+(1-b)*((1-a)*h[i]+a*h[i+1])+b*((1-a)*h[i+m]+a*h[i+m+1]);
  };
  let low = Infinity;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const e = Math.max(box[0], Math.min(box[2], cx-half+2*half*c/(n-1))), y = Math.max(box[1], Math.min(box[3], cy-half+2*half*r/(n-1)));
    const z = (wide && elevationAt(wide, e, y)) ?? plain(e, y);
    heights[r*n+c] = z; low = Math.min(low, z);
  }
  const terrain = {status: 'site', n, radius_m: half, elevations_m: heights.map(z => z-low)};
  const inside = ([e, y]) => e > box[0] && e < box[2] && y > box[1] && y < box[3];
  const buildings = siteModel.buildings.filter(b => { if (!(b.outline?.length > 2)) return false; const [w, s, e, y] = bounds(b.outline, 0); return inside([(w+e)/2, (s+y)/2]) || b.outline.filter(inside).length > b.outline.length/2; })
    .map(b => ({...b, outline: b.outline.map(shift), ...(b.parts && {parts: b.parts.map(p => ({...p, outline: p.outline.map(shift), holes: p.holes.map(h => h.map(shift))}))})}));
  const cut = list => list.flatMap(l => clip(l.points, box, center).map(p => ({...l, points: p})));
  const edge = Math.max(3, half*.012);
  return {terrain, low, center, half, box: [box[0]-cx, box[1]-cy, box[2]-cx, box[3]-cy], points: points.map(shift), buildings, location: siteModel.location,
    trees: (siteModel.trees || []).filter(t => inside(t.position)).map(t => ({...t, position: shift(t.position)})),
    roads: siteModel.roads.flatMap(r => clip(r.path, box, center).map(path => ({...r, path}))),
    routes: {walks: cut(routes.walks), cars: cut(routes.cars), arrows: routes.arrows.filter(a => inside(a.at)).map(a => ({...a, at: shift(a.at)}))},
    lines: lines?.map(l => ({...l, points: l.points.map(shift)})), arrows: arrows && {...arrows, arrows: arrows.arrows.map(a => ({...a, at: shift(a.at)}))},
    streams: drainage && drainagePaths(drainage, 800, [800, 5000, 25000], ([e, y]) => e > box[0]+edge && e < box[2]-edge && y > box[1]+edge && y < box[3]-edge).map(p => ({...p, points: p.points.map(shift)}))};
}

// The ground as a solid block, painted with the chosen analysis.
export function Ground({ local, paint, canvas, side = '#a58d6c' }) {
  const {terrain: {n, radius_m: half, elevations_m: h}, box} = local, gl = useThree(s => s.gl), invalidate = useThree(s => s.invalidate);
  const [top, sides] = useMemo(() => {
    const c0 = [0, 1].map(k => Math.max(0, Math.floor((box[k]+half)/(2*half)*(n-1)+1e-6))), c1 = [2, 3].map(k => Math.min(n-1, Math.ceil((box[k]+half)/(2*half)*(n-1)-1e-6)));
    const at = c => -half+2*half*c/(n-1), positions = new Float32Array(n*n*3), uv = new Float32Array(n*n*2), index = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { const i = r*n+c; positions.set([at(c), h[i], -at(r)], i*3); uv.set([c/(n-1), r/(n-1)], i*2); }
    for (let r = c0[1]; r < c1[1]; r++) for (let c = c0[0]; c < c1[0]; c++) { const i = r*n+c; index.push(i, i+1, i+n, i+1, i+n+1, i+n); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(positions, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(index); g.computeVertexNormals();
    const wall = [], base = -Math.max(4, half*.05), add = (i, j) => { const p = k => [at(k%n), h[k], -at(Math.floor(k/n))], a = p(i), b = p(j); wall.push(...a, a[0], base, a[2], ...b, ...b, a[0], base, a[2], b[0], base, b[2]); };
    for (let c = c0[0]; c < c1[0]; c++) { add(c0[1]*n+c, c0[1]*n+c+1); add(c1[1]*n+c+1, c1[1]*n+c); }
    for (let r = c0[1]; r < c1[1]; r++) { add((r+1)*n+c0[0], r*n+c0[0]); add(r*n+c1[0], (r+1)*n+c1[0]); }
    const s = new THREE.BufferGeometry(); s.setAttribute('position', new THREE.Float32BufferAttribute(wall, 3)); s.computeVertexNormals();
    return [g, s];
  }, [local]);
  const texture = useMemo(() => { const t = new THREE.CanvasTexture(canvas || raster([-half, -half, half, half], 1500, paint)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = gl.capabilities.getMaxAnisotropy(); return t; }, [paint, canvas, half, gl]);
  useEffect(() => () => { top.dispose(); sides.dispose(); }, [top, sides]);
  useEffect(() => { invalidate(); return () => texture.dispose(); }, [texture, invalidate]);
  return <>
    <mesh geometry={top} receiveShadow><meshStandardMaterial map={texture} toneMapped={false} roughness={1} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1}/></mesh>
    <mesh geometry={sides}><meshStandardMaterial color={side} roughness={1} side={THREE.DoubleSide}/></mesh>
  </>;
}

function View({ api, half, ground, start, facing }) {
  const {camera, controls, gl, scene, invalidate} = useThree();
  useEffect(() => {
    if (!controls?.target) return;
    const go = (x, y, z) => { controls.target.set(0, ground, 0); camera.position.set(x*half, ground+y*half, z*half); controls.update(); invalidate(); };
    api.current = {
      home: () => go(.75, 1.15, 1.5), top: () => go(0, 2.35, .002), wide: () => go(.95, 1.6, 2.05), wideTop: () => go(0, 3.1, .002), front: along => along === 'we' ? go(0, .5, 1.9) : go(1.9, .5, 0),
      zoom: k => { camera.position.sub(controls.target).multiplyScalar(k).clampLength(controls.minDistance, controls.maxDistance).add(controls.target); controls.update(); invalidate(); },
      // Draws one large frame, then goes back to the screen size.
      picture: () => new Promise(done => {
        const ratio = gl.getPixelRatio(), size = gl.getSize(new THREE.Vector2());
        gl.setPixelRatio(Math.min(4000, gl.capabilities.maxTextureSize)/Math.max(size.x, size.y)); gl.render(scene, camera);
        gl.domElement.toBlob(blob => { gl.setPixelRatio(ratio); invalidate(); done(blob); }, 'image/png');
      }),
    };
    if (start.current) { start.current = false; if (facing) api.current.front(facing); else api.current.home(); }
  }, [camera, controls, gl, scene, invalidate, half, ground]);
  return null;
}

function Marker({ at: [e, n], text, color, heightAt, size, Label }) {
  const y = heightAt(e, n);
  return <group><mesh position={[e, y+size*.08, -n]}><sphereGeometry args={[size*.08, 18, 12]}/><meshBasicMaterial color={color} toneMapped={false}/></mesh>{text && <Label position={[e, y+size*.34, -n]} text={text} size={size} color={color}/>}</group>;
}

const PRESETS = {
  topography: ['Topography', 'slope', {contours: true, spots: true}],
  drainage: ['Drainage', 'zones', {contours: true, arrows: true, water: true}],
  routes: ['Walking & cars', 'plain', {walks: true, cars: true}],
  sun: ['Sun & shadow', 'sun', {}],
  wind: ['Wind', 'plain', {flow7: true, flow14: true, flow28: true}],
  section: ['Section cut', 'plain', {}],
};
const LAYERS = {contours: '1 ft contours', spots: 'Spot elevations', arrows: 'Runoff arrows', water: 'Where water gathers', walks: 'Walking routes', cars: 'Car routes', flow7: `Wind lines at ${ft(WIND_LEVELS[0], 0)} ft`, flow14: `Wind lines at ${ft(WIND_LEVELS[1], 0)} ft`, flow28: `Wind lines at ${ft(WIND_LEVELS[2], 0)} ft`, roofs: 'Wind on roofs', buildings: 'Buildings', trees: 'Trees'};
const Swatch = ({ color, children }) => <div className="siteKey"><i style={{background: color}}/><span>{children}</span></div>;
const ac = m2 => acres(m2).toFixed(acres(m2) < 10 ? 1 : 0), clock = h => `${Math.floor(h) % 12 || 12}:${h % 1 ? '30' : '00'} ${h < 12 ? 'am' : 'pm'}`;

export function SiteView({ parts, local, cuts, onCut, wide, siteModel, points, area, unknownHeight, routes, lines, arrows, drainage, water, facts, sun, sunMax, sunColor, year, climate, ask, siteId, savedWind }) {
  const {Building, SunLight, SkyDome, ProjectSite, Label, terrainHeight, dayPhase, sunVector} = parts;
  const [mode, setMode] = useState('topography'), [layers, setLayers] = useState({buildings: true, trees: true, ...PRESETS.topography[2]});
  const [date, setDate] = useState(1), [hour, setHour] = useState(14), [full, setFull] = useState(false), [note, setNote] = useState('');
  const frame = useRef(), api = useRef(), start = useRef(true);
  const {terrain, half, center} = local, heightAt = useCallback((e, n) => terrainHeight(terrain, e, n), [terrain, terrainHeight]), ground = heightAt(0, 0), size = Math.sqrt(area);
  const when = useMemo(() => new Date(year, mode === 'sun' ? SUN_DATES[date][1] : 5, 21, 12), [year, date, mode]), time = mode === 'sun' ? hour : 14;
  const phase = useMemo(() => ({...dayPhase(local, time, when)}), [local, time, when]);
  const direction = useMemo(() => sunVector(solarPosition(local.location.lat, time, when, local.location.lon)), [local, time, when]);
  // One constant object: a new one on every render would put the camera back at the start.
  const lens = useMemo(() => ({position: [half*.75, half*1.15, half*1.5], fov: 42, near: .5, far: 20000}), [half]);
  const choose = k => { setMode(k); if (mode === 'section' && k !== 'section') api.current?.home(); setLayers(old => ({buildings: old.buildings, trees: old.trees, ...PRESETS[k][2]})); };
  useEffect(() => { if (ask) choose(ask.mode); }, [ask]);
  const wind = useWind({active: mode === 'wind', climate, siteId, saved: savedWind, siteModel, local, unknownHeight});
  // The wind view shows more of the surroundings, as a white model.
  const windy = mode === 'wind', around = useMemo(() => windy ? localSite({siteModel, points, routes: {walks: [], cars: [], arrows: []}}, wide, 230) : null, [windy, siteModel, points, wide]);
  const seen = useRef(windy);
  useEffect(() => { if (seen.current !== windy) { seen.current = windy; if (mode !== 'section') api.current?.[windy ? 'wide' : 'home'](); } }, [windy]);
  const [shown, setShown] = useState('A'), cut = cuts[shown];
  // Face the cut, also when its direction is changed in the big sections below.
  useEffect(() => { if (mode === 'section') api.current?.front(cut.along); }, [mode, cut.along]);
  useEffect(() => { const on = () => setFull(document.fullscreenElement === frame.current); document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on); }, []);

  const slopes = useMemo(() => {
    const {n, elevations_m: h} = terrain, step = 2*half/(n-1), d = Math.max(1, Math.round(1.5/step)), result = new Float32Array(n*n), k = v => Math.max(0, Math.min(n-1, v));
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) result[r*n+c] = Math.hypot((h[r*n+k(c+d)]-h[r*n+k(c-d)])/((k(c+d)-k(c-d))*step), (h[k(r+d)*n+c]-h[k(r-d)*n+c])/((k(r+d)-k(r-d))*step));
    return result;
  }, [terrain, half]);
  const paint = useMemo(() => {
    const kind = PRESETS[mode][1];
    if (kind === 'slope') {
      const {n} = terrain, colors = SLOPES.map(s => hexRgb(s[1]));
      return (e, y) => {
        const u = Math.min(n-1.001, (e+half)/(2*half)*(n-1)), v = Math.min(n-1.001, (y+half)/(2*half)*(n-1)), c = Math.floor(u), r = Math.floor(v), a = u-c, b = v-r, i = r*n+c;
        return colors[slopeClass((1-b)*((1-a)*slopes[i]+a*slopes[i+1])+b*((1-a)*slopes[i+n]+a*slopes[i+n+1]))];
      };
    }
    if (kind === 'zones' && drainage && water) {
      const [e0, n0] = drainage.at(0);
      return (e, y) => { const c = Math.round((e+center[0]-e0)/drainage.step), r = Math.round((y+center[1]-n0)/drainage.step); return c < 0 || r < 0 || c >= drainage.n || r >= drainage.n ? GROUND : ZONES[water.areas[r*drainage.n+c]] || GROUND; };
    }
    if (kind === 'sun' && sun) { const color = sunPainter(sun[date], v => sunColor(v/sunMax)); return (e, y) => color(e+center[0], y+center[1]) || GROUND; }
    return () => GROUND;
  }, [mode, terrain, slopes, half, drainage, water, sun, date, sunMax, center]);
  const topo = useMemo(() => ({lines: layers.contours ? local.lines : null, runoff: layers.arrows ? local.arrows : null, size}), [layers.contours, layers.arrows, local, size]);
  const streams = useMemo(() => [0, 1, 2].map(k => (local.streams || []).filter(p => p.size === k).flatMap(p => p.points.slice(1).flatMap((q, i) => [p.points[i], q])).map(([e, n]) => [e, heightAt(e, n)+.6, -n])), [local, heightAt]);
  const ways = useMemo(() => siteEntries(routes, points, Math.max(6, size*.07)), [routes, points, size]);
  const move = ([e, n]) => [e-center[0], n-center[1]], mark = {heightAt, Label, size: size*.16};
  const spots = useMemo(() => {
    const list = facts ? [{at: facts.high.at, text: `High ${feet(facts.high.z).toFixed(1)} ft`}, {at: facts.low.at, text: `Low ${feet(facts.low.z).toFixed(1)} ft`}] : [];
    if (points.length <= 12 && wide) for (const p of points) { const z = elevationAt(wide, ...p); if (z != null && !list.some(q => Math.hypot(q.at[0]-p[0], q.at[1]-p[1]) < size*.08)) list.push({at: p, text: `${feet(z).toFixed(1)} ft`}); }
    return list;
  }, [facts, points, wide, size]);
  const save = async () => {
    setNote('');
    let blob = await api.current?.picture(); const card = frame.current.querySelector('.windCard');
    if (blob && windy && card) blob = await windPicture(blob, card, frame.current.querySelector('.siteCanvas')).catch(() => blob);
    if (!blob) { setNote('The picture could not be made. Make the window smaller and try again.'); return; }
    const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = `site-3d-${mode === 'wind' && wind.all ? 'wind-comfort' : mode}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return <div className={`siteView${full ? ' full' : ''}`} ref={frame}>
    <div className="siteCanvas">
      <Canvas shadows frameloop="demand" dpr={[1, 2]} gl={{preserveDrawingBuffer: true}} camera={lens}>
        {!windy && <SkyDome phase={phase} sunDirection={direction}/>}
        <SunLight model={around || local} hour={time} date={when} phase={phase} shadows/>
        {windy && <WindScene wind={wind} around={around} low={local.low} terrainHeight={terrainHeight} layers={layers} unknownHeight={unknownHeight} Label={Label}/>}
        {!windy && <Ground local={local} paint={paint}/>}
        {!windy && <Roads roads={local.roads} terrain={terrain}/>}
        {!windy && layers.buildings && local.buildings.map(b => <Building key={b.id} building={b} terrain={terrain} heightFallback={unknownHeight} selected={b.proposed} onSelect={() => {}}/>)}
        {!windy && layers.trees && <Trees trees={local.trees} terrain={terrain} heightAt={heightAt}/>}
        <SiteTopography {...topo} heightAt={heightAt} Label={Label}/>
        {layers.water && streams.map((p, k) => p.length > 1 && <Line key={k} points={p} segments color={WATER[k]} lineWidth={[2, 4, 7.5][k]}/>)}
        {mode === 'drainage' && water && <>{water.inlets.map((q, i) => <Marker key={'i'+i} at={move(q.at)} text={`${ac(q.area_m2)} acres in`} color="#14735c" {...mark}/>)}{water.outlets.map(o => <Marker key={o.name} at={move(o.at)} text={`${Math.round(o.share*100)}% out`} color="#0b3f8a" {...mark}/>)}</>}
        {(layers.walks || layers.cars) && <RoutesOverlay routes={local.routes} layers={layers} radius={half} heightAt={heightAt}/>}
        {layers.walks && ways.walks.map((w, i) => <Marker key={'w'+i} at={move(w.at)} color={WALK_COLOR} {...mark}/>)}
        {layers.cars && ways.cars.map((w, i) => <Marker key={'c'+i} at={move(w.at)} color={CAR_COLOR} {...mark}/>)}
        {layers.spots && spots.map((s, i) => <Marker key={'s'+i} at={move(s.at)} text={s.text} color="#a32812" {...mark}/>)}
        {!windy && <ProjectSite points={local.points} closed terrain={terrain}/>}
        {mode === 'section' && <SectionCut local={local} cut={cut} heightAt={heightAt} fallback={unknownHeight}/>}
        <OrbitControls makeDefault enablePan zoomToCursor screenSpacePanning={false} minDistance={6} maxDistance={half*6} maxPolarAngle={Math.PI/2-.02}/>
        <View api={api} half={half} ground={ground} start={start} facing={mode === 'section' ? cut.along : null}/>
      </Canvas>
      <div className="exploreTools" role="toolbar" aria-label="3D view">
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => api.current?.zoom(.7)}>+</button><button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => api.current?.zoom(1.43)}>−</button>
        <button type="button" onClick={() => api.current?.[windy ? 'wide' : 'home']()}>Whole site</button><button type="button" onClick={() => api.current?.[windy ? 'wideTop' : 'top']()}>From above</button>
        <button type="button" onClick={() => full ? document.exitFullscreen() : frame.current.requestFullscreen?.().catch(() => setNote('This browser does not allow full screen here.'))}>{full ? 'Exit full screen' : 'Full screen'}</button>
        <button type="button" onClick={save}>Save picture</button>
      </div>
      {windy && <WindCard wind={wind}/>}
      <div className="hint">DRAG TO ORBIT · SCROLL TO ZOOM TO THE POINTER · RIGHT-DRAG TO PAN</div>
    </div>
    <div className="siteSide">
      <div className="siteModes" role="group" aria-label="Analysis on the 3D view">{Object.entries(PRESETS).map(([k, [label]]) => <button type="button" key={k} aria-pressed={mode === k} className={mode === k ? 'on' : ''} onClick={() => choose(k)}>{label}</button>)}</div>
      {note && <p role="alert">{note}</p>}
      {mode === 'topography' && <><h4>Slope of the site</h4><table className="shedTable"><tbody>{SLOPES.map(([, color, label], i) => <tr key={label}><td><i style={{background: color, outline: '1px solid #b9c8c6'}}/>{label}</td><td>{facts ? `${Math.round(facts.classes[i]*100)}%` : '…'}</td></tr>)}</tbody></table>
        {facts && <><div className="factRow"><span>Highest point</span><b>{feet(facts.high.z).toFixed(1)} ft</b></div><div className="factRow"><span>Lowest point</span><b>{feet(facts.low.z).toFixed(1)} ft</b></div><div className="factRow"><span>Average slope</span><b>{(facts.slope*100).toFixed(1)}%</b></div></>}</>}
      {mode === 'drainage' && (water ? <><h4>Water at the site</h4>{water.outlets.map((o, k) => <Swatch key={o.name} color={`rgb(${ZONES[k]})`}>{Math.round(o.share*100)}% of the site drains to one outlet</Swatch>)}
        <div className="factRow"><span>Uphill land draining in</span><b>{water.reaches_edge ? 'at least ' : ''}{ac(water.incoming_m2)} acres</b></div><div className="factRow"><span>Water arriving from uphill</span><b>{ft3(water.incoming_m3)} ft³</b></div>
        <Swatch color="#14735c">Water enters the site</Swatch><Swatch color="#0b3f8a">Water leaves the site</Swatch><p>Storm drains and curbs are not included.</p></> : <p>Tracing water across the site…</p>)}
      {mode === 'routes' && <><h4>Getting to the site</h4><Swatch color={WALK_COLOR}>{ways.walks.length} places to walk in</Swatch><Swatch color={CAR_COLOR}>{ways.cars.length} places to drive in</Swatch><p>Thicker lines are the main routes. Main walks are estimated from the shortest walks between buildings.</p></>}
      {mode === 'sun' && <><h4>Sun and shadow</h4>
        <div className="siteModes">{SUN_DATES.map(([label], i) => <button type="button" key={label} aria-pressed={date === i} className={date === i ? 'on' : ''} onClick={() => setDate(i)}>{label.replace('December', 'Dec')}</button>)}</div>
        <label className="siteHour">Shadows at <b>{clock(hour)}</b> solar time<input type="range" min="5" max="19" step=".5" value={hour} onChange={e => setHour(Number(e.target.value))}/></label>
        {phase.altitude <= 0 && <p>The sun is below the horizon at this hour.</p>}
        {sun ? <><div className="factRow"><span>Sun over the whole day</span><b>{sun[date].mean == null ? 'no open ground' : `${Math.round(solarBtu(sun[date].mean, 'day')).toLocaleString()} Btu/ft²`}</b></div><p>Ground colors show the sun received over the whole day: dark orange is sunniest, pale is shadiest.</p></> : <p>Calculating sun and shade…</p>}</>}
      {mode === 'wind' && <WindPanel wind={wind}/>}
      {mode === 'section' && <><h4>Cut through the site</h4><div className="siteModes">{Object.keys(cuts).map(k => <button type="button" key={k} aria-pressed={shown === k} className={shown === k ? 'on' : ''} onClick={() => setShown(k)}>Section {k}</button>)}</div><CutControls local={local} name={shown} cuts={cuts} onCut={onCut}/><SectionDownload name={shown} local={local} cut={cut} heightAt={heightAt} fallback={unknownHeight}/><p>The Rhino file holds the model with the front cut away, on named layers. The big sections below are drawn along the same cuts.</p></>}
      <h4>Show</h4>
      <div className="siteLayers">{Object.entries(LAYERS).filter(([k]) => windy ? /^(buildings|trees)$/.test(k) || (!wind.all && /^(flow|roofs)/.test(k)) : !/^(flow|roofs)/.test(k)).map(([k, label]) => <label key={k}><input type="checkbox" checked={!!layers[k]} onChange={() => setLayers(old => ({...old, [k]: !old[k]}))}/>{label}</label>)}</div>
    </div>
  </div>;
}
