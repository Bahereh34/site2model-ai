// Two large, detailed sections through the site and its surroundings, at true scale.
// Uses the same block of ground, buildings and trees as the 3D view (see localSite in site3d.jsx).
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { Downloads, Key, RhinoDownload, Text } from './diagrams.jsx';
import { pointInPolygon } from './runoff.js';
import { rhinoFile, sectionModel } from './section3dm.js';
import { feet, ft, meters } from './units.js';

const INK = '#14282e', SITE = '#d9381e', PAPER = [243, 247, 247], K = 14; // drawing units per meter
const WALKS = new Set(['footway', 'path', 'pedestrian', 'steps', 'cycleway', 'bridleway', 'corridor']);
const FLOOR = 3.8; // m, typical campus floor to floor

// Distances along the cut (u) and behind it (depth), for both directions.
export function cutAxes(cut) {
  return cut.along === 'we'
    ? {u: p => p[0], depth: p => p[1]-cut.at, at: (u, d = 0) => [u, cut.at+d], range: box => [box[0], box[2]], across: box => [box[1], box[3]], looking: 'north', ends: ['West', 'East']}
    : {u: p => p[1], depth: p => cut.at-p[0], at: (u, d = 0) => [cut.at-d, u], range: box => [box[1], box[3]], across: box => [box[0], box[2]], looking: 'west', ends: ['South', 'North']};
}
const partsOf = (b, fallback) => b.parts?.length ? b.parts : [{outline: b.outline, holes: [], base_m: 0, top_m: b.height_m ?? fallback}];
const middleOf = o => [o.reduce((s, p) => s+p[0], 0)/o.length, o.reduce((s, p) => s+p[1], 0)/o.length];

// Pieces of buildings that the cut goes through. They stand on the same level as in the 3D model.
export function cutBuildings(local, cut, heightAt, fallback) {
  const axes = cutAxes(cut), [u0, u1] = axes.range(local.box), result = [], step = .2;
  for (const b of local.buildings) {
    const ds = b.outline.map(axes.depth);
    if (Math.min(...ds) > 0 || Math.max(...ds) < 0) continue;
    const base = heightAt(...middleOf(b.outline));
    for (const part of partsOf(b, fallback)) {
      let start = null;
      for (let u = u0; u <= u1+step; u += step) {
        const p = axes.at(u), hit = u <= u1 && pointInPolygon(p, part.outline) && !part.holes.some(h => pointInPolygon(p, h));
        if (hit && start === null) start = u;
        if (!hit && start !== null) { if (u-start > .6) result.push({a: start, b: Math.min(u, u1), bottom: base+part.base_m, top: base+part.top_m, raised: part.base_m > 0, building: b, base}); start = null; }
      }
    }
  }
  return result;
}

// Opens the 3D model at the cut and fills the cut faces.
export function SectionCut({ local, cut, heightAt, fallback }) {
  const gl = useThree(s => s.gl), invalidate = useThree(s => s.invalidate);
  useEffect(() => {
    gl.clippingPlanes = [cut.along === 'we' ? new THREE.Plane(new THREE.Vector3(0, 0, -1), -cut.at) : new THREE.Plane(new THREE.Vector3(-1, 0, 0), cut.at)];
    invalidate();
    return () => { gl.clippingPlanes = []; invalidate(); };
  }, [gl, cut, invalidate]);
  const [ground, solid] = useMemo(() => {
    const axes = cutAxes(cut), [u0, u1] = axes.range(local.box), n = 500, base = -Math.max(4, local.half*.05), soil = [], walls = [];
    const point = (u, z, back) => { const [e, y] = axes.at(u, back); return [e, z, -y]; };
    const strip = (list, a, b, za, zb, bottom) => { const back = list === walls ? .03 : .25; list.push(...point(a, za, back), ...point(a, bottom, back), ...point(b, zb, back), ...point(b, zb, back), ...point(a, bottom, back), ...point(b, bottom, back)); }; // buildings in front of soil
    const z = u => heightAt(...axes.at(u));
    for (let i = 0; i < n; i++) { const a = u0+(u1-u0)*i/n, b = u0+(u1-u0)*(i+1)/n; strip(soil, a, b, z(a), z(b), base); }
    for (const q of cutBuildings(local, cut, heightAt, fallback)) strip(walls, q.a, q.b, q.top, q.top, q.raised ? q.bottom : Math.min(q.bottom, z(q.a), z(q.b)));
    return [soil, walls].map(list => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(list, 3)); return g; });
  }, [local, cut, heightAt, fallback]);
  useEffect(() => () => { ground.dispose(); solid.dispose(); }, [ground, solid]);
  return <><mesh geometry={ground}><meshBasicMaterial color="#9b7c55" side={THREE.DoubleSide} toneMapped={false}/></mesh><mesh geometry={solid}><meshBasicMaterial color="#39474c" side={THREE.DoubleSide} toneMapped={false}/></mesh></>;
}

