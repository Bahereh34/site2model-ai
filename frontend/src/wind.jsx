// Wind on the 3D site view: speed at walking height and on the roofs, the paths of the air, and the wind rose.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pointInPolygon } from './runoff.js';
import { COMFORT, comfortClass, comfortGrid, exceededSpeeds, gridReader } from './comfort.js';
import { saveWind } from './snapshot.js';
import { ft, mph } from './units.js';
import { Ground } from './site3d.jsx';
import { openWind, WALKING, WIND_LEVELS, windPaths, windSurfaces } from './wind.js';

export const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const FLOW_LAYERS = ['flow7', 'flow14', 'flow28'], PERIODS = {year: 'All year', spring: 'Spring', summer: 'Summer', fall: 'Fall', winter: 'Winter'}, BARE = .25; // share of the drag that bare trees keep
// Speed compared with the open wind at the same height: gray is sheltered, red is windy.
const RAMP = [[.2, 163, 176, 183], [.45, 122, 134, 146], [.68, 238, 219, 213], [1, 222, 106, 88], [1.4, 163, 33, 26]];
export function windColor(share) {
  const v = Math.max(RAMP[0][0], Math.min(RAMP.at(-1)[0], share)), i = Math.max(1, RAMP.findIndex(s => s[0] >= v)), a = RAMP[i-1], b = RAMP[i], t = (v-a[0])/(b[0]-a[0]);
  return [1, 2, 3].map(k => a[k]+(b[k]-a[k])*t);
}
const SHELTERED = .6, WINDY = 1.15;

// The round area around the site that is studied.
const roundRadius = local => Math.ceil(Math.max(local.half*1.1, ...local.points.map(p => Math.hypot(...p)+15)));

// What the simulation needs to know, moved so that the middle of the site is at the origin.
function windInput(siteModel, local, unknownHeight, radius) {
  const move = ([e, n]) => [e-local.center[0], n-local.center[1]], all = o => o.map(move);
  return {radius, unknownHeight,
    buildings: siteModel.buildings.filter(b => b.outline?.length > 2).map(b => ({outline: all(b.outline), height_m: b.height_m, parts: b.parts?.map(p => ({outline: all(p.outline), holes: p.holes.map(all), base_m: p.base_m, top_m: p.top_m}))})),
    trees: (siteModel.trees || []).map(t => ({position: move(t.position), height_m: t.height_m, crown_diameter_m: t.crown_diameter_m, leaf_type: t.leaf_type}))};
}
const newWorker = () => new Worker(new URL('./wind.worker.js', import.meta.url), {type: 'module'});

