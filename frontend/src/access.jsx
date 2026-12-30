// Accessibility layer: rail lines, stations, bus stops, curb ramps and step-free
// entrances from OpenStreetMap. On-screen overlay; included in the JSON export.
import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { ft, miles } from './units.js';

const ICONS = {
  bus: {text:'BUS', color:'#1565c0', label:'Bus stop'}, bus_station: {text:'BUS', color:'#0d3c78', label:'Bus station', big:true},
  station: {text:'RAIL', color:'#6a1b9a', label:'Rail station', big:true}, entrance: {text:'IN', color:'#6a1b9a', label:'Station entrance'},
};
const RAMP = '#00a0e9', DOOR = '#00875a';
const MODES = {light_rail:'Light rail', subway:'Subway', tram:'Streetcar', rail:'Railway', monorail:'Monorail', funicular:'Funicular'};
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const opens = date => { if (!date) return ''; const [y,m] = date.split('-'); return m ? `${MONTHS[m-1]} ${y}` : y; };
const status = item => item.status === 'construction' ? `Under construction${item.opens ? `, planned opening ${opens(item.opens)}` : ''}` : 'In service';
const away = item => Math.hypot(...item.position);
const distance = m => m < 805 ? `${ft(m,0)} ft` : `${miles(m).toFixed(1)} mi`;

