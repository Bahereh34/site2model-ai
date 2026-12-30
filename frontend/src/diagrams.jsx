// Plan diagrams for the runoff report, drawn as SVG so they stay sharp at any size.
import React, { useMemo, useRef, useState } from 'react';
import { arrowShape } from './topo.js';
import { pointInPolygon } from './runoff.js';
import { CAR_COLOR, siteEntries, WALK_COLOR } from './routes.js';
import { acres, feet, ft2, ft3, meters, miles } from './units.js';
import { areaRings, clipBoundary, drainagePaths, OTHER_COLOR, SHED_COLORS } from './watershed.js';

const INK = '#14282e', WATER = ['#5b9be0', '#2370cd', '#0b3f8a'], SITE = '#d9381e', COUNTY = '#c2185b';
const SITE_AREAS = ['#f6d28b', '#bfe0c2', '#cfd3f3', '#f3c6c0', '#e7eaea'];
const WALKS = new Set(['footway', 'path', 'steps', 'cycleway', 'pedestrian', 'track', 'corridor']);
const ac = m2 => acres(m2) < 10 ? acres(m2).toFixed(acres(m2) < 1 ? 2 : 1) : Math.round(acres(m2)).toLocaleString();
const PNG_SIZE = 4000; // px on the long side

// Maps local meters to drawing units; the drawing is always `width` units wide.
export function frame([west, south, east, north], width) {
  const k = width/(east-west), at = ([e, n]) => [(e-west)*k, (north-n)*k];
  const path = (points, close) => points.map((p, i) => { const [x, y] = at(p); return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`; }).join('')+(close ? 'Z' : '');
  return {k, at, path, width, height: (north-south)*k};
}

export function Text({ x, y, size = 13, color = INK, halo = 4, anchor = 'middle', children, ...rest }) {
  return <text x={x} y={y} fontSize={size} fontWeight="700" textAnchor={anchor} fill={color} stroke="#fff" strokeWidth={halo} strokeLinejoin="round" paintOrder="stroke" {...rest}>{children}</text>;
}

export function NorthAndScale({ f }) {
  const limit = feet(f.width/f.k)/4, p = 10**Math.floor(Math.log10(limit)), length = p*(limit >= 5*p ? 5 : limit >= 2*p ? 2 : 1), w = meters(length)*f.k, y = f.height-24;
  return <g>
    <g transform={`translate(${f.width-34},22)`}><circle cx="0" cy="16" r="24" fill="#fff" opacity=".85"/><path d="M0,-2L8,20L0,14L-8,20Z" fill={INK}/><Text x={0} y={35} size={13}>N</Text></g>
    <rect x="12" y={y-24} width={w+64} height="38" rx="5" fill="#fff" opacity=".85"/>
    <rect x="20" y={y} width={w/2} height="6" fill={INK}/><rect x={20+w/2} y={y} width={w/2} height="6" fill="#fff" stroke={INK}/>
    <Text x={20} y={y-7} size={12} halo={0} anchor="start">0</Text><Text x={20+w} y={y-7} size={12} halo={0}>{length.toLocaleString()} ft</Text>
  </g>;
}

export const near = (ring, [west, south, east, north]) => ring.some(([e, n]) => e > west && e < east && n > south && n < north);

export function Context({ f, box, model, detail }) {
  const roads = model.roads.filter(r => !r.tunnel && near(r.path, box)), streets = roads.filter(r => !WALKS.has(r.type)), walks = roads.filter(r => WALKS.has(r.type));
  const wide = r => Math.max(1.5, (r.width_m || (r.type === 'service' ? 5 : 8))*f.k);
  return <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    {walks.map((r, i) => <path key={i} d={f.path(r.path)} stroke="#fff" strokeOpacity=".8" strokeWidth={detail ? Math.max(1.5, 2*f.k) : 1}/>)}
    {detail && streets.map((r, i) => <path key={i} d={f.path(r.path)} stroke="#a7b3b6" strokeWidth={wide(r)+1.5}/>)}
    {streets.map((r, i) => <path key={i} d={f.path(r.path)} stroke={detail ? '#dfe5e6' : '#fff'} strokeOpacity={detail ? 1 : .85} strokeWidth={wide(r)}/>)}
  </g>;
}

export function Buildings({ f, box, model, names, fill = '#f7f5ef', shapes = true }) {
  const list = model.buildings.filter(b => b.outline?.length > 2 && near(b.outline, box));
  const shape = b => b.open_structure ? b.parts.filter(p => p.base_m === 0).map(p => [p.outline, ...p.holes].map(r => f.path(r, true)).join('')).join('') : f.path(b.outline, true);
  return <g>
    {shapes && list.map((b, i) => <path key={i} d={shape(b)} fillRule="evenodd" fill={b.proposed ? '#ffb35c' : fill} stroke={INK} strokeWidth={names ? 1.3 : .7}/>)}
    {names && list.map((b, i) => {
      const xs = b.outline.map(p => p[0]), ys = b.outline.map(p => p[1]), label = b.proposed ? 'Proposed' : b.name, [x, y] = f.at([(Math.min(...xs)+Math.max(...xs))/2, (Math.min(...ys)+Math.max(...ys))/2]);
      if (!label || label.length*6.4 > (Math.max(...xs)-Math.min(...xs))*f.k*1.15 || x < 40 || x > f.width-40 || y < 20 || y > f.height-20) return null;
      return <Text key={'n'+i} x={x} y={y+4} size={12} color="#4a5d62">{label}</Text>;
    })}
  </g>;
}

function Water({ f, paths, widths }) {
  return <g fill="none" strokeLinecap="round" strokeLinejoin="round">{paths.map((p, i) => <path key={i} d={f.path(p.points)} stroke={WATER[p.size]} strokeWidth={widths[p.size]}/>)}</g>;
}

const Badge = ({ x, y, text, fill = '#0b3f8a', r = 12 }) => <g><circle cx={x} cy={y} r={r} fill={fill} stroke="#fff" strokeWidth="2.5"/><text x={x} y={y+r*.38} fontSize={r*1.1} fontWeight="700" textAnchor="middle" fill="#fff">{text}</text></g>;
export const Key = ({ children, label }) => <div className="key"><svg viewBox="0 0 26 14">{children}</svg><span>{label}</span></div>;

export function Downloads({ svg, name, size = PNG_SIZE }) {
  const [error, setError] = useState('');
  const save = (blob, extension) => { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = `${name}.${extension}`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000); };
  const source = () => {
    const copy = svg.current.cloneNode(true), {width, height} = svg.current.viewBox.baseVal, k = size/Math.max(width, height);
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); copy.setAttribute('width', Math.round(width*k)); copy.setAttribute('height', Math.round(height*k));
    return {blob: new Blob([new XMLSerializer().serializeToString(copy)], {type: 'image/svg+xml'}), width: Math.round(width*k), height: Math.round(height*k)};
  };
  const png = async () => {
    setError('');
    const {blob, width, height} = source(), url = URL.createObjectURL(blob);
    try {
      const image = new Image(); image.src = url; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(image, 0, 0, width, height);
      const result = await new Promise(done => canvas.toBlob(done, 'image/png'));
      if (!result) throw new Error();
      save(result, 'png');
    } catch { setError('The PNG could not be made. Try the SVG download.'); } finally { URL.revokeObjectURL(url); }
  };
  return <><div className="diagramButtons"><button className="backButton" onClick={png}>Download PNG</button><button className="backButton" onClick={() => save(source().blob, 'svg')}>Download SVG</button></div>{error && <p>{error}</p>}</>;
}

// Saves a Rhino file; make() returns its bytes.
export function RhinoDownload({ name, make, label = 'Download for Rhino (.3dm)' }) {
  const [state, setState] = useState({});
  const save = async () => {
    setState({busy: true});
    await new Promise(done => setTimeout(done, 30)); // let the button change before the work starts
    try {
      const url = URL.createObjectURL(new Blob([await make()], {type: 'application/octet-stream'})), a = document.createElement('a'); a.href = url; a.download = `${name}.3dm`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
      setState({});
    } catch (e) { console.error(e); setState({error: `The Rhino file could not be made: ${e.message}`}); }
  };
  return <div className="diagramButtons"><button type="button" className="backButton" disabled={state.busy} onClick={save}>{state.busy ? 'Making the file…' : label}</button>{state.error && <p role="alert">{state.error}</p>}</div>;
}

export function WatershedDiagram({ study, drainage, official, year, siteModel, site }) {
  const svg = useRef(), radius = siteModel.location.radius_m, edge = radius*1.07, box = [-edge, -edge, edge, edge], f = useMemo(() => frame(box, 1200), [edge]);
  const areas = useMemo(() => [...study.sheds.map((s, k) => [k, s.color]), [SHED_COLORS.length, OTHER_COLOR]].map(([k, color]) => ({color, d: areaRings(drainage, study.label, k).map(r => f.path(r, true)).join('')})), [study, drainage, f]);
  const water = useMemo(() => drainagePaths(drainage, 4000, [4000, 16000, 64000], ([e, n]) => e*e+n*n < radius*radius), [drainage, radius]);
  const county = useMemo(() => official.county.length > 1 ? official.county.map(c => { const p = clipBoundary(c.rings, radius); let d = ''; for (let i = 0; i < p.length; i += 2) d += f.path([p[i], p[i+1]]); return d; }) : [], [official, radius, f]);
  const [cx, cy] = f.at([0, 0]), all = study.other.area_m2 > 0 ? [...study.sheds, study.other] : study.sheds;
  return <div className="diagram">
    <svg ref={svg} viewBox={`0 0 ${f.width} ${f.height}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label="Watershed diagram of the study area">
      <rect width={f.width} height={f.height} fill="#fff"/>
      <defs><clipPath id="studyCircle"><circle cx={cx} cy={cy} r={radius*f.k}/></clipPath></defs>
      <g clipPath="url(#studyCircle)">
        <rect width={f.width} height={f.height} fill="#e9eeee"/>
        {areas.map((a, i) => <path key={i} d={a.d} fill={a.color} fillOpacity=".62" fillRule="evenodd"/>)}
        <Context f={f} box={box} model={siteModel}/>
        <Buildings f={f} box={box} model={siteModel}/>
        {areas.map((a, i) => <path key={i} d={a.d} fill="none" stroke={INK} strokeWidth="2.2" strokeLinejoin="round"/>)}
        <Water f={f} paths={water} widths={[1.6, 3.2, 6]}/>
        {county.map((d, i) => <path key={i} d={d} stroke={COUNTY} strokeWidth="3.5" fill="none"/>)}
      </g>
      <circle cx={cx} cy={cy} r={radius*f.k} fill="none" stroke={INK} strokeWidth="2"/>
      {site && <path d={f.path(site, true)} fill="none" stroke={SITE} strokeWidth="4.5" strokeLinejoin="round"/>}
      {study.sheds.map(s => { const [x, y] = f.at(s.center); return <g key={s.name}><Text x={x} y={y} size={34} halo={7}>{s.name}</Text><Text x={x} y={y+21} size={17} halo={5}>{ac(s.area_m2)} acres</Text></g>; })}
      {study.sheds.map(s => { const a = Math.atan2(s.outlet[1], s.outlet[0]), [x, y] = f.at([Math.cos(a)*radius*1.012, Math.sin(a)*radius*1.012]); return <g key={s.name}><path d="M-9,-9L16,0L-9,9Z" transform={`translate(${x},${y}) rotate(${-a*180/Math.PI})`} fill="#0b3f8a" stroke="#fff" strokeWidth="2"/><Text x={x+Math.cos(a)*24} y={y-Math.sin(a)*24+5} size={15} color="#0b3f8a">{s.name}</Text></g>; })}
      <NorthAndScale f={f}/>
    </svg>
    <div className="diagramSide">
      <h4>Watershed areas</h4>
      <table className="shedTable"><thead><tr><th>Area</th><th>Acres</th><th>Storm runoff</th></tr></thead><tbody>{all.map(s => <tr key={s.name}><td><i style={{background: s.color}}/>{s.name === 'Other' ? 'Small edge areas' : s.name}</td><td>{ac(s.area_m2)}</td><td>{ft3(s.volume_m3)} ft³</td></tr>)}</tbody></table>
      <Key label="Where water gathers"><path d="M1,11C9,3 15,12 25,4" stroke={WATER[2]} strokeWidth="3.5" fill="none"/></Key>
      <Key label="Outlet, where an area drains out"><path d="M7,1L20,7L7,13Z" fill="#0b3f8a"/></Key>
      <Key label="Divide between areas"><path d="M1,7H25" stroke={INK} strokeWidth="2"/></Key>
      {county.length > 0 && <Key label="Official county boundary"><path d="M1,7H25" stroke={COUNTY} strokeWidth="3"/></Key>}
      {site && <Key label="Your selected area"><rect x="2" y="2" width="22" height="10" fill="none" stroke={SITE} strokeWidth="2.5"/></Key>}
      <p>Traced over {year} USGS lidar ground, around buildings. Storm drains and culverts are not included.</p>
      <Downloads svg={svg} name="watershed-diagram"/>
    </div>
  </div>;
}

export function SiteDiagram({ points, area, lines, arrows, topo, water, made, drainage, siteModel }) {
  const svg = useRef(), size = Math.sqrt(area), [show, setShow] = useState({contours: true, arrows: true, trees: true});
  const box = useMemo(() => { const xs = points.map(p => p[0]), ys = points.map(p => p[1]), m = Math.max(15, size*.2); return [Math.min(...xs)-m, Math.min(...ys)-m, Math.max(...xs)+m, Math.max(...ys)+m]; }, [points, size]);
  const f = useMemo(() => frame(box, 1200), [box]);
  const zones = useMemo(() => SITE_AREAS.map((color, k) => ({color, d: areaRings(drainage, water.areas, k).map(r => f.path(r, true)).join('')})), [drainage, water, f]);
  const streams = useMemo(() => drainagePaths(drainage, 800, [800, 5000, 25000], ([e, n]) => e > box[0] && e < box[2] && n > box[1] && n < box[3]), [drainage, box]);
  const labels = useMemo(() => {
    const result = [];
    for (const line of [...lines].sort((a, b) => b.index-a.index || b.length-a.length)) {
      if (line.length*f.k < 130 || result.length >= 45) continue;
      const i = Math.floor(line.points.length/2), [x, y] = f.at(line.points[i]), a = f.at(line.points[Math.max(0, i-4)]), b = f.at(line.points[Math.min(line.points.length-1, i+4)]);
      if (result.some(l => Math.hypot(l.x-x, l.y-y) < 70)) continue;
      let turn = Math.atan2(b[1]-a[1], b[0]-a[0])*180/Math.PI;
      if (turn > 90) turn -= 180; if (turn < -90) turn += 180; // never upside down
      result.push({x, y, turn, text: line.feet, index: line.index});
    }
    return result;
  }, [lines, f]);
  const trees = (siteModel.trees || []).filter(t => near([t.position], box));
  // Labels at the boundary point away from the middle of the site.
  const [mx, my] = f.at([(box[0]+box[2])/2, (box[1]+box[3])/2]);
  const beside = (at, text, color) => { const [x, y] = f.at(at), a = Math.atan2(y-my, x-mx), side = Math.cos(a) >= 0; return <Text x={x+(side ? 20 : -20)} y={y+Math.sin(a)*16+5} anchor={side ? 'start' : 'end'} size={15} color={color}>{text}</Text>; };
  const outline = f.path(points, true), slopes = arrows.arrows.map(a => a.slope).sort((a, b) => a-b), typical = slopes[Math.floor(slopes.length/2)];
  return <div className="diagram">
    <svg ref={svg} viewBox={`0 0 ${f.width} ${f.height.toFixed(0)}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label="Detailed drainage plan of the selected area">
      <defs><clipPath id="siteFrame"><rect width={f.width} height={f.height}/></clipPath></defs>
      <g clipPath="url(#siteFrame)">
      <rect width={f.width} height={f.height} fill="#eef2f0"/>
      <defs><clipPath id="siteShape"><path d={outline}/></clipPath></defs>
      <g clipPath="url(#siteShape)"><rect width={f.width} height={f.height} fill={SITE_AREAS[4]}/>{zones.map((z, i) => <path key={i} d={z.d} fill={z.color} fillRule="evenodd" stroke={z.color} strokeWidth="3"/>)}</g>
      <Context f={f} box={box} model={siteModel} detail/>
      {show.trees && trees.map((t, i) => { const [x, y] = f.at(t.position); return <circle key={i} cx={x} cy={y} r={Math.max(2, t.crown_diameter_m/2*f.k)} fill="#5f9f5a" fillOpacity=".28" stroke="#4c8848" strokeOpacity=".6"/>; })}
      <g fill="none" strokeLinejoin="round">{show.contours && lines.map((l, i) => <path key={i} d={f.path(l.points, l.closed)} stroke={l.index ? '#5c3d1e' : '#a07a50'} strokeWidth={l.index ? 2.2 : .9}/>)}</g>
      <Water f={f} paths={streams} widths={[1.8, 3.6, 6.5]}/>
      <Buildings f={f} box={box} model={siteModel} names/>
      {show.arrows && arrows.arrows.map((a, i) => { const s = arrowShape(a, arrows.length*.8); return <g key={i} stroke="#2f62c9" fill="#2f62c9"><path d={f.path([s.tail, s.neck])} strokeWidth="3"/><path d={f.path([s.left, s.tip, s.right], true)} strokeWidth="1" strokeLinejoin="round"/></g>; })}
      {show.contours && labels.map((l, i) => <Text key={i} x={l.x} y={l.y+4} size={l.index ? 14 : 11} color={l.index ? '#5c3d1e' : '#8a6438'} transform={`rotate(${l.turn.toFixed(1)} ${l.x.toFixed(1)} ${l.y.toFixed(1)})`}>{l.text}</Text>)}
      <path d={outline} fill="none" stroke={SITE} strokeWidth="5" strokeLinejoin="round"/>
      {water.inlets.map((q, i) => { const [x, y] = f.at(q.at); return <g key={i}><Badge x={x} y={y} text="+" fill="#1f8a70"/>{beside(q.at, `${ac(q.area_m2)} acres in`, '#14614e')}</g>; })}
      {water.outlets.map(o => { const [x, y] = f.at(o.at); return <g key={o.name}><Badge x={x} y={y} text={o.name} r={14}/>{beside(o.at, `${Math.round(o.share*100)}% out`, '#0b3f8a')}</g>; })}
      <NorthAndScale f={f}/>
      </g>
    </svg>
    <div className="diagramSide">
      <div className="diagramShow">{[['contours', 'Contours'], ['arrows', 'Arrows'], ['trees', 'Trees']].map(([k, label]) => <label key={k}><input type="checkbox" checked={show[k]} onChange={() => setShow(old => ({...old, [k]: !old[k]}))}/>{label}</label>)}</div>
      <h4>Water at your site</h4>
      <div className="factRow"><span>Site area</span><b>{acres(area).toFixed(2)} acres<br/>{ft2(area)} ft²</b></div>
      {lines.length > 0 && <div className="factRow"><span>Contour range</span><b>{lines[0].feet} to {lines.at(-1).feet} ft</b></div>}
      {typical !== undefined && <div className="factRow"><span>Typical slope</span><b>{(typical*100).toFixed(1)}%</b></div>}
      <div className="factRow"><span>Uphill land draining in</span><b>{water.reaches_edge ? 'at least ' : ''}{ac(water.incoming_m2)} acres</b></div>
      <div className="factRow"><span>Water arriving from uphill</span><b>{ft3(water.incoming_m3)} ft³</b></div>
      <div className="factRow"><span>Runoff made on the site</span><b>{ft3(made)} ft³</b></div>
      <h4 style={{marginTop: 16}}>Key</h4>
      {water.outlets.map((o, k) => <Key key={o.name} label={`Drains to outlet ${o.name} (${Math.round(o.share*100)}%)`}><rect x="2" y="1" width="22" height="12" rx="2" fill={SITE_AREAS[k]} stroke="#9aa8ab" strokeWidth=".7"/></Key>)}
      <Key label="Water enters, with uphill acres"><circle cx="13" cy="7" r="6.5" fill="#1f8a70"/><path d="M10,7H16M13,4V10" stroke="#fff" strokeWidth="1.8"/></Key>
      <Key label="Direction water runs"><path d="M2,7H16" stroke="#2f62c9" strokeWidth="2.5"/><path d="M15,2L24,7L15,12Z" fill="#2f62c9"/></Key>
      <Key label="Where water gathers"><path d="M1,11C9,3 15,12 25,4" stroke={WATER[2]} strokeWidth="3.5" fill="none"/></Key>
      <Key label="Contours: 1 ft thin, 5 ft bold"><path d="M1,4H25" stroke="#a07a50" strokeWidth="1"/><path d="M1,10H25" stroke="#5c3d1e" strokeWidth="2.4"/></Key>
      <p>{topo.note} Storm drains and curbs are not included.</p>
      <Downloads svg={svg} name="site-drainage-plan"/>
    </div>
  </div>;
}

// Small pictures in a round marker: a walker or a car.
function RouteIcon({ x, y, kind, r = 15 }) {
  const k = r/15;
  return <g transform={`translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${k})`}>
    <circle r="15" fill={kind === 'walks' ? WALK_COLOR : CAR_COLOR} stroke="#fff" strokeWidth="2.5"/>
    {kind === 'walks' ? <g stroke="#fff" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" fill="none"><circle cx="1" cy="-8" r="1.5" fill="#fff"/><path d="M.5,-4L-.5,2L3,5L4,10M-.5,2L-2,6L-5,10M.5,-4L-4,-1.5L-5,2M.5,-4L3.5,-.5L6.5,0"/></g>
      : <g><path d="M-9,4V0L-7,-1.5L-4.5,-6H4L7,-1.5L9,0V4Z" fill="#fff"/><path d="M-4.6,-1.5L-3,-4.2H-.5V-1.5ZM1,-1.5V-4.2H3L4.7,-1.5Z" fill={CAR_COLOR}/><circle cx="-5" cy="4.5" r="2.5" fill="#fff" stroke={CAR_COLOR} strokeWidth="1.4"/><circle cx="5" cy="4.5" r="2.5" fill="#fff" stroke={CAR_COLOR} strokeWidth="1.4"/></g>}
  </g>;
}

// Walking and car routes over a quiet plan: the whole study area, or the selected area when `points` is given.
export function RoutesDiagram({ routes, siteModel, site, points, area }) {
  const svg = useRef(), radius = siteModel.location.radius_m, detail = !!points;
  const box = useMemo(() => {
    if (!points) return [-radius*1.04, -radius*1.04, radius*1.04, radius*1.04];
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]), m = Math.max(25, Math.sqrt(area)*.3);
    return [Math.min(...xs)-m, Math.min(...ys)-m, Math.max(...xs)+m, Math.max(...ys)+m];
  }, [points, area, radius]);
  const f = useMemo(() => frame(box, 1200), [box]), clip = detail ? 'routeFrame' : 'routeCircle';
  const entries = useMemo(() => points && siteEntries(routes, points, Math.max(6, Math.sqrt(area)*.07)), [routes, points, area]);
  const crosses = line => { const xs = line.points.map(p => p[0]), ys = line.points.map(p => p[1]); return Math.max(...xs) > box[0] && Math.min(...xs) < box[2] && Math.max(...ys) > box[1] && Math.min(...ys) < box[3]; };
  const walks = routes.walks.filter(crosses), cars = routes.cars.filter(crosses), s = detail ? 1.7 : 1;
  const carWidth = l => detail ? Math.max(5, (l.width_m || 5)*f.k) : [3, 6, 10][l.size], walkWidth = l => [1.5, 3.4, 7.5][l.size]*s;
  const names = useMemo(() => {
    const longest = new Map(), result = [], inside = ([x, y]) => (detail || Math.hypot(x-f.width/2, y-f.height/2) < radius*f.k-60) && x > 90 && x < f.width-90 && y > 40 && y < f.height-60;
    for (const l of cars) if (l.name) for (let i = 1; i < l.points.length; i++) {
      const a = f.at(l.points[i-1]), b = f.at(l.points[i]), length = Math.hypot(a[0]-b[0], a[1]-b[1]), at = [(a[0]+b[0])/2, (a[1]+b[1])/2];
      if (inside(at) && length > (longest.get(l.name)?.length || 0)) longest.set(l.name, {name: l.name, length, at, size: l.size, turn: Math.atan2(b[1]-a[1], b[0]-a[0])*180/Math.PI});
    }
    for (const n of [...longest.values()].sort((a, b) => b.size-a.size || b.length-a.length)) {
      if (n.length < 28 || result.some(r => Math.hypot(r.at[0]-n.at[0], r.at[1]-n.at[1]) < 95)) continue;
      result.push({...n, turn: n.turn > 90 ? n.turn-180 : n.turn < -90 ? n.turn+180 : n.turn}); // never upside down
    }
    return result;
  }, [routes, f]);
  const trees = (siteModel.trees || []).filter(t => near([t.position], box)), [cx, cy] = f.at([0, 0]);
  const line = {fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round'};
  const arrows = routes.arrows.filter(a => near([a.at], box) && !siteModel.buildings.some(b => pointInPolygon(a.at, b.outline))), crossings = routes.crossings.filter(c => near([c.at], box));
  return <div className="diagram">
    <svg ref={svg} viewBox={`0 0 ${f.width} ${f.height.toFixed(0)}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label={`Walking and car routes ${detail ? 'around the selected area' : 'in the study area'}`}>
      <rect width={f.width} height={f.height} fill="#fff"/>
      <defs><clipPath id={clip}>{detail ? <rect width={f.width} height={f.height}/> : <circle cx={cx} cy={cy} r={radius*f.k}/>}</clipPath></defs>
      <g clipPath={`url(#${clip})`}>
        <rect width={f.width} height={f.height} fill="#f4f6f3"/>
        {trees.map((t, i) => { const [x, y] = f.at(t.position); return <circle key={i} cx={x.toFixed(1)} cy={y.toFixed(1)} r={Math.max(1.5, t.crown_diameter_m/2*f.k).toFixed(1)} fill="#cfe0c8" fillOpacity=".55"/>; })}
        {points && <path d={f.path(points, true)} fill="#ffe9a8" fillOpacity=".55"/>}
        <g {...line}>{cars.map((l, i) => <path key={i} d={f.path(l.points)} stroke="#fff" strokeWidth={carWidth(l)+4}/>)}</g>
        <g {...line} stroke={CAR_COLOR}>{cars.map((l, i) => <path key={i} d={f.path(l.points)} strokeWidth={carWidth(l)} strokeOpacity={l.size ? 1 : .6} strokeLinecap={l.limited ? 'butt' : 'round'} strokeDasharray={l.limited ? '9 6' : undefined}>{l.name && <title>{l.name}</title>}</path>)}</g>
        <Buildings f={f} box={box} model={siteModel} fill="#d9dfe0"/>
        <g {...line}>{walks.filter(l => l.size === 2).map((l, i) => <path key={i} d={f.path(l.points)} stroke="#fff" strokeWidth={walkWidth(l)+4}/>)}</g>
        <g {...line} stroke={WALK_COLOR}>{walks.map((l, i) => <path key={i} d={f.path(l.points)} strokeWidth={walkWidth(l)} strokeOpacity={l.size ? 1 : detail ? .7 : .5} strokeDasharray={l.street ? `${walkWidth(l)*1.5} ${walkWidth(l)*1.9}` : undefined}/>)}</g>
        <g {...line} strokeLinecap="butt" stroke="#7a2c00">{walks.filter(l => l.steps).map((l, i) => <path key={i} d={f.path(l.points)} strokeWidth={(detail ? 5 : 3)+walkWidth(l)} strokeDasharray={detail ? '2.5 4' : '1.6 2.4'}/>)}</g>
        {crossings.map((c, i) => { const [x, y] = f.at(c.at), r = detail ? 7.5 : 3.2; return <g key={i} transform={`translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${(-Math.atan2(c.direction[1], c.direction[0])*180/Math.PI).toFixed(0)})`}><rect x={-r*1.5} y={-r*1.1} width={r*3} height={r*2.2} rx="1.5" fill="#fff" stroke={INK} strokeWidth="1.2"/>{[-.95, -.1, .75].map(k => <rect key={k} x={r*k-r*.1} y={-r*.85} width={r*.45} height={r*1.7} fill={INK}/>)}</g>; })}
        {arrows.map((a, i) => { const [x, y] = f.at(a.at); return <path key={i} d="M-6,-7L9,0L-6,7L-2.5,0Z" transform={`translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${(-Math.atan2(a.direction[1], a.direction[0])*180/Math.PI).toFixed(0)}) scale(${s})`} fill="#ffd84d" stroke={INK} strokeWidth="1.2" strokeLinejoin="round"/>; })}
        {(points || site) && <path d={f.path(points || site, true)} fill="none" stroke={INK} strokeWidth={detail ? 4 : 3} strokeDasharray="14 7" strokeLinejoin="round"/>}
        {detail && <Buildings f={f} box={box} model={siteModel} names shapes={false}/>}
        {names.map(n => <Text key={n.name} x={n.at[0]} y={n.at[1]+5} size={detail ? 17 : 14} halo={5} transform={`rotate(${n.turn.toFixed(1)} ${n.at[0].toFixed(1)} ${n.at[1].toFixed(1)})`}>{n.name}</Text>)}
        {entries && ['walks', 'cars'].map(kind => entries[kind].map((e, i) => { const [x, y] = f.at(e.at), [dx, dy] = [e.inward[0], -e.inward[1]], r = e.size === 2 ? 18 : 13; return <g key={kind+i}><path d="M0,-8L14,0L0,8Z" transform={`translate(${x+dx*(r-2)},${y+dy*(r-2)}) rotate(${Math.atan2(dy, dx)*180/Math.PI})`} fill={kind === 'walks' ? WALK_COLOR : CAR_COLOR} stroke="#fff" strokeWidth="2"/><RouteIcon x={x-dx*3} y={y-dy*3} kind={kind} r={r}/></g>; }))}
      </g>
      {!detail && <circle cx={cx} cy={cy} r={radius*f.k} fill="none" stroke={INK} strokeWidth="2"/>}
      <NorthAndScale f={f}/>
    </svg>
    <div className="diagramSide">
      <h4>{detail ? 'Getting to your site' : 'Routes in the study area'}</h4>
      {detail ? <>
        <div className="factRow"><span>Places to walk in</span><b>{entries.walks.length}</b></div>
        <div className="factRow"><span>On a main walk</span><b>{entries.walks.filter(e => e.size === 2).length}</b></div>
        <div className="factRow"><span>Places to drive in</span><b>{entries.cars.length}</b></div>
      </> : <>
        <div className="factRow"><span>Paths and sidewalks</span><b>{miles(routes.walk_m).toFixed(1)} miles</b></div>
        <div className="factRow"><span>Streets and driveways</span><b>{miles(routes.car_m).toFixed(1)} miles</b></div>
        <div className="factRow"><span>One-way streets</span><b>{miles(routes.oneway_m).toFixed(1)} miles</b></div>
        <div className="factRow"><span>Marked crosswalks</span><b>{routes.crossings.length}</b></div>
      </>}
      <h4 style={{marginTop: 16}}>People walking</h4>
      <Key label="Main walk"><path d="M2,7H24" stroke={WALK_COLOR} strokeWidth="6.5" strokeLinecap="round"/></Key>
      <Key label="Secondary walk"><path d="M2,7H24" stroke={WALK_COLOR} strokeWidth="3.4" strokeLinecap="round"/></Key>
      <Key label="Other path or sidewalk"><path d="M2,7H24" stroke={WALK_COLOR} strokeOpacity=".7" strokeWidth="1.5"/></Key>
      {walks.some(l => l.street) && <Key label="Walk along a street"><path d="M3,7H24" stroke={WALK_COLOR} strokeWidth="4" strokeLinecap="round" strokeDasharray="5 7"/></Key>}
      <Key label="Steps"><path d="M2,7H24" stroke="#7a2c00" strokeWidth="9" strokeDasharray="2 2.6"/></Key>
      <Key label="Crosswalk"><rect x="5" y="1.5" width="16" height="11" rx="1.5" fill="#fff" stroke={INK}/><path d="M9,3V11M13,3V11M17,3V11" stroke={INK} strokeWidth="2.2"/></Key>
      {detail && <Key label="Way in on foot"><RouteIcon x={13} y={7} kind="walks" r={6.5}/></Key>}
      <h4 style={{marginTop: 16}}>Cars</h4>
      <Key label="Main street"><path d="M2,7H24" stroke={CAR_COLOR} strokeWidth="9"/></Key>
      <Key label="Local street"><path d="M2,7H24" stroke={CAR_COLOR} strokeWidth="5.5"/></Key>
      <Key label="Service road, driveway or parking"><path d="M2,7H24" stroke={CAR_COLOR} strokeOpacity=".6" strokeWidth="3"/></Key>
      {cars.some(l => l.limited) && <Key label="Permit or private access"><path d="M2,7H24" stroke={CAR_COLOR} strokeWidth="4" strokeDasharray="5 3"/></Key>}
      {arrows.length > 0 && <Key label="One-way direction"><path d="M7,1L21,7L7,13L10,7Z" fill="#ffd84d" stroke={INK}/></Key>}
      {detail && <Key label="Way in by car"><RouteIcon x={13} y={7} kind="cars" r={6.5}/></Key>}
      <p>Streets and paths from OpenStreetMap. Main walks are estimated: they are the paths shared by the most shortest walks between {Math.round(routes.places)} buildings and edges of the study area. They are not pedestrian counts.</p>
      <Downloads svg={svg} name={detail ? 'site-routes-plan' : 'routes-diagram'}/>
    </div>
  </div>;
}