// Simulates all 16 directions, a few at a time, and turns them into comfort classes. Goes on while other views are open.
function useComfort({ siteId, saved, rose, leaves, siteModel, local, radius, unknownHeight }) {
  const [grounds, setGrounds] = useState(saved || {}), [job, setJob] = useState(null), [shares, setShares] = useState({}), [error, setError] = useState(''), done = useRef(grounds), started = useRef(0);
  const n = comfortGrid(radius), key = (s, l) => `2 ${s} ${l} ${n}`;
  useEffect(() => {
    if (job === null) return;
    const input = windInput(siteModel, local, unknownHeight, radius), queue = COMPASS.map((_, s) => s).filter(s => !done.current[key(s, job)]), workers = new Set(); let left = queue.length;
    if (!left) { setJob(null); return; }
    started.current = Date.now(); setShares({}); setError('');
    // At most a quarter of the processor, so that the computer stays usable.
    const stop = () => workers.forEach(w => w.terminate()), fail = text => { stop(); setError(text); setJob(null); };
    const next = () => {
      if (!queue.length) return;
      const s = queue.shift(), worker = newWorker(); workers.add(worker);
      worker.onmessage = ({data}) => {
        if (data.error) { fail(data.error); return; }
        setShares(old => ({...old, [s]: data.share}));
        if (!data.speeds) return;
        worker.terminate(); workers.delete(worker); done.current = {...done.current, [key(s, job)]: data.speeds}; setGrounds(done.current);
        saveWind(siteId, key(s, job), data.speeds).catch(() => {}); // the map still works, it is only not kept
        if (--left) next(); else setJob(null);
      };
      worker.onerror = e => fail(e.message || 'the simulation did not start');
      worker.postMessage({...input, from: s*22.5, leaves: job, grid: n});
    };
    for (let i = 0; i < Math.max(1, Math.min(5, Math.floor((navigator.hardwareConcurrency || 4)/4))); i++) next();
    return stop;
  }, [job, siteModel, local.center[0], local.center[1], radius, unknownHeight]);
  const list = COMPASS.map((_, s) => grounds[key(s, leaves)]), ready = list.every(Boolean), finished = list.filter(Boolean).length;
  const usable = !!rose?.every(s => s.hours);
  const speeds = useMemo(() => ready && usable ? exceededSpeeds(list, rose) : null, [ready, usable, rose, leaves, grounds]);
  const read = useMemo(() => speeds && gridReader(speeds, radius), [speeds, radius]);
  const paint = useMemo(() => { if (!read) return null; const colors = COMFORT.map(([, c]) => c.match(/\w\w/g).map(h => parseInt(h, 16))); return (e, y) => { const v = read(e, y); return v == null ? null : colors[comfortClass(v)]; }; }, [read]);
  const facts = useMemo(() => {
    if (!read) return null;
    const counts = COMFORT.map(() => 0), sum = eachOpen(local, (x, y) => { const v = read(x, y); if (v != null) counts[comfortClass(v)]++; return v; });
    return sum.length ? counts.map(c => c/sum.length) : null;
  }, [read, local]);
  const share = COMPASS.reduce((s, _, i) => s+(grounds[key(i, leaves)] ? 1 : shares[i] || 0), 0)/16;
  const work = Object.values(shares).reduce((s, v) => s+v, 0), minutes = work > 1.5 ? (Date.now()-started.current)/6e4/work*(16*(1-share)) : null;
  return {ready, usable, running: job !== null, forThis: job === leaves, start: () => setJob(leaves), stop: () => setJob(null), finished, share, minutes, error, paint, facts};
}

// Calls read(x, y) on open ground inside the boundary, every 2 m; returns the values that exist.
function eachOpen(local, read) {
  const xs = local.points.map(p => p[0]), ys = local.points.map(p => p[1]), values = [];
  for (let y = Math.min(...ys)+1; y < Math.max(...ys); y += 2) for (let x = Math.min(...xs)+1; x < Math.max(...xs); x += 2) {
    if (!pointInPolygon([x, y], local.points) || local.buildings.some(b => pointInPolygon([x, y], b.outline))) continue;
    const v = read(x, y); if (v != null) values.push(v);
  }
  return values;
}