function iconTexture({text, color, big}, faded) {
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d'); canvas.width = 128; canvas.height = 96;
  c.beginPath(); c.roundRect(6, 6, 116, 84, big ? 14 : 40); c.fillStyle = faded ? '#ffffff' : color; c.fill(); c.lineWidth = 8; c.strokeStyle = faded ? color : '#ffffff'; c.stroke();
  c.fillStyle = faded ? color : '#ffffff'; c.font = `800 ${text.length > 3 ? 40 : 46}px system-ui,sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, 64, 51);
  const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// Same size on screen at every zoom; hidden by buildings in front except for stations.
function StopIcon({ stop, texture, heightAt, onSelect }) {
  const big = ICONS[stop.kind].big, [e,n] = stop.position, size = big ? .042 : .026, y = heightAt(e,n), lift = big ? 12 : 5;
  return <group position={[e,y,-n]}>
    <mesh position={[0,lift/2,0]}><cylinderGeometry args={[.12,.12,lift,6]}/><meshBasicMaterial color={ICONS[stop.kind].color}/></mesh>
    <sprite position={[0,lift+1,0]} scale={[size,size*.75,1]} renderOrder={big?8:7} onClick={onSelect && (ev => { ev.stopPropagation(); onSelect({kind:'access', type:'stop', item:stop}); })}>
      <spriteMaterial map={texture} sizeAttenuation={false} transparent depthTest={!big}/></sprite>
  </group>;
}

// Discs on the ground, enlarged with distance so they stay visible and clickable.
function GroundMarks({ features, heightAt, onSelect }) {
  const mesh = useRef(), seen = useRef(null);
  const spots = useMemo(() => features.map(({position:[e,n]}) => new THREE.Vector3(e, heightAt(e,n)+2, -n)), [features, heightAt]);
  useEffect(() => {
    const m = mesh.current, color = new THREE.Color();
    features.forEach((f,i) => m.setColorAt(i, color.set(f.kind === 'curb_ramp' ? RAMP : DOOR)));
    m.instanceColor.needsUpdate = true; m.boundingSphere = new THREE.Sphere().setFromPoints(spots); m.boundingSphere.radius += 50; seen.current = null;
  }, [features, spots]);
  useFrame(({ camera }) => {
    const m = mesh.current; if (!m || seen.current?.equals(camera.position)) return;
    const matrix = new THREE.Matrix4();
    spots.forEach((p,i) => { const size = Math.min(3.5, Math.max(1.1, p.distanceTo(camera.position)*.008)); m.setMatrixAt(i, matrix.makeScale(size, 1, size).setPosition(p)); });
    m.instanceMatrix.needsUpdate = true; seen.current = camera.position.clone();
  });
  return <instancedMesh ref={mesh} args={[null, null, features.length]} frustumCulled={false} onClick={onSelect && (e => { e.stopPropagation(); onSelect({kind:'access', type:'feature', item:features[e.instanceId]}); })}>
    <cylinderGeometry args={[1,1,.6,18]}/><meshBasicMaterial toneMapped={false} polygonOffset polygonOffsetFactor={-8} polygonOffsetUnits={-8}/>
  </instancedMesh>;
}

function RailLine({ line, path, heightAt, onSelect }) {
  const points = useMemo(() => path.flatMap(([x,y],i) => {
    const [px,py] = path[i-1] ?? [x,y], steps = i ? Math.max(1, Math.ceil(Math.hypot(x-px,y-py)/8)) : 1;
    return Array.from({length:steps}, (_,s) => { const t = (s+1)/steps, e = px+(x-px)*t, n = py+(y-py)*t; return [e, heightAt(e,n)+1.6, -n]; });
  }), [path, heightAt]);
  const dashed = line.status === 'construction' || line.underground;
  return points.length > 1 && <Line points={points} color={line.color} lineWidth={5} dashed={dashed} dashSize={line.underground?4:12} gapSize={line.underground?4:4} onClick={onSelect && (e => { e.stopPropagation(); onSelect({kind:'access', type:'line', item:line}); })}/>;
}

export function AccessOverlay({ data, radius, heightAt, onSelect, Label }) {
  const textures = useMemo(() => Object.fromEntries(Object.entries(ICONS).flatMap(([k,icon]) => [[k, iconTexture(icon)], [k+'-construction', iconTexture(icon, true)]])), []);
  useEffect(() => () => Object.values(textures).forEach(t => t.dispose()), [textures]);
  return <group name="Accessibility">
    {data.lines.map((line,i) => line.paths.map((path,k) => <RailLine key={`${i}-${k}`} line={line} path={path} heightAt={heightAt} onSelect={onSelect}/>))}
    {data.features.length > 0 && <GroundMarks key={data.features.length} features={data.features} heightAt={heightAt} onSelect={onSelect}/>}
    {data.stops.map(stop => <StopIcon key={stop.id} stop={stop} texture={textures[stop.kind+(stop.status === 'construction' ? '-construction' : '')]} heightAt={heightAt} onSelect={onSelect}/>)}
    {data.stops.filter(s => ICONS[s.kind].big && s.name).map(s => <Label key={'label'+s.id} position={[s.position[0], heightAt(...s.position)+14+radius*.045, -s.position[1]]} text={s.name} size={radius*.1} color="#4a148c"/>)}
  </group>;
}

export function AccessCard({ selection:{type,item}, onClose }) {
  const yes = (value, label) => value === 'yes' ? label : value === 'no' ? `no ${label}` : null;
  let title, rows;
  if (type === 'line') { title = item.name; rows = [MODES[item.mode] || 'Rail', status(item), item.underground && 'Underground here']; }
  else if (type === 'feature') { title = item.kind === 'curb_ramp' ? 'Curb ramp' : 'Wheelchair-accessible entrance'; rows = [item.kind === 'curb_ramp' && 'Lowered or flush curb', item.tactile === 'yes' && 'Tactile paving']; }
  else {
    title = item.name || ICONS[item.kind].label;
    const equipment = [yes(item.shelter,'shelter'), yes(item.bench,'bench'), yes(item.tactile,'tactile paving')].filter(Boolean).join(', ');
    rows = [[ICONS[item.kind].label, item.network].filter(Boolean).join(' · '), item.status === 'construction' && status(item), equipment && equipment[0].toUpperCase()+equipment.slice(1),
      `Wheelchair access: ${{yes:'yes', designated:'yes', limited:'limited', no:'no'}[item.wheelchair] || 'not recorded'}`];
  }
  return <div className="selection"><button className="close" onClick={onClose}>×</button><b>{title}</b>{rows.filter(Boolean).map(r => <div key={r}>{r}</div>)}
    {item.position && <div>{distance(away(item))} from the site center (straight line)</div>}<small>Source: OpenStreetMap</small></div>;
}

// Short summary and legend under the Model layers list.
export function AccessSummary({ data, loading, error, onRetry }) {
  if (loading) return <p className="dataNote" role="status">Loading accessibility data…</p>;
  const failed = error || (data?.status === 'unavailable' && 'OpenStreetMap did not respond, so bus stops and rail lines are missing.');
  if (failed) return <div className="accessPanel"><p className="dataNote" role="alert">{failed}</p><button type="button" className="secondary" onClick={onRetry}>Try again</button></div>;
  if (!data) return null;
  const of = (...kinds) => data.stops.filter(s => kinds.includes(s.kind)).sort((a,b) => away(a)-away(b)), buses = of('bus','bus_station'), stations = of('station');
  const ramps = data.features.filter(f => f.kind === 'curb_ramp').length, doors = data.features.length-ramps, names = [...new Map(data.lines.map(l => [l.name, l])).values()];
  return <div className="accessPanel">
    {names.map(l => <div key={l.name}><i className={l.status === 'construction' ? 'line dashed' : 'line'} style={{color:l.color}}/><span><b>{l.name}</b><br/>{status(l)}</span></div>)}
    {stations.map(s => <div key={s.id}><i className="tag" style={{background:ICONS.station.color}}>RAIL</i><span><b>{s.name || 'Rail station'}</b><br/>{s.status === 'construction' && 'Under construction · '}{distance(away(s))} from center</span></div>)}
    {buses.length > 0 && <div><i className="tag" style={{background:ICONS.bus.color}}>BUS</i><span><b>{buses.length} bus stops</b><br/>Nearest: {buses[0].name || 'unnamed'}, {distance(away(buses[0]))}</span></div>}
    {ramps > 0 && <div><i className="dot" style={{background:RAMP}}/><span><b>{ramps} curb ramps</b></span></div>}
    {doors > 0 && <div><i className="dot" style={{background:DOOR}}/><span><b>{doors} step-free entrances</b></span></div>}
    {!data.stops.length && !data.lines.length && !data.features.length && <p className="dataNote">Nothing is mapped within this radius.</p>}
    <p className="dataNote">{data.status === 'stale' && 'Showing older saved data. '}Straight-line distances. From OpenStreetMap volunteers; missing items may still exist, so this is not an ADA survey.</p>
  </div>;
}
