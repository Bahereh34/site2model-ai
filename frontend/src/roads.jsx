// Roads drawn as surfaces at their real-world width: carriageway curb to curb,
// attached sidewalks beyond the curb, and separately mapped paths in their own place.
import React, { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { UNPAVED } from './runoff.js';
import { ft } from './units.js';

const PATHS = new Set(['footway','path','pedestrian','steps','cycleway','bridleway']);
const NOT_BUILT = new Set(['construction','proposed','corridor','elevator']);
export const isPath = road => PATHS.has(road.type);
const CURB = .15; // meters: curb width and height (about 6 in)
const STEP = 2;   // meters between cross-sections
const COLORS = {road:'#5d686f', local:'#77838a', unpaved:'#a3927a', edge:'#e2e4df', sidewalk:'#cfc9ba', path:'#d2b083', steps:'#b77b5b', crossing:'#f3f4f0'};
// Later layers win where surfaces overlap.
const ORDER = {unpaved:1, local:2, road:3, path:4, steps:4, sidewalk:5, edge:6, crossing:7};

// Height on the drawn terrain triangles, so that flat strips do not sink into them.
function surfaceHeight(terrain, east, north) {
  if (!terrain || terrain.status === 'disabled') return 0;
  const {n, radius_m:r, elevations_m:h} = terrain, clamp = v => Math.max(0, Math.min(n-1, v));
  const x = clamp((east+r)/(2*r)*(n-1)), y = clamp((north+r)/(2*r)*(n-1)), c = Math.min(n-2, Math.floor(x)), w = Math.min(n-2, Math.floor(y));
  const u = x-c, v = y-w, i = w*n+c;
  return u+v <= 1 ? h[i] + u*(h[i+1]-h[i]) + v*(h[i+n]-h[i]) : h[i+n+1] + (1-u)*(h[i+n]-h[i+n+1]) + (1-v)*(h[i+1]-h[i+n+1]);
}

// Evenly spaced cross-sections: position plus the mitered left-hand normal.
function sections(path) {
  const pts = path.filter((p,i) => !i || Math.hypot(p[0]-path[i-1][0], p[1]-path[i-1][1]) > .01);
  if (pts.length < 2) return [];
  const normals = pts.slice(1).map(([x,y],i) => { const dx=x-pts[i][0], dy=y-pts[i][1], l=Math.hypot(dx,dy); return [-dy/l, dx/l]; });
  const result = [];
  pts.forEach((p,i) => {
    const a = normals[i-1] ?? normals[i], b = normals[i] ?? a, mx=a[0]+b[0], my=a[1]+b[1], l=Math.hypot(mx,my);
    const k = l > .1 ? Math.min(1.6, 2/l)/l : 0; // miter length, limited at sharp bends
    result.push({p, n: k ? [mx*k, my*k] : b});
    if (i === pts.length-1) return;
    const q = pts[i+1], steps = Math.ceil(Math.hypot(q[0]-p[0], q[1]-p[1])/STEP);
    for (let s=1; s<steps; s++) result.push({p:[p[0]+(q[0]-p[0])*s/steps, p[1]+(q[1]-p[1])*s/steps], n:b});
  });
  return result;
}

// Finds whether a point lies on another road's carriageway.
function carriagewayIndex(roads) {
  const cells = new Map(), size = 20;
  for (const road of roads) for (let k=1; k<road.path.length; k++) {
    const a = road.path[k-1], b = road.path[k], half = road.width_m/2;
    for (let i=Math.floor((Math.min(a[0],b[0])-half)/size); i<=Math.floor((Math.max(a[0],b[0])+half)/size); i++)
      for (let j=Math.floor((Math.min(a[1],b[1])-half)/size); j<=Math.floor((Math.max(a[1],b[1])+half)/size); j++) {
        const key = `${i},${j}`; if (!cells.has(key)) cells.set(key, []); cells.get(key).push([a, b, half, road]);
      }
  }
  return ([x,y], own) => (cells.get(`${Math.floor(x/size)},${Math.floor(y/size)}`) || []).some(([a,b,half,road]) => {
    if (road === own || road.level !== own.level) return false;
    const dx=b[0]-a[0], dy=b[1]-a[1], l2=dx*dx+dy*dy, t = l2 ? Math.max(0, Math.min(1, ((x-a[0])*dx+(y-a[1])*dy)/l2)) : 0;
    return Math.hypot(x-a[0]-t*dx, y-a[1]-t*dy) < half-.05;
  });
}

export function buildRoads(roads, terrain) {
  const layers = {}, lines = [];
  const layer = name => layers[name] ??= {positions:[], faces:[]};
  const at = (e, n, lift) => [e, surfaceHeight(terrain, e, n)+lift, -n];
  // Sweeps a cross-section [[offset to the left, height], ...] along the road.
  const sweep = (name, road, cuts, profile, skip) => {
    const {positions, faces} = layer(name);
    const place = ({p,n}, [offset,lift]) => at(p[0]+n[0]*offset, p[1]+n[1]*offset, lift);
    const middle = (profile[0][0]+profile.at(-1)[0])/2;
    for (let i=1; i<cuts.length; i++) {
      const s = cuts[i-1], t = cuts[i];
      if (skip) { const m = [0,1].map(k => (s.p[k]+s.n[k]*middle+t.p[k]+t.n[k]*middle)/2); if (skip(m, road)) continue; }
      for (let k=1; k<profile.length; k++) {
        const a = place(s,profile[k-1]), b = place(s,profile[k]), c = place(t,profile[k-1]), d = place(t,profile[k]);
        positions.push(...a,...b,...c, ...c,...b,...d); faces.push(road, road);
      }
    }
  };
  // Rounded ends close the gaps where road pieces meet at an angle.
  const cap = (name, road, {p}, lift) => {
    const {positions, faces} = layer(name), r = road.width_m/2, sides = 14;
    const rim = k => at(p[0]+r*Math.cos(k/sides*2*Math.PI), p[1]+r*Math.sin(k/sides*2*Math.PI), lift);
    for (let k=0; k<sides; k++) { positions.push(...at(...p,lift), ...rim(k), ...rim(k+1)); faces.push(road); }
  };
  const level = road => `${road.layer ?? 0}|${road.bridge ? 1 : 0}`;
  const all = roads.map(r => ({...r, level:level(r)}));
  const surface = all.filter(r => r.width_m > 0 && !r.tunnel && !r.area && !NOT_BUILT.has(r.type));
  const onRoad = carriagewayIndex(surface.filter(r => !isPath(r)));
  for (const road of all) if (!surface.includes(road) && road.path.length > 1) lines.push(road);
  for (const road of surface) {
    const cuts = sections(road.path), half = road.width_m/2;
    if (cuts.length < 2) continue;
    const across = lift => Array.from({length:Math.max(2, Math.ceil(road.width_m/3)+1)}, (_,i,) => { const k = Math.max(1, Math.ceil(road.width_m/3)); return [-half+road.width_m*i/k, lift]; });
    if (isPath(road)) {
      const crossing = road.footway === 'crossing', name = crossing ? 'crossing' : road.type === 'steps' ? 'steps' : road.footway === 'sidewalk' ? 'sidewalk' : 'path';
      sweep(name, road, cuts, across(crossing ? .2 : .16), crossing ? null : onRoad);
      continue;
    }
    const name = UNPAVED.has(road.surface) ? 'unpaved' : ['motorway','trunk','primary','secondary','tertiary'].includes(road.type.replace(/_link$/,'')) ? 'road' : 'local';
    sweep(name, road, cuts, across(.12)); cap(name, road, cuts[0], .12); cap(name, road, cuts.at(-1), .12);
    for (const [side,sign] of [['left',1],['right',-1]]) {
      const walk = road.sidewalks?.[side];
      if (name !== 'unpaved') sweep('edge', road, cuts, [[sign*half,.12],[sign*half,.12+CURB],[sign*(half+CURB),.12+CURB]], onRoad);
      if (walk?.status !== 'attached') continue;
      const inner = half+CURB+(walk.verge_m||0);
      sweep('sidewalk', road, cuts, [[sign*inner,.12+CURB],[sign*(inner+walk.width_m),.12+CURB]], onRoad);
    }
  }
  return {layers, lines};
}

export function Roads({ roads, terrain, night = 0, onSelect }) {
  const {meshes, lines} = useMemo(() => {
    const built = buildRoads(roads, terrain);
    return {lines:built.lines, meshes:Object.entries(built.layers).map(([name,{positions,faces}]) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.computeVertexNormals();
      return {name, faces, geometry};
    })};
  }, [roads, terrain]);
  useEffect(() => () => meshes.forEach(m => m.geometry.dispose()), [meshes]);
  const shade = c => night ? '#'+new THREE.Color(c).lerp(new THREE.Color('#1d2533'), night*.72).getHexString() : c;
  return <group name="Roads">
    {meshes.map(({name,geometry,faces}) => <mesh key={name} name={`Roads - ${name}`} geometry={geometry} receiveShadow onClick={onSelect && (e => { e.stopPropagation(); if (e.delta <= 4) onSelect({road:faces[e.faceIndex], part:name}); })}>
      <meshStandardMaterial color={shade(COLORS[name])} roughness={.95} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-3-ORDER[name]} polygonOffsetUnits={-6*ORDER[name]-6}/>
    </mesh>)}
    {/* Tunnels, indoor corridors, unbuilt roads and plaza outlines have no street surface to draw. */}
    {lines.map(road => <Line key={road.id} points={road.path.map(([e,n]) => [e, surfaceHeight(terrain,e,n)+.65, -n])} color={shade('#8b979c')} lineWidth={1.2} dashed dashSize={3} gapSize={2}/>)}
  </group>;
}