// Holds the choices and runs the simulation in the background while the wind view is open.
export function useWind({ active, climate, siteId, saved, siteModel, local, unknownHeight }) {
  const radius = useMemo(() => roundRadius(local), [local]), [view, setView] = useState('one'), all = view === 'all';
  const [period, setPeriod] = useState('year'), [picked, setPicked] = useState(null), [strong, setStrong] = useState(false), [state, setState] = useState({}), [again, setAgain] = useState(0), cache = useRef(new Map());
  const rose = climate?.status === 'available' ? climate.periods[period] : null, usual = rose ? rose.reduce((m, s, i) => s.share > rose[m].share ? i : m, 0) : 12, sector = picked ?? usual;
  const leaves = period === 'winter' ? BARE : 1, key = `${sector} ${leaves}`, ready = active && climate && !all;
  const comfort = useComfort({siteId, saved, rose, leaves, siteModel, local, radius, unknownHeight});
  useEffect(() => { cache.current.clear(); }, [siteModel, local.center[0], local.center[1], radius, unknownHeight]);
  useEffect(() => {
    if (!ready) return;
    const old = cache.current.get(key); if (old) { setState({key, field: old, share: 1}); return; }
    setState({key, share: 0});
    const worker = newWorker();
    worker.onmessage = ({data}) => {
      if (data.error) { setState({key, error: data.error}); worker.terminate(); return; }
      if (data.share === 1) { cache.current.set(key, data.field); worker.terminate(); }
      setState(s => ({key, share: data.share, field: data.field || s.field}));
    };
    worker.onerror = e => setState({key, error: e.message || 'the simulation did not start'});
    worker.postMessage({...windInput(siteModel, local, unknownHeight, radius), from: sector*22.5, leaves});
    return () => worker.terminate();
  }, [ready, key, siteModel, local.center[0], local.center[1], radius, unknownHeight, again]);
  const field = state.key === key ? state.field : null, angle = sector*Math.PI/8, along = useMemo(() => [-Math.sin(angle), -Math.cos(angle)], [angle]);
  const surfaces = useMemo(() => field && windSurfaces(field, along), [field, along]);
  const paint = useMemo(() => surfaces && ((e, n) => { const v = surfaces.ground(e, n); return v == null ? null : windColor(v/openWind(WALKING)); }), [surfaces]);
  // Open ground inside the boundary, on a grid of 2 m.
  const facts = useMemo(() => {
    if (!surfaces) return null;
    const open = openWind(WALKING); let n = 0, sum = 0, calm = 0, windy = 0, most = {v: -1};
    eachOpen(local, (x, y) => { const v = surfaces.ground(x, y); if (v == null) return; n++; sum += v; if (v < open*SHELTERED) calm++; if (v > open*WINDY) windy++; if (v > most.v) most = {v, at: [x, y]}; });
    return n ? {mean: sum/n, calm: calm/n, windy: windy/n, most} : null;
  }, [surfaces, local]);
  const now = rose?.[sector], speed = now ? (strong ? now.strong_ms : now.mean_ms) ?? 0 : 4.5, inMph = share => mph(share*speed*3.6);
  return {radius, view, setView, all, comfort, period, setPeriod: p => { setPeriod(p); setPicked(null); }, sector, setPicked, strong, setStrong, rose, climate, state: state.key === key ? state : {}, retry: () => setAgain(n => n+1), field, along, surfaces, paint: all ? comfort.paint : paint, facts, inMph, bare: leaves < 1};
}

const middleOf = o => [o.reduce((s, p) => s+p[0], 0)/o.length, o.reduce((s, p) => s+p[1], 0)/o.length];
const partsOf = (b, fallback) => b.parts?.length ? b.parts : [{outline: b.outline, holes: [], base_m: 0, top_m: b.height_m ?? fallback}];
const shapeOf = p => { const v = list => list.map(q => new THREE.Vector2(...q)), shape = new THREE.Shape(v(p.outline)); shape.holes = p.holes.map(h => new THREE.Path(v(h))); return shape; };
const useMade = (make, deps) => { const made = useMemo(make, deps); useEffect(() => () => made?.dispose(), [made]); return made; };

