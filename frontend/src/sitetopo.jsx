import React, { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { arrowShape } from './topo.js';

// Draws the fine contours and runoff arrows over the site. They are draped on the coarser
// displayed ground, so they never sink into it; the DXF export carries the true elevations.
export function SiteTopography({ lines, runoff, heightAt, size, Label }) {
  const contours = useMemo(() => {
    const minor = [], index = [], labels = [], at = ([e, n]) => [e, heightAt(e, n)+.7, -n];
    for (const line of lines || []) {
      const points = line.points.map(at), list = line.index ? index : minor;
      for (let i = 1; i < points.length; i++) list.push(points[i-1], points[i]);
      const [x, y, z] = points[Math.floor(points.length/2)];
      if (line.length > size*.15 && labels.length < 60 && labels.every(l => Math.hypot(l.position[0]-x, l.position[2]-z) > size*.11)) labels.push({position: [x, y+1, z], text: `${line.feet.toLocaleString()} ft`});
    }
    return {minor, index, labels};
  }, [lines, heightAt, size]);
  const arrows = useMemo(() => {
    if (!runoff?.arrows.length) return null;
    const positions = [], half = runoff.length*.045;
    for (const arrow of runoff.arrows) {
      const s = arrowShape(arrow, runoff.length), [x, y] = arrow.direction, side = ([e, n], k) => [e-y*k, n+x*k];
      const quad = [side(s.tail, half), side(s.tail, -half), side(s.neck, half), side(s.neck, -half)];
      for (const [e, n] of [quad[0], quad[1], quad[2], quad[2], quad[1], quad[3], s.left, s.right, s.tip]) positions.push(e, heightAt(e, n)+1.1, -n);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return g;
  }, [runoff, heightAt]);
  useEffect(() => () => arrows?.dispose(), [arrows]);
  return <group>
    {contours.minor.length > 0 && <Line points={contours.minor} segments color="#8a6a45" lineWidth={1}/>}
    {contours.index.length > 0 && <Line points={contours.index} segments color="#5c3d1e" lineWidth={2.4}/>}
    {contours.labels.map((l, i) => <Label key={i} {...l} size={size*.07}/>)}
    {arrows && <mesh geometry={arrows} renderOrder={8}><meshBasicMaterial color="#2f62c9" side={THREE.DoubleSide} toneMapped={false}/></mesh>}
  </group>;
}