const WIDTH_SOURCES = {'osm_width:carriageway':'recorded in OpenStreetMap', osm_width:'recorded in OpenStreetMap', osm_est_width:'estimated by an OpenStreetMap mapper', 'osm_width:lanes':'sum of recorded lane widths', estimated_from_lanes:'estimate: number of lanes × 10.8 ft', estimated_road_type:'estimate: typical for this road type'};
const SIDE = {separate:'mapped as its own path', absent:'none', unknown:'not recorded'};

export function RoadCard({ selection, onClose }) {
  const {road} = selection, walk = side => { const s = road.sidewalks?.[side]; return !s ? 'not recorded' : s.status === 'attached' ? `${ft(s.width_m)} ft${s.width_source === 'estimated' ? ' (typical width)' : ''}` : SIDE[s.status]; };
  const kind = road.footway === 'sidewalk' ? 'sidewalk' : road.footway === 'crossing' ? 'crosswalk' : road.type.replaceAll('_',' ');
  return <div className="selection"><button className="close" onClick={onClose}>×</button><b>{road.name || kind[0].toUpperCase()+kind.slice(1)}</b>
    <div>{isPath(road) ? 'Width' : 'Curb to curb'}: {ft(road.width_m)} ft</div>
    {!isPath(road) && <div>Sidewalks: left {walk('left')}; right {walk('right')}</div>}
    <small>{road.name ? `${kind} · ` : ''}Width: {WIDTH_SOURCES[road.width_source] || road.width_source}</small></div>;
}