// Colors on the roofs. Small triangles, so that the colors can change across one roof.
function roofColors(surfaces, buildings, heightAt, unknownHeight, radius) {
  const positions = [], colors = [], color = new THREE.Color();
  for (const b of buildings) {
    if (Math.hypot(...middleOf(b.outline)) > radius) continue;
    const ground = heightAt(...middleOf(b.outline));
    for (const p of partsOf(b, unknownHeight)) {
      const g = new THREE.ShapeGeometry(shapeOf(p)), at = g.attributes.position, y = ground+p.top_m+.15, open = openWind(p.top_m+2), mid = (p, q) => [(p[0]+q[0])/2, (p[1]+q[1])/2];
      const cut = (a, b, c, deep) => {
        const ab = Math.hypot(a[0]-b[0], a[1]-b[1]), bc = Math.hypot(b[0]-c[0], b[1]-c[1]), ca = Math.hypot(c[0]-a[0], c[1]-a[1]), long = Math.max(ab, bc, ca);
        if (long > 2.5 && deep < 14) { if (long === ab) { const m = mid(a, b); cut(a, m, c, deep+1); cut(m, b, c, deep+1); } else if (long === bc) { const m = mid(b, c); cut(a, b, m, deep+1); cut(a, m, c, deep+1); } else { const m = mid(c, a); cut(a, b, m, deep+1); cut(m, b, c, deep+1); } return; }
        for (const q of [a, b, c]) { const s = surfaces.roof(...q); color.setRGB(...(s == null ? [255, 255, 255] : windColor(s/open)).map(k => k/255), THREE.SRGBColorSpace); positions.push(q[0], y, -q[1]); colors.push(color.r, color.g, color.b); }
      };
      for (let i = 0; i < g.index.count; i += 3) cut(...[0, 1, 2].map(k => { const n = g.index.getX(i+k); return [at.getX(n), at.getY(n)]; }), 0);
      g.dispose();
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3)); return g;
}

const WALKWAY = /^(footway|path|pedestrian|steps|cycleway|bridleway|corridor)$/;
// Pale ground with white streets, and the colored circle on top.
function groundPicture(around, radius, paint) {
  const size = 2400, canvas = document.createElement('canvas'), g = canvas.getContext('2d'), k = size/(2*around.half), X = e => (e+around.half)*k, Y = n => (around.half-n)*k;
  canvas.width = canvas.height = size; g.fillStyle = '#eef0e4'; g.fillRect(0, 0, size, size); g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#ffffff';
  for (const r of around.roads) { if (r.tunnel) continue; g.lineWidth = Math.max(1.5, (r.width_m || (WALKWAY.test(r.type) ? 2 : 6))*k); g.beginPath(); r.path.forEach(([e, n], i) => i ? g.lineTo(X(e), Y(n)) : g.moveTo(X(e), Y(n))); g.stroke(); }
  if (paint) {
    const n = 1100, layer = document.createElement('canvas'), c = layer.getContext('2d'), image = c.createImageData(n, n); layer.width = layer.height = n;
    for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) { const e = ((q+.5)/n*2-1)*radius, y = (1-(r+.5)/n*2)*radius; if (e*e+y*y > radius*radius) continue; const rgb = paint(e, y); if (rgb) image.data.set([...rgb, 232], (r*n+q)*4); }
    c.putImageData(image, 0, 0); g.drawImage(layer, X(-radius), Y(radius), 2*radius*k, 2*radius*k);
  }
  return canvas;
}

