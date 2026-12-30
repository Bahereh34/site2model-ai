// Walking and car routes: bold lines in the 3D view and the controls beside it.
import React, { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { miles } from './units.js';
import { CAR_COLOR, WALK_COLOR } from './routes.js';

const WIDTHS = {walks: [1.3, 2.8, 5.5], cars: [2.5, 5, 8.5]};

// Road surfaces are pulled toward the camera, so the routes have to be pulled further.
const above = k => ({polygonOffset: true, polygonOffsetFactor: -14-4*k, polygonOffsetUnits: -120-80*k});

export function RoutesOverlay({ routes, layers, radius, heightAt }) {
  // One batch of segments per route size, cut into short pieces so that they follow the ground.
  const batches = useMemo(() => {
    const result = [];
    for (const kind of ['cars', 'walks']) for (const size of [0, 1, 2]) {
      const points = [], lift = (kind === 'cars' ? 1 : 1.5)+size*.15;
      for (const line of routes[kind]) if (line.size === size) for (let i = 1; i < line.points.length; i++) {
        const [a, b] = [line.points[i-1], line.points[i]], steps = Math.max(1, Math.ceil(Math.hypot(b[0]-a[0], b[1]-a[1])/6));
        for (let k = 0; k < steps; k++) for (const t of [k/steps, (k+1)/steps]) { const e = a[0]+(b[0]-a[0])*t, n = a[1]+(b[1]-a[1])*t; points.push([e, heightAt(e, n)+lift, -n]); }
      }
      if (points.length) result.push({kind, size, points});
    }
    return result;
  }, [routes, heightAt]);
  const arrows = useMemo(() => {
    const positions = [], s = Math.max(4, radius*.012);
    for (const {at: [e, n], direction: [x, y]} of routes.arrows) for (const [along, across] of [[s, 0], [-s*.7, s*.75], [-s*.7, -s*.75]]) { const p = e+x*along-y*across, q = n+y*along+x*across; positions.push(p, heightAt(p, q)+2.2, -q); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return g;
  }, [routes, radius, heightAt]);
  useEffect(() => () => arrows.dispose(), [arrows]);
  return <group>
    {batches.filter(b => layers[b.kind]).map(b => <React.Fragment key={b.kind+b.size}>
      {b.size === 2 && <Line points={b.points} segments color="#ffffff" lineWidth={WIDTHS[b.kind][2]+3.5} renderOrder={4} {...above(0)}/>}
      <Line points={b.points.map(([x, y, z]) => [x, y+.12, z])} segments color={b.kind === 'cars' ? CAR_COLOR : WALK_COLOR} lineWidth={WIDTHS[b.kind][b.size]} renderOrder={5+b.size} {...above(b.kind === 'cars' ? 1 : 2)}/>
    </React.Fragment>)}
    {layers.cars && routes.arrows.length > 0 && <mesh geometry={arrows} renderOrder={9}><meshBasicMaterial color="#ffd84d" side={THREE.DoubleSide} toneMapped={false} {...above(4)}/></mesh>}
  </group>;
}

export function RoutesPanel({ routes, layers, onToggle, onReport }) {
  const row = (kind, label, color, total, main, mainLabel) => <label className="routeRow" key={kind}>
    <input type="checkbox" checked={layers[kind]} onChange={() => onToggle(kind)}/><i style={{background: color}}/>
    <span><b>{label}</b>{routes && <small>{miles(total).toFixed(1)} mi in all, {miles(main).toFixed(1)} mi {mainLabel}</small>}</span></label>;
  return <section className="siteAnalysisPanel">
    <h3>Walking and car routes</h3>
    {row('walks', 'Walking routes', WALK_COLOR, routes?.walk_m, routes?.main_walk_m, 'main walks')}
    {row('cars', 'Car routes', CAR_COLOR, routes?.car_m, routes?.main_car_m, 'main streets')}
    <p className="dataNote">Thicker lines are the main routes. Yellow arrows mark one-way streets. Main walks are estimated from the shortest walks between buildings, not from counts.</p>
    <button type="button" className="reportLink" onClick={onReport}>Open route diagrams →</button>
  </section>;
}