// The 3D model cut open at a section, for Rhino.
export const SectionDownload = ({ name, local, cut, heightAt, fallback }) => <RhinoDownload name={`site-section-${name}-3d`} label={`Download 3D section ${name} for Rhino (.3dm)`} make={() => rhinoFile(sectionModel(local, cut, heightAt, fallback), `Section ${name}`)}/>;

// Buttons, a slider and a small plan to place the cut.
export function CutControls({ local, name, cuts, onCut: change, plan }) {
  const cut = cuts[name], onCut = next => change(name, next), used = Object.entries(cuts).some(([k, c]) => k !== name && c.along !== cut.along); // the other section already runs the other way
  const axes = cutAxes(cut), [low, high] = axes.across(local.box), [w, s, e, n] = local.box, limit = v => Math.max(low+2, Math.min(high-2, v));
  const path = o => o.map(([x, y], i) => `${i ? 'L' : 'M'}${(x-w).toFixed(1)},${(n-y).toFixed(1)}`).join('')+'Z';
  const pick = ev => { if (ev.type === 'pointermove' && !ev.buttons) return; const r = ev.currentTarget.getBoundingClientRect(), x = w+(ev.clientX-r.left)/r.width*(e-w), y = n-(ev.clientY-r.top)/r.height*(n-s); onCut({...cut, at: limit(cut.along === 'we' ? y : x)}); };
  const t = (e-w)*.03;
  return <div className="cutControls">
    <div className="siteModes">{[['we', 'West to east'], ['sn', 'South to north']].map(([k, label]) => <button type="button" key={k} aria-pressed={cut.along === k} className={cut.along === k ? 'on' : ''} onClick={() => k !== cut.along && onCut({along: k, at: used ? cutAxes({along: k, at: 0}).across(local.box)[1]/3 : 0})}>{label}</button>)}</div>
    <label className="siteHour">Move section {name} {cut.along === 'we' ? 'south or north' : 'west or east'}<input type="range" min={low+2} max={high-2} step=".5" value={cut.at} onChange={ev => onCut({...cut, at: Number(ev.target.value)})}/></label>
    {plan && <><svg className="cutPlan" viewBox={`0 0 ${e-w} ${n-s}`} onPointerDown={pick} onPointerMove={pick} role="img" aria-label="Plan showing where the section is cut">
      <rect width={e-w} height={n-s} fill="#e8eee6"/>
      {local.buildings.map((q, i) => <path key={i} d={path(q.outline)} fill="#c3cccd"/>)}
      {local.points.length > 2 && <path d={path(local.points)} fill="#ffe9a8" fillOpacity=".5" stroke={SITE} strokeWidth={t/2.5}/>}
      {Object.entries(cuts).sort(([k]) => k === name ? 1 : -1).map(([k, c]) => {
        const ax = cutAxes(c), [u0, u1] = ax.range(local.box), p = u => { const [x, y] = ax.at(u); return [x-w, n-y]; }, [a, b] = [p(u0), p(u1)], [x, y] = ax.at((u0+u1)/2, (e-w)*.07), m = p((u0+u1)/2), on = k === name, color = on ? INK : '#8a999d';
        return <g key={k}><path d={`M${a}L${b}`} stroke={color} strokeWidth={on ? t/2 : t/3} strokeDasharray={`${t*2} ${t*.7}`}/>
          {on && <><path d={`M${m}L${x-w},${n-y}`} stroke={INK} strokeWidth={t/2}/><circle cx={x-w} cy={n-y} r={t} fill={INK}/></>}
          {[[u0+t*2, k], [u1-t*2, `${k}′`]].map(([u, label]) => { const [cx, cy] = p(u); return <g key={label}><circle cx={cx} cy={cy} r={t*1.7} fill={color}/><text x={cx} y={cy+t*.75} fontSize={t*2.1} fontWeight="700" textAnchor="middle" fill="#fff">{label}</text></g>; })}</g>;
      })}
    </svg><p>Click or drag on the plan to move section {name}. The dot shows which way you are looking.</p></>}
  </div>;
}