// The white model: ground, buildings, trees and the air moving through it.
export function WindScene({ wind, around, low, terrainHeight, layers, unknownHeight, Label }) {
  const {field, along, surfaces, radius, paint, all} = wind, heightAt = useMemo(() => (e, n) => terrainHeight(around.terrain, e, n), [around, terrainHeight]);
  const canvas = useMemo(() => groundPicture(around, radius, paint), [around, radius, paint]);
  const blocks = useMemo(() => [false, true].map(proposed => {
    const list = around.buildings.filter(b => !!b.proposed === proposed).flatMap(b => { const ground = heightAt(...middleOf(b.outline)), lowest = Math.min(ground, ...b.outline.map(p => heightAt(...p))); return partsOf(b, unknownHeight).map(p => { const foot = p.base_m > 0 ? ground+p.base_m : lowest, g = new THREE.ExtrudeGeometry(shapeOf(p), {depth: Math.max(.1, ground+p.top_m-foot), bevelEnabled: false, steps: 1, curveSegments: 1}); g.rotateX(-Math.PI/2); g.translate(0, foot, 0); return g; }); });
    if (!list.length) return null;
    const solid = mergeGeometries(list), edges = new THREE.EdgesGeometry(solid, 30); list.forEach(g => g.dispose()); return {solid, edges};
  }), [around, heightAt, unknownHeight]);
  useEffect(() => () => blocks.forEach(b => { b?.solid.dispose(); b?.edges.dispose(); }), [blocks]);
  const trees = useMade(() => {
    const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshStandardMaterial({color: '#8b9a72', roughness: 1}), around.trees.length), m = new THREE.Matrix4(), turn = new THREE.Quaternion(), tall = (r, h) => Math.min(h*.45, r*1.15);
    around.trees.forEach((t, i) => { const [e, n] = t.position, r = t.crown_diameter_m/2, h = t.height_m; mesh.setMatrixAt(i, m.compose(new THREE.Vector3(e, heightAt(e, n)+Math.max(h-tall(r, h), tall(r, h)*.8), -n), turn, new THREE.Vector3(r*.9, tall(r, h), r*.9))); });
    mesh.castShadow = mesh.receiveShadow = true; mesh.computeBoundingSphere();
    return {mesh, dispose: () => { mesh.geometry.dispose(); mesh.material.dispose(); mesh.dispose(); }};
  }, [around, heightAt]);
  const roofs = useMade(() => layers.roofs && layers.buildings && !all && surfaces ? roofColors(surfaces, around.buildings, heightAt, unknownHeight, radius) : null, [layers.roofs, layers.buildings, all, surfaces, around, heightAt, unknownHeight, radius]);
  const flows = useMemo(() => !field ? [] : WIND_LEVELS.map((z, level) => {
    const points = [], colors = [], color = new THREE.Color(), add = ([e, n, s]) => { points.push([e, heightAt(e, n)+z, -n]); color.setRGB(...windColor(s).map(v => v*.9/255), THREE.SRGBColorSpace); colors.push([color.r, color.g, color.b]); };
    for (const l of windPaths(field, along, radius, z, radius/[42, 26, 20][level])) for (let i = 1; i < l.length; i++) { add(l[i-1]); add(l[i]); }
    return {points, colors};
  }), [field, along, radius, heightAt]);
  const border = useMemo(() => around.points.flatMap((a, i) => { const b = around.points[(i+1)%around.points.length], n = Math.ceil(Math.hypot(b[0]-a[0], b[1]-a[1])/4); return Array.from({length: n}, (_, k) => [a[0]+(b[0]-a[0])*k/n, a[1]+(b[1]-a[1])*k/n]); }).concat([around.points[0]]).map(([e, n]) => [e, heightAt(e, n)+2.6, -n]), [around, heightAt]);
  const shown = WIND_LEVELS.map((_, i) => !all && layers[FLOW_LAYERS[i]] && flows[i]?.points.length > 0), side = [-.72*radius, -.69*radius], size = radius*.17;
  return <><color attach="background" args={['#fdfcf6']}/><ambientLight intensity={.45}/><group position={[0, around.low-low, 0]}>
    <Ground local={around} canvas={canvas} side="#e6e5da"/>
    {layers.buildings && blocks.map((b, i) => b && <group key={i}><mesh geometry={b.solid} castShadow receiveShadow><meshStandardMaterial color={i ? '#ffd9a0' : '#ffffff'} roughness={1} toneMapped={false}/></mesh><lineSegments geometry={b.edges}><lineBasicMaterial color="#c9c8c0" toneMapped={false}/></lineSegments></group>)}
    {layers.trees && <primitive object={trees.mesh}/>}
    {roofs && <mesh geometry={roofs}><meshBasicMaterial vertexColors toneMapped={false} side={THREE.DoubleSide}/></mesh>}
    {flows.map((f, i) => shown[i] && <Line key={i} points={f.points} vertexColors={f.colors} segments lineWidth={i ? 1.5 : 1.8} toneMapped={false}/>)}
    {shown.map((on, i) => on && <Label key={i} position={[side[0], heightAt(...side)+WIND_LEVELS[i]+size*(.1+.12*i), -side[1]]} text={`${ft(WIND_LEVELS[i], 0)} ft`} size={size} color="#26343a"/>)}
    <Line points={border} color="#14282e" lineWidth={2.4} toneMapped={false}/>
  </group></>;
}

