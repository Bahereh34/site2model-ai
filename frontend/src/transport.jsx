// Public US transportation GIS data (US DOT NTAD) drawn over the site.
// On-screen overlay only: it is included in the JSON export, not in the GLB.
import React, { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';

export const TRANSPORT_LAYERS = {stops:'Transit stops', routes:'Transit routes', traffic:'Traffic volume', rail:'Rail lines'};
export const TRAFFIC_CLASSES = [[0,'#9ecae1','under 5,000'],[5000,'#fdae61','5,000–15,000'],[15000,'#e6550d','15,000–30,000'],[30000,'#8b1a1a','over 30,000']];
const trafficClass = v => TRAFFIC_CLASSES.findLast(([min]) => v >= min);

// Line segments that follow the ground, with extra points on long segments.
function drape(paths, heightAt, lift) {
  const at = (e, n) => [e, heightAt(e, n) + lift, -n], points = [];
  for (const path of paths) for (let k=1; k<path.length; k++) {
    const [ax,ay] = path[k-1], [bx,by] = path[k], steps = Math.max(1, Math.ceil(Math.hypot(bx-ax, by-ay)/10));
    for (let s=0; s<steps; s++) points.push(at(ax+(bx-ax)*s/steps, ay+(by-ay)*s/steps), at(ax+(bx-ax)*(s+1)/steps, ay+(by-ay)*(s+1)/steps));
  }
  return points;
}

function GisLine({ item, color, width, lift, heightAt, onSelect }) {
  const points = useMemo(() => drape(item.paths, heightAt, lift), [item, heightAt, lift]);
  if (points.length < 2) return null;
  return <Line points={points} segments color={color} lineWidth={width} onClick={onSelect && (e => { e.stopPropagation(); onSelect(); })}/>;
}

function Stops({ stops, radius, heightAt, onSelect }) {
  const mesh = useRef(), lift = radius*.012;
  useEffect(() => {
    const m = mesh.current, matrix = new THREE.Matrix4();
    stops.forEach((s,i) => { const [e,n] = s.position; m.setMatrixAt(i, matrix.makeTranslation(e, heightAt(e,n)+lift, -n)); });
    m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere();
  }, [stops, heightAt, lift]);
  return <instancedMesh ref={mesh} args={[null, null, stops.length]} onClick={onSelect && (e => { e.stopPropagation(); onSelect(stops[e.instanceId]); })}>
    <sphereGeometry args={[radius*.009, 16, 12]}/><meshBasicMaterial color="#6a1b9a"/>
  </instancedMesh>;
}

// The busiest roads, spaced apart so that the labels stay readable.
function trafficLabels(items, radius, heightAt) {
  const labels = [], seen = new Set();
  for (const item of [...items].sort((a,b) => b.vehicles_per_day-a.vehicles_per_day)) {
    const key = `${item.id}|${item.vehicles_per_day}`; // one label per road and count
    if (seen.has(key)) continue;
    const path = item.paths.reduce((a,b) => b.length > a.length ? b : a), [e,n] = path[Math.floor(path.length/2)];
    if (labels.length < 8 && labels.every(l => Math.hypot(l.position[0]-e, l.position[2]+n) > radius*.3)) { seen.add(key); labels.push({position:[e, heightAt(e,n)+radius*.035, -n], text:`${item.vehicles_per_day.toLocaleString()}/day`}); }
  }
  return labels;
}

export function TransportOverlay({ data, layers, radius, heightAt, onSelect, Label }) {
  const items = name => layers[name] ? data.layers[name].items : [];
  const stops = items('stops'), traffic = items('traffic');
  const labels = useMemo(() => trafficLabels(traffic, radius, heightAt), [traffic, radius, heightAt]);
  const pick = (kind, item) => onSelect && (() => onSelect({kind, item}));
  return <group name="Transportation GIS">
    {items('rail').map((r,i) => <GisLine key={'rail'+i} item={r} color="#111111" width={4} lift={1.2} heightAt={heightAt} onSelect={pick('rail', r)}/>)}
    {traffic.map((t,i) => <GisLine key={'traffic'+i} item={t} color={trafficClass(t.vehicles_per_day)[1]} width={6} lift={1.4} heightAt={heightAt} onSelect={pick('traffic', t)}/>)}
    {items('routes').map((r,i) => <GisLine key={r.id} item={r} color={r.color && r.color !== '#ffffff' ? r.color : '#6a1b9a'} width={2.4} lift={1.8+(i%10)*.15} heightAt={heightAt} onSelect={pick('routes', r)}/>)}
    {labels.map((l,i) => <Label key={i} {...l} size={radius*.085} color="#8b1a1a"/>)}
    {stops.length > 0 && <Stops key={stops.length} stops={stops} radius={radius} heightAt={heightAt} onSelect={onSelect && (item => onSelect({kind:'stops', item}))}/>}
  </group>;
}

export function TransportCard({ selection, onClose }) {
  const {kind, item} = selection;
  const [title, detail, source] = {
    stops: () => [item.name, `${item.mode} stop`, `National Transit Map, agency data of ${item.data_date}`],
    routes: () => [item.name, `${item.mode} route`, `National Transit Map, agency data of ${item.data_date}`],
    traffic: () => [item.name || item.road_class, [`${item.vehicles_per_day.toLocaleString()} vehicles per day`, item.name && item.road_class, item.through_lanes && `${item.through_lanes} lanes`, item.speed_limit_mph && `${item.speed_limit_mph} mph limit`].filter(Boolean).join(' · '), `FHWA HPMS ${item.year}, annual average`],
    rail: () => [`Rail line${item.owner ? ` (${item.owner})` : ''}`, [item.subdivision, item.passenger ? 'passenger service' : 'no passenger service listed'].filter(Boolean).join(' · '), 'North American Rail Network'],
  }[kind]();
  return <div className="selection"><button className="close" onClick={onClose}>×</button><b>{title}</b><div>{detail}</div><small>Source: {source}</small></div>;
}

export function TransportPanel({ data, layers, onToggle, loading, error, onRetry }) {
  const shown = data ? Object.keys(TRANSPORT_LAYERS).filter(k => layers[k]).map(k => [k, data.layers[k]]) : [];
  const failed = shown.some(([,l]) => l.status !== 'available');
  return <section className="siteAnalysisPanel">
    <h3>Transportation GIS</h3>
    <p>Public US DOT data for this site. Click a stop or line in the 3D view for details.</p>
    <div className="layerList">{Object.entries(TRANSPORT_LAYERS).map(([k,label]) => <label className="layer" key={k}><input type="checkbox" checked={layers[k]} onChange={()=>onToggle(k)}/><span>{label}{data?.layers[k].status === 'unavailable' ? '' : data ? ` (${data.layers[k].items.length.toLocaleString()}${data.layers[k].truncated ? '+' : ''})` : ''}</span></label>)}</div>
    {loading && <p className="dataNote" role="status">Loading transportation data…</p>}
    {shown.map(([k,l]) => l.status === 'unavailable' ? <p className="dataNote" key={k}>{TRANSPORT_LAYERS[k]}: the data service did not respond.</p>
      : l.status === 'stale' ? <p className="dataNote" key={k}>{TRANSPORT_LAYERS[k]}: showing older saved data.</p>
      : l.truncated ? <p className="dataNote" key={k}>{TRANSPORT_LAYERS[k]}: too many to load; some are missing.</p>
      : !l.items.length && <p className="dataNote" key={k}>{TRANSPORT_LAYERS[k]}: none listed here (US data only).</p>)}
    {error && <p className="dataNote" role="alert">{error}</p>}
    {(error || failed) && !loading && <button type="button" className="secondary" onClick={onRetry}>Try again</button>}
    {layers.traffic && data?.layers.traffic.items.length > 0 && <div className="gisLegend"><b>Vehicles per day</b>{TRAFFIC_CLASSES.map(([,color,label]) => <span key={label}><i style={{background:color}}/>{label}</span>)}</div>}
  </section>;
}
