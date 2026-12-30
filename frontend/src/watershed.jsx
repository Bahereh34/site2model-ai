import React, { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { acres, ft3 } from './units.js';
import { clipBoundary, OTHER_COLOR, SHED_COLORS } from './watershed.js';

const ac = m2 => acres(m2) < 10 ? acres(m2).toFixed(1) : Math.round(acres(m2)).toLocaleString();
const RUNON = '#2f7fd6', SITE = '#f2b134';

// Colored areas on the ground: watersheds, or the land that drains to the project site.
function Areas({ label, colors, drainage, radius, heightAt }) {
  const {n, half} = drainage;
  const geometry = useMemo(() => {
    const cells = 160, r = radius, positions = [], uv = [], index = [];
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) {
      const e = -r+2*r*i/cells, north = -r+2*r*j/cells;
      positions.push(e, heightAt(e, north)+.35, -north); uv.push((e+half)/(2*half), (north+half)/(2*half));
      if (i < cells && j < cells) { const a = j*(cells+1)+i; index.push(a, a+1, a+cells+1, a+1, a+cells+2, a+cells+1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(index);
    return g;
  }, [radius, half, heightAt]);
  const texture = useMemo(() => {
    const data = new Uint8Array(n*n*4), rgb = colors.map(c => [1, 3, 5].map(k => parseInt(c.slice(k, k+2), 16)));
    for (let i = 0; i < n*n; i++) {
      const k = label[i];
      if (k < 0) continue;
      const edge = [i-1, i+1, i-n, i+n].some(j => j >= 0 && j < n*n && label[j] !== k); // a dark line on the divide
      data.set(edge ? [...rgb[k].map(v => v*.45), 255] : [...rgb[k], 150], i*4);
    }
    const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
    t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
    return t;
  }, [label, colors, n]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => texture.dispose(), [texture]);
  return <mesh geometry={geometry} renderOrder={2}><meshBasicMaterial map={texture} toneMapped={false} transparent depthWrite={false} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-4} polygonOffsetUnits={-4}/></mesh>;
}

function Outlet({ at: [e, n], text, color, radius, heightAt, Label }) {
  const y = heightAt(e, n);
  return <group>
    <mesh position={[e, y+radius*.012, -n]}><sphereGeometry args={[radius*.014, 16, 12]}/><meshBasicMaterial color={color}/></mesh>
    <Label position={[e, y+radius*.055, -n]} text={text} size={radius*.075} color={color}/>
  </group>;
}

export function WatershedOverlay({ mode, study, site, lines, county, drainage, radius, heightAt, Label }) {
  const drape = useMemo(() => lines.map(list => list.map(([e, n]) => [e, heightAt(e, n)+.9, -n])), [lines, heightAt]);
  const divides = useMemo(() => county.map(c => clipBoundary(c.rings, radius).map(([e, n]) => [e, heightAt(e, n)+1.5, -n])), [county, radius, heightAt]);
  const siteColors = useMemo(() => [RUNON, SITE], []), shedColors = useMemo(() => [...SHED_COLORS, OTHER_COLOR], []);
  const styles = [['#2370cd', 1.4], ['#1757ac', 2.8], ['#0b2f66', 5]];
  return <group>
    {mode === 'watersheds' && <Areas label={study.label} colors={shedColors} {...{drainage, radius, heightAt}}/>}
    {mode === 'site' && site && <Areas label={site.label} colors={siteColors} {...{drainage, radius, heightAt}}/>}
    {drape.map((points, k) => points.length > 1 && <Line key={k} points={points} segments color={styles[k][0]} lineWidth={styles[k][1]}/>)}
    {mode === 'watersheds' && divides.map((points, k) => points.length > 1 && <Line key={'d'+k} points={points} segments color="#c2185b" lineWidth={3}/>)}
    {mode === 'watersheds' && study.sheds.map(s => <group key={s.name}>
      <Label position={[s.center[0], heightAt(...s.center)+radius*.07, -s.center[1]]} text={`${s.name} · ${ac(s.area_m2)} acres`} size={radius*.12} color="#12263f"/>
      <Outlet at={s.outlet} text={`${s.name} drains out`} color="#0b2f66" {...{radius, heightAt, Label}}/>
    </group>)}
    {mode === 'site' && site?.outlets.map(o => <Outlet key={o.name} at={o.at} text={`Out ${o.name}: ${Math.round(o.share*100)}%`} color="#0b2f66" {...{radius, heightAt, Label}}/>)}
  </group>;
}

export function WatershedPanel({ mode, onMode, study, site, siteClosed, siteVolume, official, year }) {
  const all = study.other.area_m2 > 0 ? [...study.sheds, study.other] : study.sheds;
  return <div className="runoffViz watersheds">
    <label htmlFor="runoffMode">COLOR THE 3D MAP BY</label>
    <select id="runoffMode" value={mode} onChange={e => onMode(e.target.value)}>
      <option value="watersheds">Watershed areas</option>
      <option value="site" disabled={!siteClosed}>Land draining to my site{siteClosed ? '' : ' (draw a site first)'}</option>
      <option value="depth">Runoff depth</option>
    </select>
    {mode !== 'site' && <>
      <div className="vizTitle">Watershed areas</div>
      <p>Rain falling anywhere in one color flows to the same outlet.</p>
      <table className="shedTable"><thead><tr><th>Area</th><th>Acres</th><th>Storm runoff</th></tr></thead><tbody>
        {all.map(s => <tr key={s.name}><td><i style={{background: s.color}}/>{s.name === 'Other' ? 'Small edge areas' : s.name}</td><td>{ac(s.area_m2)}</td><td>{ft3(s.volume_m3)} ft³</td></tr>)}
      </tbody></table>
    </>}
    {mode === 'site' && site && <>
      <div className="vizTitle">Water at your site</div>
      <div><span><i className="swatch" style={{background: RUNON}}/>Uphill land draining in</span><b>{site.reaches_edge ? 'at least ' : ''}{ac(site.incoming_m2)} acres</b></div>
      <div><span>Water arriving from uphill</span><b>{ft3(site.incoming_m3)} ft³</b></div>
      <div><span><i className="swatch" style={{background: SITE}}/>Runoff made on the site</span><b>{ft3(siteVolume)} ft³</b></div>
      {site.outlets.map(o => <div key={o.name}><span>Leaves at outlet {o.name}</span><b>{Math.round(o.share*100)}% of site</b></div>)}
      {site.reaches_edge && <p>The uphill land continues past the mapped area, so the real amount is larger. Use a larger study radius to see more.</p>}
    </>}
    <div className="vizLegend"><span><i className="line"/>Drainage lines: thicker = more land uphill</span>{mode === 'watersheds' && official.county.length > 1 && <span><i className="line" style={{background: '#c2185b'}}/>Official county watershed boundary</span>}</div>
    {(official.huc12 || official.county.length > 0) && <p>Official watershed: {official.county.length ? `${official.county.map(c => c.name.replace(/ \(.*\)$/, '')).join(' and ')} (${official.county[0].basin})` : `${official.huc12.name} (USGS ${official.huc12.code})`}.</p>}
    <p>Traced over {year} USGS lidar ground, around buildings. Storm drains and culverts are not included; on campus they can carry water across these lines.</p>
  </div>;
}