const NAMES = ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'];
// The dark card on the 3D view. It is one drawing, so that it can also go on the saved picture.
export function WindCard({ wind }) {
  const {rose, sector, facts, inMph, all, comfort, period, field, along} = wind, most = rose ? Math.max(...rose.map(s => s.share)) : 1, W = 300, pct = v => v > 0 && v < .01 ? '<1%' : `${Math.round(v*100)}%`;
  const wedge = (i, r0, r1, w = .47) => { const p = (a, r) => `${(150+Math.sin(a*Math.PI/8)*r).toFixed(1)},${(150-Math.cos(a*Math.PI/8)*r).toFixed(1)}`; return `M${p(i-w, r0)}L${p(i-w, r1)}A${r1},${r1} 0 0 1 ${p(i+w, r1)}L${p(i+w, r0)}A${r0},${r0} 0 0 0 ${p(i-w, r0)}Z`; };
  const T = ({ x = 20, y, size = 12.5, color = '#e9e9e6', ...more }) => <text x={x} y={y} fontSize={size} fill={color} {...more}/>;
  const row = (y, label, value) => <g key={label}><path d={`M20,${y-19}H${W-20}`} stroke="#3a3a3a"/><T y={y}>{label}</T><T x={W-20} y={y} textAnchor="end" fontWeight="700" color="#fff">{value}</T></g>;
  const base = {className: 'windCard', xmlns: 'http://www.w3.org/2000/svg', fontFamily: 'system-ui, Segoe UI, sans-serif'};
  if (all) {
    const limits = COMFORT.map(([v]) => mph(v*3.6).toFixed(0)), last = COMFORT.length-1;
    return <svg {...base} viewBox={`0 0 ${W} 318`} role="img" aria-label="Wind comfort classes"><rect width={W} height="318" rx="14" fill="#161616" fillOpacity=".96"/>
      <T y={34} size={16} fontWeight="700" color="#fff">Wind comfort, {PERIODS[period].toLowerCase()}</T><T y={52} size={11.5} color="#a5a5a0">{comfort.facts ? 'Comfortable for, share of your site' : 'Not calculated yet'}</T>
      {COMFORT.map(([, color, label, use], i) => <g key={label}><path d={`M20,${66+i*42}H${W-20}`} stroke="#3a3a3a"/><rect x="20" y={78+i*42} width="14" height="18" rx="3" fill={color}/><T x={44} y={84+i*42}>{label}</T><T x={44} y={99+i*42} size={10.5} color="#a5a5a0">{use}, {i === last ? `over ${limits[i-1]}` : `up to ${limits[i]}`} mph</T>{comfort.facts && <T x={W-20} y={91+i*42} textAnchor="end" fontWeight="700" color="#fff">{pct(comfort.facts[i])}</T>}</g>)}
      <T y={294} size={10.5} color="#a5a5a0">Average speed exceeded 5% of the time, all 16</T><T y={307} size={10.5} color="#a5a5a0">directions. A design trend, not an engineering study.</T></svg>;
  }
  return <svg {...base} viewBox={`0 0 ${W} 452`} role="group" aria-label="Wind direction and results"><rect width={W} height="452" rx="14" fill="#161616" fillOpacity=".96"/>
    <T y={34} size={16} fontWeight="700" color="#fff">Wind from {NAMES[sector]}</T><T y={51} size={11.5} color="#a5a5a0">Relative speed · 1.0 = undisturbed wind</T>
    {COMPASS.map((name, i) => { const pick = () => wind.setPicked(i), text = `From ${NAMES[i]}${rose ? `, ${(rose[i].share*100).toFixed(0)}% of the time` : ''}`, on = i === sector;
      return <g key={name} className="windWedge" role="button" tabIndex={0} aria-pressed={on} aria-label={text} onClick={pick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}><title>{text}</title><path d={wedge(i, 24, 72)} fill={on ? '#7c2a22' : '#2d2d2d'}/><path d={wedge(i, 24, rose ? 24+48*rose[i].share/most : 72)} fill={on ? '#de4b3c' : '#5b5b58'}/></g>; })}
    <text x="150" y="154.5" fontSize="13" fontWeight="700" fill="#fff" textAnchor="middle">{COMPASS[sector]}</text>
    {[['N', 150, 70], ['E', 234, 154], ['S', 150, 240], ['W', 66, 154]].map(([t, x, y]) => <T key={t} x={x} y={y} size={11.5} color="#a5a5a0" textAnchor="middle">{t}</T>)}
    <T x={150} y={258} size={10.5} color="#a5a5a0" textAnchor="middle">{rose ? `Longer bars are more common. This one: ${(rose[sector].share*100).toFixed(0)}%` : 'Click a direction'}</T>
    <defs><linearGradient id="windRamp">{RAMP.map(([at, ...c]) => <stop key={at} offset={(at-.2)/1.2} stopColor={`rgb(${c})`}/>)}</linearGradient></defs><rect x="20" y="270" width={W-40} height="9" rx="4.5" fill="url(#windRamp)"/>
    {['0.2', '0.6', '1.0', '1.4×'].map((t, i) => <T key={t} x={20+i*(W-40)/3} y={294} size={11} color="#a5a5a0" textAnchor={['start', 'middle', 'middle', 'end'][i]}>{t}</T>)}
    {row(322, `Sheltered ground (< ${SHELTERED}×)`, facts ? pct(facts.calm) : '…')}{row(350, `Windy ground (> ${WINDY}×)`, facts ? pct(facts.windy) : '…')}{row(378, 'Average on your site', facts ? `${inMph(facts.mean).toFixed(1)} mph` : '…')}
    {[`Air flow at ${WIND_LEVELS.map(z => ft(z, 0)).join(', ').replace(/, (\d+)$/, ' and $1')} ft, solved in 3D with a`, 'lattice Boltzmann model around buildings and', 'trees. A design trend, not an engineering study.'].map((t, i) => <T key={i} y={404+i*14} size={10.5} color="#a5a5a0">{t}</T>)}
  </svg>;
}