const tone = (rgb, fade) => `rgb(${rgb.map((v, i) => Math.round(v+(PAPER[i]-v)*fade)).join(',')})`;
// A leafy outline that is always the same for the same tree.
function crownPath(x, y, rx, ry, seed) {
  const n = 13, pts = Array.from({length: n}, (_, i) => { const a = i/n*Math.PI*2, r = .9+.16*Math.abs(Math.sin(seed*1.7+i*2.4)); return [x+Math.cos(a)*rx*r, y+Math.sin(a)*ry*r]; });
  return pts.map((p, i) => { const q = pts[(i+1)%n], m = [(p[0]+q[0])/2, (p[1]+q[1])/2], out = [x+(m[0]-x)*1.2, y+(m[1]-y)*1.2]; return `${i ? '' : `M${p[0].toFixed(1)},${p[1].toFixed(1)}`}Q${out[0].toFixed(1)},${out[1].toFixed(1)} ${q[0].toFixed(1)},${q[1].toFixed(1)}`; }).join('')+'Z';
}

function BigSection({ name, local, cuts, onCut, heightAt, fallback, zoom, people }) {
  const wanted = cuts[name], cut = useDeferredValue(wanted), svg = useRef(), view = useRef();
  const d = useMemo(() => {
    const axes = cutAxes(cut), [u0, u1] = axes.range(local.box), z = (u, back = 0) => heightAt(...axes.at(u, back));
    const across = axes.across(local.box), far = cut.along === 'we' ? across[1]-cut.at : cut.at-across[0];
    const cuts = cutBuildings(local, cut, heightAt, fallback), profile = []; for (let i = 0; i <= 500; i++) { const u = u0+(u1-u0)*i/500; profile.push([u, z(u)]); }
    const inBuilding = u => cuts.some(q => !q.raised && u > q.a && u < q.b);
    // Everything behind the cut, painted from far to near.
    const items = [];
    for (let back = far; back > 4; back -= Math.max(6, far/18)) items.push({depth: back, kind: 'ground', points: Array.from({length: 121}, (_, i) => { const u = u0+(u1-u0)*i/120; return [u, z(u, Math.min(back, far-.5))]; })});
    for (const b of local.buildings) {
      const base = heightAt(...middleOf(b.outline)), low = Math.min(base, ...b.outline.map(p => heightAt(...p)));
      for (const part of partsOf(b, fallback)) {
        const o = part.outline, turn = Math.sign(o.reduce((s, p, i) => { const q = o[(i+1)%o.length]; return s+p[0]*q[1]-q[0]*p[1]; }, 0)) || 1;
        o.forEach((p, i) => {
          let a = p, c = o[(i+1)%o.length], da = axes.depth(a), dc = axes.depth(c);
          if (da <= 0 && dc <= 0) return;
          const nx = (c[1]-a[1])*turn, ny = -(c[0]-a[0])*turn, length = Math.hypot(nx, ny); // outward normal
          const facing = cut.along === 'we' ? -ny/length : nx/length;
          if (!(facing > .05)) return;
          const mix = t => [a[0]+(c[0]-a[0])*t, a[1]+(c[1]-a[1])*t];
          if (da < 0) { a = mix(da/(da-dc)); da = 0; } else if (dc < 0) { c = mix(da/(da-dc)); dc = 0; }
          const lo = Math.max(u0, Math.min(axes.u(a), axes.u(c))), hi = Math.min(u1, Math.max(axes.u(a), axes.u(c)));
          if (hi-lo > .15) items.push({depth: (da+dc)/2, kind: 'wall', a: lo, b: hi, bottom: part.base_m > 0 ? base+part.base_m : low, top: base+part.top_m, facing, storeys: base, building: b});
        });
      }
    }
    for (const t of local.trees) {
      const back = axes.depth(t.position), u = axes.u(t.position), r = t.crown_diameter_m/2;
      if (back < -r || u < u0 || u > u1) continue;
      items.push({depth: Math.abs(back) < r ? -1 : back, kind: 'tree', u, r, h: t.height_m, ground: heightAt(...t.position), conifer: t.leaf_type === 'needleleaved', seed: u*3.1+back});
    }
    items.sort((a, b) => b.depth-a.depth);
    // Streets and paths where the cut crosses them.
    const surfaces = [];
    for (const road of local.roads) for (let i = 1; i < road.path.length; i++) {
      const p = road.path[i-1], q = road.path[i], dp = axes.depth(p), dq = axes.depth(q);
      if ((dp > 0) === (dq > 0)) continue;
      const t = dp/(dp-dq), u = axes.u(p)+(axes.u(q)-axes.u(p))*t, slant = Math.abs(dq-dp)/Math.hypot(q[0]-p[0], q[1]-p[1]), wide = (road.width_m || 2)/Math.max(.4, slant), walk = WALKS.has(road.type);
      if (inBuilding(u) || road.tunnel || u < u0+1 || u > u1-1 || surfaces.some(s => s.walk === walk && Math.abs(s.u-u) < (s.wide+wide)/2*.8)) continue;
      const steps = road.type === 'steps', crossing = road.footway === 'crossing', side = road.footway === 'sidewalk';
      surfaces.push({u, wide, walk, steps, name: road.name || (steps ? 'Steps' : crossing ? 'Crosswalk' : side ? 'Sidewalk' : walk ? 'Path' : road.type === 'service' ? 'Service road' : 'Street'), named: !!road.name, width_m: road.width_m});
      if (!walk) for (const [k, sign] of [['left', -1], ['right', 1]]) { const w = road.sidewalks?.[k]; if (w?.status === 'attached') surfaces.push({u: u+sign*(wide/2+.2+(w.verge_m||0)+w.width_m/2), wide: w.width_m, walk: true, name: 'Sidewalk', width_m: w.width_m}); }
    }
    const edges = []; let was = pointInPolygon(axes.at(u0), local.points);
    for (let u = u0; u <= u1; u += .2) { const now = pointInPolygon(axes.at(u), local.points); if (now !== was) edges.push(u); was = now; }
    const floor = Math.min(...profile.map(p => p[1])), high = Math.max(...profile.map(p => p[1]), ...cuts.map(q => q.top), ...items.map(i => i.kind === 'wall' ? i.top : i.kind === 'tree' ? i.ground+i.h : -Infinity))+6;
    return {axes, u0, u1, z, far, cuts, profile, items, surfaces, edges, floor, high, inBuilding};
  }, [local, cut, heightAt, fallback]);

  const drawing = useMemo(() => {
    const {axes, u0, u1, z, far, cuts, profile, items, surfaces, edges, floor, high} = d;
    const left = 110, right = 40, sky = 90, X = u => left+(u-u0)*K, Y = v => sky+(high-v)*K, width = left+right+(u1-u0)*K, soilEnd = Y(floor)+80, n1 = v => v.toFixed(1);
    const line = pts => pts.map(([u, v], i) => `${i ? 'L' : 'M'}${n1(X(u))},${n1(Y(v))}`).join(''), out = [], seaLevel = v => feet(v+local.low);
    const taken = [], room = (x, y, text, size) => { const w = text.length*size*.56, box = [x-w/2, y-size, x+w/2, y+4]; if (box[0] < left || box[2] > width-right || taken.some(t => box[0] < t[2]+6 && box[2] > t[0]-6 && box[1] < t[3]+3 && box[3] > t[1]-3)) return false; taken.push(box); return true; };
    // Elevation lines every 10 or 20 ft above sea level.
    const step = feet(high-floor) > 160 ? 20 : 10;
    for (let e = Math.ceil(seaLevel(floor)/step)*step; e < seaLevel(high); e += step) { const y = Y(meters(e)-local.low); out.push(<g key={'e'+e}><path d={`M${left},${n1(y)}H${width-right}`} stroke="#cfdcde" strokeWidth="1"/><text x={left-12} y={y+6} fontSize="18" textAnchor="end" fill="#50666b">{e} ft</text></g>); }
    let tree = 0;
    items.forEach((q, i) => {
      const fade = Math.min(.82, .15+Math.max(0, q.depth)/Math.max(60, far)*.75);
      if (q.kind === 'ground') out.push(<path key={i} d={`${line(q.points)}L${n1(X(u1))},${soilEnd}L${left},${soilEnd}Z`} fill={tone([176, 196, 160], fade)} stroke={tone([110, 135, 100], fade)} strokeWidth=".8"/>);
      else if (q.kind === 'wall') {
        const x = X(q.a), w = (q.b-q.a)*K, y = Y(q.top), h = (q.top-q.bottom)*K, shade = 205+q.facing*30, floors = Math.max(1, Math.round((q.top-Math.max(q.bottom, q.storeys))/FLOOR)), tall = (q.top-Math.max(q.bottom, q.storeys))/floors, bays = Math.floor((q.b-q.a)/3.4);
        let glass = '';
        if (bays && tall > 2.4) for (let f = 0; f < floors; f++) for (let b = 0; b < bays; b++) { const cw = (q.b-q.a)/bays; glass += `M${n1(X(q.a+cw*(b+.28)))},${n1(Y(q.top-tall*f-tall*.22))}h${n1(cw*.44*K)}v${n1(tall*.5*K)}h${n1(-cw*.44*K)}Z`; }
        out.push(<g key={i}><rect x={n1(x)} y={n1(y)} width={n1(w)} height={n1(Math.max(0, h))} fill={q.building.proposed ? tone([255, 190, 110], fade*.6) : tone([shade, shade-2, shade-10], fade*.8)} stroke={tone([60, 78, 84], fade)} strokeWidth="1.1"/>{glass && <path d={glass} fill={tone([120, 150, 165], fade*.9)}/>}</g>);
      } else {
        const near = q.depth < 0, y0 = Y(q.ground), x = X(q.u), rx = q.r*K, crown = q.h*(q.conifer ? .85 : .7)*K, top = Y(q.ground+q.h), trunk = Math.max(2, q.h*.045*K), cy = top+crown/2, color = near ? [86, 142, 78] : [110, 158, 100];
        out.push(<g key={i} opacity={near ? .95 : .85} clipPath={`url(#sectionFrame${name})`}><path d={`M${n1(x-trunk/2)},${n1(y0)}L${n1(x-trunk*.3)},${n1(cy)}H${n1(x+trunk*.3)}L${n1(x+trunk/2)},${n1(y0)}Z`} fill={tone([112, 84, 60], near ? 0 : fade)}/>
          {near && !q.conifer && <path d={`M${n1(x)},${n1(cy+crown*.35)}L${n1(x-rx*.5)},${n1(cy)}M${n1(x)},${n1(cy+crown*.3)}L${n1(x+rx*.5)},${n1(cy-crown*.05)}`} stroke="#70543c" strokeWidth={trunk*.4} fill="none"/>}
          <path d={q.conifer ? `M${n1(x)},${n1(top)}L${n1(x+rx)},${n1(top+crown)}H${n1(x-rx)}Z` : crownPath(x, cy, rx, crown/2, q.seed)} fill={tone(color, near ? 0 : fade)} fillOpacity={near ? .72 : .85} stroke={tone([62, 104, 56], near ? 0 : fade)} strokeWidth={near ? 1.8 : .9}/></g>);
        if (near && tree < 6) { const text = `${ft(q.h, 0)} ft tree`; if (room(x, top-8, text, 17)) { tree++; out.push(<Text key={'t'+i} x={x} y={top-8} size={17} color="#35632f">{text}</Text>); } }
      }
    });
    // The cut itself: soil, building shells with floors, then the ground line.
    out.push(<path key="soil" d={`${line(profile)}L${n1(X(u1))},${soilEnd}L${left},${soilEnd}Z`} fill={`url(#soilFill${name})`}/>, <path key="hatch" d={`${line(profile)}L${n1(X(u1))},${soilEnd}L${left},${soilEnd}Z`} fill={`url(#soilHatch${name})`}/>);
    const heights = new Map();
    cuts.forEach((q, i) => {
      const x = X(q.a), w = (q.b-q.a)*K, foot = q.raised ? q.bottom : Math.min(q.bottom, z(q.a), z(q.b)), floors = Math.max(1, Math.round((q.top-q.bottom)/FLOOR)), tall = (q.top-q.bottom)/floors;
      out.push(<g key={'c'+i}><rect x={n1(x)} y={n1(Y(q.top))} width={n1(w)} height={n1((q.top-foot)*K)} fill={q.building.proposed ? '#ffe3bf' : '#fbfaf6'} stroke={INK} strokeWidth="5" strokeLinejoin="round"/>{Array.from({length: floors}, (_, f) => f > 0 && <path key={f} d={`M${n1(x)},${n1(Y(q.bottom+tall*f))}h${n1(w)}`} stroke={INK} strokeWidth="2.4"/>)}</g>);
      const seen = heights.get(q.building); if (!seen || q.top > seen.top) heights.set(q.building, {...q, a: q.a, b: q.b});
    });
    [...heights.values()].filter(q => q.b-q.a > 3).sort((a, b) => (b.b-b.a)-(a.b-a.a)).forEach((q, i) => {
      const x = X((q.a+q.b)/2), y = Y(q.top), name = q.building.proposed ? 'Proposed building' : q.building.name || 'Building', high = `${ft(q.top-q.base, 0)} ft high`;
      if (room(x, y-44, name, 24)) out.push(<Text key={'n'+i} x={x} y={y-44} size={24}>{name}</Text>);
      if (room(x, y-14, high, 18)) out.push(<Text key={'h'+i} x={x} y={y-14} size={18} color="#50666b">{high}</Text>);
      const dx = X(q.b)+16; if (dx < width-right-10) out.push(<path key={'d'+i} d={`M${n1(dx)},${n1(y)}V${n1(Y(q.base))}M${n1(dx-7)},${n1(y)}h14M${n1(dx-7)},${n1(Y(q.base))}h14`} stroke={INK} strokeWidth="1.8"/>);
    });
    // Names of the closest buildings behind the cut.
    const behind = new Map(); items.forEach(q => { if (q.kind === 'wall' && q.building.name && q.depth < 90 && !heights.has(q.building)) { const o = behind.get(q.building); behind.set(q.building, {a: Math.min(q.a, o?.a ?? 1e9), b: Math.max(q.b, o?.b ?? -1e9), top: Math.max(q.top, o?.top ?? -1e9)}); } });
    [...behind].forEach(([b, q], i) => { const x = X((q.a+q.b)/2), y = Y(q.top)-10; if (q.b-q.a > 12 && room(x, y, b.name, 18)) out.push(<Text key={'b'+i} x={x} y={y} size={18} color="#7a8c90">{b.name}</Text>); });
    // The ground line stops at buildings.
    const runs = []; let run = null; for (const p of profile) { if (d.inBuilding(p[0])) run = null; else if (run) run.push(p); else runs.push(run = [p]); }
    runs.forEach((r, i) => r.length > 1 && out.push(<path key={'line'+i} d={line(r)} fill="none" stroke="#2f2417" strokeWidth="5" strokeLinejoin="round"/>));
    // Streets and paths on the ground, named below it.
    const rows = [[], [], []], labelTop = soilEnd-40;
    [...surfaces].sort((a, b) => (a.walk-b.walk) || (b.named || 0)-(a.named || 0) || b.wide-a.wide).forEach((s, i) => {
      const pts = Array.from({length: 9}, (_, j) => { const u = Math.max(u0, Math.min(u1, s.u-s.wide/2+s.wide*j/8)); return [u, z(u)]; }), x = X(s.u);
      out.push(<path key={'s'+i} d={line(pts)} stroke={s.walk ? s.steps ? '#a4623f' : '#dca15f' : '#4c585e'} strokeWidth={s.walk ? 9 : 12} fill="none"/>);
      const text = `${s.name}${s.width_m ? `, ${ft(s.width_m, 0)} ft` : ''}`, w = text.length*9.4, row = rows.findIndex(r => r.every(([a, b]) => x+w/2+10 < a || x-w/2-10 > b));
      if (row >= 0 && x-w/2 > left && x+w/2 < width-right) { rows[row].push([x-w/2, x+w/2]); const y = labelTop+row*26; out.push(<g key={'l'+i}><path d={`M${n1(x)},${n1(Y(z(s.u))+8)}V${y-18}`} stroke="#6d5a3f" strokeWidth="1.2"/><Text x={x} y={y} size={17} color={s.walk ? '#7a3f10' : '#26343a'}>{text}</Text></g>); }
    });
    if (people) surfaces.forEach((s, i) => {
      const x = X(s.u), y = Y(z(s.u))-4;
      if (s.walk && !s.steps && i%2 === 0) out.push(<g key={'p'+i} transform={`translate(${n1(x)},${n1(y)}) scale(${K*1.72/100})`} fill={INK}><circle cx="0" cy="-92" r="8"/><path d="M-10,-80Q0,-86 10,-80L13,-46L8,-45L7,0H1L0,-38L-3,0H-9L-8,-45L-13,-46Z"/></g>);
      if (!s.walk && s.wide > 4.5) out.push(<g key={'v'+i} transform={`translate(${n1(x-s.wide*K*.2)},${n1(y)}) scale(${K*1.85/100})`}><path d="M-46,-8V-42Q-46,-50 -38,-52L-28,-76Q-26,-80 -20,-80H20Q26,-80 28,-76L38,-52Q46,-50 46,-42V-8Z" fill="#2b4fb3"/><path d="M-30,-54L-23,-73H23L30,-54Z" fill="#dbe6f4"/><path d="M-42,-10h16V0h-16ZM26,-10h16V0H26Z" fill={INK}/><circle cx="-35" cy="-36" r="5" fill="#fff3c4"/><circle cx="35" cy="-36" r="5" fill="#fff3c4"/></g>);
    });
    // Boundary of the site and its length along the cut.
    const top = 62;
    edges.forEach((u, i) => out.push(<g key={'x'+i}><path d={`M${n1(X(u))},${top}V${soilEnd}`} stroke={SITE} strokeWidth="3" strokeDasharray="14 8"/><circle cx={n1(X(u))} cy={n1(Y(z(u)))} r="6" fill={SITE}/></g>));
    for (let i = 0; i+1 < edges.length; i++) { const a = edges[i], b = edges[i+1]; if (!pointInPolygon(axes.at((a+b)/2), local.points)) continue; out.push(<g key={'w'+i}><path d={`M${n1(X(a))},${top}H${n1(X(b))}`} stroke={SITE} strokeWidth="3"/><Text x={X((a+b)/2)} y={top-12} size={24} color={SITE}>{`Your site: ${ft(b-a, 0)} ft along this cut`}</Text></g>); }
    // Ruler: distance, ground elevation and the slope between marks.
    const rulerTop = soilEnd+40, every = feet(u1-u0) > 1400 ? 100 : 50, marks = []; for (let m = 0; meters(m) <= u1-u0; m += every) marks.push(m);
    out.push(<path key="r" d={`M${left},${rulerTop}H${width-right}`} stroke={INK} strokeWidth="2"/>, ...['Distance', 'Ground', 'Slope'].map((t, i) => <text key={t} x={left-34} y={rulerTop+32+i*28} fontSize="17" fontWeight="700" textAnchor="end" fill={INK}>{t}</text>));
    marks.forEach((m, i) => {
      const u = u0+meters(m), x = X(u), here = z(u), next = i+1 < marks.length ? z(u0+meters(marks[i+1])) : null, grade = next === null ? 0 : (next-here)/meters(every)*100;
      out.push(<g key={'m'+m} fontSize="17" textAnchor="middle" fill="#35494f"><path d={`M${n1(x)},${rulerTop}v10`} stroke={INK} strokeWidth="2"/><text x={x} y={rulerTop+32}>{m} ft</text><text x={x} y={rulerTop+60} fontWeight="700" fill="#5c3d1e">{seaLevel(here).toFixed(1)}</text>{next !== null && <text x={x+meters(every)*K/2} y={rulerTop+88} fill={Math.abs(grade) > 8.33 ? SITE : '#35494f'}>{Math.abs(grade) < .5 ? 'level' : `${Math.abs(grade).toFixed(1)}% ${grade > 0 ? '↗' : '↘'}`}</text>}</g>);
    });
    return {out, width, height: rulerTop+106, ends: axes.ends, looking: axes.looking, left, right, soilEnd, estimated: cuts.some(q => q.building.height_m === null)};
  }, [d, people, local, name]);
  // Start in the middle of the site when the drawing is wider than the page.
  useEffect(() => { const v = view.current; if (v) v.scrollLeft = (v.scrollWidth-v.clientWidth)/2; }, [zoom, cut.along]);
  const {width, height, left, right} = drawing;
  return <div className="bigSection">
    <div className="bigSectionHead"><h4>Section {name}: {drawing.ends[0].toLowerCase()} to {drawing.ends[1].toLowerCase()}, looking {drawing.looking}</h4>
      <div className="rhinoRow"><SectionDownload name={name} local={local} cut={wanted} heightAt={heightAt} fallback={fallback}/><Downloads svg={svg} name={`site-big-section-${name}`} size={8000}/></div></div>
    <div className="bigSectionRow"><CutControls local={local} name={name} cuts={cuts} onCut={onCut} plan/>
    <div className="bigSectionView" ref={view} tabIndex={0} aria-label="Section drawing, scroll sideways to see all of it"><svg ref={svg} style={{width: `${zoom*100}%`}} viewBox={`0 0 ${width.toFixed(0)} ${height.toFixed(0)}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label={`Detailed section ${name} looking ${drawing.looking}`}>
      <defs><clipPath id={`sectionFrame${name}`}><rect x={left} y="0" width={width-left-right} height={height}/></clipPath><linearGradient id={`skyFill${name}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#dcebf3"/><stop offset="1" stopColor="#f9fbfa"/></linearGradient><linearGradient id={`soilFill${name}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#c3a578"/><stop offset="1" stopColor="#e9dcc5"/></linearGradient>
        <pattern id={`soilHatch${name}`} width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0,0V22" stroke="#7d6038" strokeWidth="1.6" strokeOpacity=".35"/></pattern></defs>
      <rect width={width} height={height} fill="#fff"/><rect x={left} y="0" width={width-left-right} height={drawing.soilEnd} fill={`url(#skyFill${name})`}/>
      {drawing.out}
      <Text x={left+10} y={32} size={26} anchor="start">{`${name}  ${drawing.ends[0]}`}</Text><Text x={width-right-10} y={32} size={26} anchor="end">{`${drawing.ends[1]}  ${name}′`}</Text>
    </svg></div></div>
    {drawing.estimated && <p className="figNote">At least one building in this cut has an assumed height.</p>}
  </div>;
}

// The two large sections, with one shared legend and size.
export function BigSections({ local, cuts, onCut, heightAt, fallback }) {
  const [zoom, setZoom] = useState(2), [people, setPeople] = useState(true);
  return <>
    <div className="bigSectionTop">
      <div className="diagramSide sectionKeys">
        <Key label="Cut ground"><rect x="2" y="2" width="22" height="10" fill="#b8976a"/><path d="M2,2H24" stroke="#2f2417" strokeWidth="2.5"/></Key>
        <Key label="Building cut through, with floors"><rect x="4" y="1" width="18" height="12" fill="#fbfaf6" stroke={INK} strokeWidth="2.2"/><path d="M4,7H22" stroke={INK} strokeWidth="1.4"/></Key>
        <Key label="Buildings and trees behind the cut"><rect x="2" y="3" width="12" height="10" fill="#dfe2de" stroke="#8a999d"/><circle cx="19" cy="7" r="5" fill="#b4cfab"/></Key>
        <Key label="Street"><path d="M2,7H24" stroke="#4c585e" strokeWidth="6"/></Key><Key label="Path or sidewalk"><path d="M2,7H24" stroke="#dca15f" strokeWidth="5"/></Key>
        {local.points.length > 2 && <Key label="Site boundary"><path d="M13,0V14" stroke={SITE} strokeWidth="2.5" strokeDasharray="4 2"/></Key>}</div>
      <div className="diagramSide"><h4>Size on screen</h4>
        <div className="siteModes">{[[1, 'Fit'], [2, 'Large'], [4, 'Very large']].map(([k, label]) => <button type="button" key={k} aria-pressed={zoom === k} className={zoom === k ? 'on' : ''} onClick={() => setZoom(k)}>{label}</button>)}</div>
        <label className="sectionCheck"><input type="checkbox" checked={people} onChange={() => setPeople(v => !v)}/>People and cars, for scale</label>
        <p>True scale, heights not stretched. Ground, building and tree heights come from the data. Floors, windows, people and cars are only illustrations.</p></div>
    </div>
    {Object.keys(cuts).map(name => <BigSection key={name} name={name} local={local} cuts={cuts} onCut={onCut} heightAt={heightAt} fallback={fallback} zoom={zoom} people={people}/>)}
  </>;
}