// Puts the card on the saved picture, in the same place as on the screen.
export async function windPicture(blob, card, view) {
  const picture = await createImageBitmap(blob), frame = view.getBoundingClientRect(), box = card.getBoundingClientRect(), k = picture.width/frame.width, copy = card.cloneNode(true), canvas = document.createElement('canvas'), g = canvas.getContext('2d');
  copy.setAttribute('width', Math.round(box.width*k)); copy.setAttribute('height', Math.round(box.height*k));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], {type: 'image/svg+xml'})), image = new Image();
  try { image.src = url; await image.decode(); } finally { URL.revokeObjectURL(url); }
  canvas.width = picture.width; canvas.height = picture.height; g.drawImage(picture, 0, 0); g.drawImage(image, (box.left-frame.left)*k, (box.top-frame.top)*k, box.width*k, box.height*k);
  return new Promise((done, fail) => canvas.toBlob(b => b ? done(b) : fail(new Error('no picture')), 'image/png'));
}

function ComfortPanel({ wind: {comfort: c, period, climate, bare} }) {
  const left = c.minutes && Math.max(1, Math.round(c.minutes));
  return <>
    {!c.usable ? <p role="alert">The comfort map needs wind records, and they could not be loaded. Refresh the page to try again.</p> : <>
      {!c.ready && (c.running && c.forThis ? <div className="windProgress" role="status"><progress max="1" value={c.share}/><span>{c.finished} of 16 wind directions done. {left ? `About ${left} min left. ` : ''}You can use the other views meanwhile, but keep this tab open.</span><button type="button" className="backButton" onClick={c.stop}>Stop</button></div>
        : <><p>Combines the wind from all 16 directions and shows where it is comfortable to sit, stand or walk. This takes several minutes, and the result is saved with this site.{c.finished ? ` ${c.finished} of 16 directions are already done.` : ''}{bare ? ' Winter needs its own calculation, because the trees are bare.' : ' The result covers all seasons except winter.'}</p>
          <button type="button" className="reportLink" disabled={c.running} onClick={c.start}>{c.finished ? 'Continue the comfort map' : 'Calculate the comfort map'}</button>{c.running && <p>Another comfort map is still being calculated.</p>}</>)}
      {c.error && <p role="alert">The comfort map could not be calculated: {c.error}</p>}
      <p>Each place gets the class of the average wind speed that is exceeded only 5% of the time {period === 'year' ? 'over the year' : `in ${period}`}, day and night, at walking height (Lawson comfort criteria). Trees are {bare ? 'bare' : 'in leaf'}.</p>
      <p>Concept study only. Temperature, sun, hills and gusts are not included.{climate.years && ` Wind records: NASA POWER, ${climate.years.join(' to ')}, regional average.`}</p></>}
  </>;
}

export function WindPanel({ wind }) {
  const {rose, climate, sector, state, facts, inMph, field} = wind, one = v => inMph(v).toFixed(1);
  if (!climate) return <><h4>Wind</h4><p>Loading wind records…</p></>;
  return <><h4>Wind</h4>
    <div className="siteModes windViews">{[['one', 'One direction'], ['all', 'Comfort map']].map(([k, label]) => <button type="button" key={k} aria-pressed={wind.view === k} className={wind.view === k ? 'on' : ''} onClick={() => wind.setView(k)}>{label}</button>)}</div>
    {rose && <div className="siteModes">{Object.entries(PERIODS).map(([k, label]) => <button type="button" key={k} aria-pressed={wind.period === k} className={wind.period === k ? 'on' : ''} onClick={() => wind.setPeriod(k)}>{label}</button>)}</div>}
    {wind.all ? <ComfortPanel wind={wind}/> : <>
    <p>{rose ? `Wind from ${COMPASS[sector]}: ${(rose[sector].share*100).toFixed(0)}% of the time. Click the wheel on the dark card to change direction.` : 'Wind records could not be loaded. Speeds assume a 10 mph open wind. Click the wheel to choose a direction.'}</p>
    {rose && <div className="siteModes">{[[false, 'Average wind'], [true, 'Strong wind']].map(([k, label]) => <button type="button" key={label} aria-pressed={wind.strong === k} className={wind.strong === k ? 'on' : ''} onClick={() => wind.setStrong(k)}>{label}</button>)}</div>}
    {state.error ? <p role="alert">The wind could not be calculated: {state.error} <button type="button" className="backButton" onClick={wind.retry}>Try again</button></p>
      : state.share !== 1 && <div className="windProgress" role="status"><progress max="1" value={state.share || 0}/><span>{field ? 'Quick preview shown. Calculating the detailed result' : 'Calculating the wind'}… {Math.round((state.share || 0)*100)}%</span></div>}
    <div className="factRow"><span>Open wind at {ft(10, 0)} ft</span><b>{one(1)} mph</b></div>
    {facts && <><div className="factRow"><span>Average on your site</span><b>{one(facts.mean)} mph</b></div><div className="factRow"><span>Windiest spot</span><b>{one(facts.most.v)} mph</b></div></>}
    <p>Ground: average speed at walking height, {ft(WALKING, 0)} ft. {wind.strong && 'Strong wind is exceeded 5% of the time from this direction. '}Trees are {wind.bare ? 'bare' : 'in leaf'}.</p>
    <p>Concept study only. {field && `Smallest detail is about ${ft(field.dx, 0)} ft. `}Hills and gusts are not included.{climate.years && ` Wind records: NASA POWER, ${climate.years.join(' to ')}, regional average.`}</p></>}</>;
}
