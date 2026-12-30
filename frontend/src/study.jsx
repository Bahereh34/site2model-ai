// Detailed analysis of one drawn site, on its own page in a new browser tab.
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Buildings, Context, Downloads, frame, Key, near, NorthAndScale, RoutesDiagram, SiteDiagram, Text, WatershedDiagram } from './diagrams.jsx';
import { CoverBars, Figure, GroupedBars, RampLegend, rampColor, SOLAR_RAMP, Stat, TableView } from './report.jsx';
import { studyRoutes } from './routes.js';
import { landCover, pointInPolygon, runoff, runoffMap, unmappedPaving } from './runoff.js';
import { bounds, hexRgb, localSite, raster, siteWindow, SiteView, slopeClass, SLOPES, SUN_DATES, sunPainter } from './site3d.jsx';
import { PlanDrawing } from './plan.jsx';
import { BigSections } from './section.jsx';
import { loadSite } from './snapshot.js';
import { averageWithin, solarMap } from './solar.js';
import { elevationAt, runoffArrows, siteContours, siteDxf } from './topo.js';
import { acres, cubicFeet, feet, ft, ft2, ft3, meters, rainIn, rainMm, solarBtu } from './units.js';
import { prepareDrainage, siteDrainage, studyWatersheds } from './watershed.js';

const INK = '#14282e', SITE = '#d9381e';
const compact = v => Number(v).toLocaleString(undefined, {notation: 'compact', maximumFractionDigits: 1});

function useFetched(post, path, body) {
  const [state, setState] = useState({}), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!body) return;
    let current = true;
    setState({});
    post(path, body).then(data => current && setState({data}), err => current && setState({error: err.message}));
    return () => { current = false; };
  }, [post, path, body, attempt]);
  return {...state, retry: () => setAttempt(n => n+1)};
}

function slopeAt(topo, e, n) {
  const d = Math.max(1.5, topo.step_m), v = [[-d, 0], [d, 0], [0, -d], [0, d]].map(([a, b]) => elevationAt(topo, e+a, n+b));
  return v.some(q => q == null) ? null : Math.hypot(v[1]-v[0], v[3]-v[2])/(2*d);
}

// Elevations and slopes inside the boundary, sampled about every meter.
function groundFacts(topo, polygon, area) {
  const [w, s, e, n] = bounds(polygon, 0), step = Math.max(topo.step_m, Math.sqrt(area)/250), classes = SLOPES.map(() => 0);
  let low = null, high = null, sum = 0, count = 0;
  for (let y = s+step/2; y < n; y += step) for (let x = w+step/2; x < e; x += step) {
    if (!pointInPolygon([x, y], polygon)) continue;
    const z = elevationAt(topo, x, y), slope = slopeAt(topo, x, y);
    if (z == null || slope == null) continue;
    if (!low || z < low.z) low = {z, at: [x, y]};
    if (!high || z > high.z) high = {z, at: [x, y]};
    sum += slope; count++; classes[slopeClass(slope)]++;
  }
  return count ? {low, high, slope: sum/count, classes: classes.map(c => c/count)} : null;
}

function SlopeDiagram({ topo, points, siteModel, facts, sections }) {
  const svg = useRef(), box = useMemo(() => bounds(points, 12), [points]), f = useMemo(() => frame(box, 1200), [box]);
  const outside = useMemo(() => [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]], [box]);
  const picture = useMemo(() => raster(box, 1200, (e, n) => { const v = slopeAt(topo, e, n); return v == null ? null : hexRgb(SLOPES[slopeClass(v)][1]); }).toDataURL('image/png'), [topo, box]);
  const lines = useMemo(() => siteContours(topo, outside, 1), [topo, outside]);
  const labels = useMemo(() => {
    const result = [];
    for (const l of [...lines].sort((a, b) => b.index-a.index || b.length-a.length)) for (const share of [.5, .2, .8]) {
      const i = Math.floor((l.points.length-1)*share), [x, y] = f.at(l.points[i]);
      if (l.length*f.k < 150 || result.length > 70 || x < 30 || y < 30 || x > f.width-30 || y > f.height-60 || result.some(q => Math.hypot(q.x-x, q.y-y) < 85) || siteModel.buildings.some(b => pointInPolygon(l.points[i], b.outline))) continue;
      result.push({x, y, text: l.feet, index: l.index});
    }
    return result;
  }, [lines, f, siteModel]);
  const outline = f.path(points, true), spot = (at, z, mark) => { const [x, y] = f.at(at), left = x > f.width-150; return <g key={mark+x+y}><path d={`M${x-6},${y}H${x+6}M${x},${y-6}V${y+6}`} stroke={SITE} strokeWidth="2.5"/><Text x={x+(left ? -10 : 10)} y={y-8} anchor={left ? 'end' : 'start'} size={14}>{mark}{feet(z).toFixed(1)}</Text></g>; };
  return <div className="diagram">
    <svg ref={svg} viewBox={`0 0 ${f.width} ${f.height.toFixed(0)}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label="Topography and slope of the site">
      <defs><clipPath id="slopeFrame"><rect width={f.width} height={f.height}/></clipPath></defs>
      <g clipPath="url(#slopeFrame)">
        <image href={picture} width={f.width} height={f.height} preserveAspectRatio="none"/>
        <g fill="none" strokeLinejoin="round">{lines.map((l, i) => <path key={i} d={f.path(l.points, l.closed)} stroke="#5c3d1e" strokeOpacity={l.index ? 1 : .75} strokeWidth={l.index ? 2.6 : 1}/>)}</g>
        <Buildings f={f} box={box} model={siteModel} names/>
        <path d={`M0,0H${f.width}V${f.height}H0Z${outline}`} fill="#fff" fillOpacity=".5" fillRule="evenodd"/>
        {labels.map((l, i) => <Text key={i} x={l.x} y={l.y+4} size={l.index ? 14 : 11} color="#5c3d1e">{l.text}</Text>)}
        {sections.map(s => { const [a, b] = [f.at(s.from), f.at(s.to)]; return <g key={s.name}><path d={`M${a}L${b}`} stroke={INK} strokeWidth="1.8" strokeDasharray="18 5 4 5"/>{[[a, s.name], [b, `${s.name}′`]].map(([[x, y], t]) => { const u = Math.max(22, Math.min(f.width-22, x)), v = Math.max(22, Math.min(f.height-22, y)); return <g key={t}><circle cx={u} cy={v} r="15" fill={INK}/><text x={u} y={v+5} fontSize="15" fontWeight="700" textAnchor="middle" fill="#fff">{t}</text></g>; })}</g>; })}
        <path d={outline} fill="none" stroke={SITE} strokeWidth="4.5" strokeLinejoin="round"/>
        {points.length <= 12 && points.map(p => { const z = elevationAt(topo, ...p), [x, y] = f.at(p); return z == null || (facts && [facts.low, facts.high].some(q => { const [u, v] = f.at(q.at); return Math.abs(u-x) < 130 && Math.abs(v-y) < 22; })) ? null : spot(p, z, ''); })}
        {facts && spot(facts.low.at, facts.low.z, 'Low ')}{facts && spot(facts.high.at, facts.high.z, 'High ')}
        <NorthAndScale f={f}/>
      </g>
    </svg>
    <div className="diagramSide">
      <h4>Slope of the site</h4>
      <table className="shedTable"><thead><tr><th>Slope</th><th>Share</th></tr></thead><tbody>{SLOPES.map(([, color, label], i) => <tr key={label}><td><i style={{background: color, outline: '1px solid #b9c8c6'}}/>{label}</td><td>{facts ? Math.round(facts.classes[i]*100) : 0}%</td></tr>)}</tbody></table>
      <Key label="Contours: 1 ft thin, 5 ft bold"><path d="M1,4H25" stroke="#5c3d1e" strokeWidth="1"/><path d="M1,10H25" stroke="#5c3d1e" strokeWidth="2.6"/></Key>
      <Key label="Spot elevation in feet"><path d="M7,7H19M13,1V13" stroke={SITE} strokeWidth="2.5"/></Key>
      <Key label="Section line, drawn below"><path d="M1,7H25" stroke={INK} strokeWidth="1.8" strokeDasharray="9 3 2 3"/></Key>
      <p>{topo.note} Heights are {topo.measured ? 'above sea level (NAVD88)' : 'approximate'}.</p>
      <Downloads svg={svg} name="site-topography-slope"/>
    </div>
  </div>;
}

// Cut through the ground and buildings along a line, at true scale.
function SectionDrawing({ section, topo, points, siteModel, unknownHeight }) {
  const svg = useRef(), {from, to, name} = section, length = Math.hypot(to[0]-from[0], to[1]-from[1]), count = 600;
  const cut = useMemo(() => {
    const at = d => [from[0]+(to[0]-from[0])*d/length, from[1]+(to[1]-from[1])*d/length], ground = [], inside = [];
    for (let i = 0; i <= count; i++) { const d = i/count*length, z = elevationAt(topo, ...at(d)); if (z != null) ground.push([d, z]); inside.push(pointInPolygon(at(d), points)); }
    const groundAt = d => ground.reduce((a, b) => Math.abs(b[0]-d) < Math.abs(a[0]-d) ? b : a)[1];
    const blocks = [];
    if (ground.length) for (const b of siteModel.buildings) for (const part of b.parts?.length ? b.parts : [{outline: b.outline, holes: [], base_m: 0, top_m: b.height_m ?? unknownHeight}]) {
      let run = null;
      for (let i = 0; i <= count+1; i++) {
        const d = i/count*length, p = at(d), hit = i <= count && pointInPolygon(p, part.outline) && !part.holes.some(h => pointInPolygon(p, h));
        if (hit && run === null) run = d;
        if (!hit && run !== null) { blocks.push({a: run, b: d, building: b, top: part.top_m}); run = null; }
      }
    }
    // All parts of one building stand on the same level, as in the 3D model.
    const base = new Map();
    for (const q of blocks) base.set(q.building, Math.min(base.get(q.building) ?? Infinity, groundAt(q.a), groundAt(q.b)));
    const trees = !ground.length ? [] : (siteModel.trees || []).flatMap(t => {
      const dx = (to[0]-from[0])/length, dy = (to[1]-from[1])/length, x = t.position[0]-from[0], y = t.position[1]-from[1], d = x*dx+y*dy;
      return Math.abs(x*dy-y*dx) < Math.max(2, t.crown_diameter_m/2) && d > 0 && d < length ? [{d, z: groundAt(d), h: t.height_m, w: t.crown_diameter_m}] : [];
    });
    const edges = []; for (let i = 1; i <= count; i++) if (inside[i] !== inside[i-1]) edges.push(i/count*length);
    return {ground, blocks: blocks.map(q => ({...q, base: base.get(q.building)})), trees, edges, groundAt};
  }, [topo, from, to, length, points, siteModel, unknownHeight]);
  if (cut.ground.length < 2) return <p className="figNote">No ground data along this line.</p>;
  const left = 60, width = 1200, k = (width-left-20)/length, zs = cut.ground.map(g => g[1]), low = Math.min(...zs)-3, high = Math.max(...zs, ...cut.blocks.map(b => b.base+b.top), ...cut.trees.map(t => t.z+t.h))+4;
  const X = d => left+d*k, Y = z => 26+(high-z)*k, bottom = Y(low), height = bottom+44;
  const step = [5, 10, 20, 50, 100].find(s => meters(s)*k >= 24) || 200, ticks = []; for (let t = Math.ceil(feet(low)/step)*step; meters(t) < high; t += step) ticks.push(t);
  const run = [20, 50, 100, 200, 500, 1000].find(s => meters(s)*k >= 90) || 2000, marks = []; for (let t = 0; meters(t) <= length; t += run) marks.push(t);
  const line = cut.ground.map(([d, z], i) => `${i ? 'L' : 'M'}${X(d).toFixed(1)},${Y(z).toFixed(1)}`).join('');
  return <div className="sectionDrawing">
    <svg ref={svg} viewBox={`0 0 ${width} ${height.toFixed(0)}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label={`Section ${name}`}>
      <rect width={width} height={height} fill="#fff"/>
      {ticks.map(t => <g key={t}><path d={`M${left},${Y(meters(t))}H${width-20}`} stroke="#e3eaec"/><text x={left-8} y={Y(meters(t))+4} fontSize="12" textAnchor="end" fill="#60757a">{t} ft</text></g>)}
      {cut.trees.map((t, i) => <g key={i} fill="#8fbf86" fillOpacity=".55"><rect x={X(t.d)-1.2} y={Y(t.z+t.h*.4)} width="2.4" height={t.h*.4*k} fill="#8a7350"/><ellipse cx={X(t.d)} cy={Y(t.z+t.h*.65)} rx={t.w/2*k} ry={t.h*.35*k}/></g>)}
      {cut.blocks.map((b, i) => <rect key={i} x={X(b.a)} y={Y(b.base+b.top)} width={Math.max(1, (b.b-b.a)*k)} height={Math.max(0, b.top*k)} fill={b.building.proposed ? '#ffb35c' : '#cfd6d8'} stroke={INK} strokeWidth="1.2"/>)}
      <path d={`${line}L${X(cut.ground.at(-1)[0])},${bottom}L${X(cut.ground[0][0])},${bottom}Z`} fill="#e6d8c4"/><path d={line} fill="none" stroke="#5c3d1e" strokeWidth="3"/>
      {cut.edges.map((d, i) => <g key={i}><path d={`M${X(d)},26V${bottom}`} stroke={SITE} strokeWidth="2" strokeDasharray="7 5"/><Text x={X(d)} y={18} size={12} color={SITE}>Boundary</Text></g>)}
      {marks.map(t => <g key={t}><path d={`M${X(meters(t))},${bottom}v6`} stroke={INK}/><text x={X(meters(t))} y={bottom+20} fontSize="12" textAnchor="middle" fill="#60757a">{t} ft</text></g>)}
      <Text x={left+4} y={height-6} size={14} anchor="start">{name}</Text><Text x={width-24} y={height-6} size={14} anchor="end">{`${name}′`}</Text>
    </svg>
    <Downloads svg={svg} name={`site-section-${name}`}/>
  </div>;
}

// Sun on the ground of the site only, on a grid of about 2.5 ft. Surroundings still cast their shade.
function useSiteSun(site, light) {
  const [maps, setMaps] = useState(null);
  useEffect(() => {
    if (!light) return;
    const box = bounds(site.points, 12), cx = (box[0]+box[2])/2, cy = (box[1]+box[3])/2, half = Math.hypot(box[2]-box[0], box[3]-box[1])/2, radius = half+100, shift = ([e, n]) => [e-cx, n-cy], reach = siteWindow(site.points, site.model.location.radius_m).half; // as far as the 3D view shows
    const {siteModel, unknownHeight, year} = site, {climate, sky} = light, t = siteModel.terrain;
    let terrain = t;
    if (t && t.status !== 'disabled') {
      const n = 161, h = [], at = v => Math.max(0, Math.min(t.n-1, (v+t.radius_m)/(2*t.radius_m)*(t.n-1)));
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const x = at(cx-radius+2*radius*c/(n-1)), y = at(cy-radius+2*radius*r/(n-1)), x0 = Math.min(t.n-2, Math.floor(x)), y0 = Math.min(t.n-2, Math.floor(y)), a = x-x0, b = y-y0, z = t.elevations_m;
        h.push((1-b)*((1-a)*z[y0*t.n+x0]+a*z[y0*t.n+x0+1])+b*((1-a)*z[(y0+1)*t.n+x0]+a*z[(y0+1)*t.n+x0+1]));
      }
      terrain = {...t, n, radius_m: radius, elevations_m: h};
    }
    const reaches = p => Math.abs(p[0]) < radius && Math.abs(p[1]) < radius;
    const buildings = siteModel.buildings.filter(b => b.outline?.length > 2 && b.outline.some(p => reaches(shift(p)))).map(b => ({...b, outline: b.outline.map(shift), parts: b.parts?.map(p => ({...p, outline: p.outline.map(shift), holes: p.holes.map(q => q.map(shift))}))}));
    const trees = (siteModel.trees || []).filter(q => reaches(shift(q.position))).map(q => ({...q, position: shift(q.position)}));
    const input = {terrain, buildings, trees, unknownHeight, radius, latitude: siteModel.location.lat, longitude: siteModel.location.lon, climate, sky, mode: 'day', n: Math.min(440, Math.round(2*radius/.75)), within: [-reach, -reach, reach, reach]};
    const polygon = site.points.map(shift), all = {min_east: -radius, max_east: radius, min_north: -radius, max_north: radius};
    const dates = SUN_DATES.map(d => new Date(year, d[1], 21, 12)), finish = list => setMaps(list.map(map => ({map, center: [cx, cy], box, mean: averageWithin(map, all, polygon)})));
    const worker = new Worker(new URL('./sun.worker.js', import.meta.url), {type: 'module'});
    // If the browser cannot run it next to the page, work it out here instead.
    const here = () => { worker.terminate(); finish(dates.map(date => solarMap({...input, date}))); };
    worker.onmessage = ({data}) => { if (data.error) here(); else { worker.terminate(); finish(data.maps); } };
    worker.onerror = here;
    worker.postMessage({input, dates});
    return () => worker.terminate();
  }, [site, light]);
  return maps;
}

function SunPlan({ sun, max, title, name, points, siteModel }) {
  const svg = useRef(), {box} = sun, f = useMemo(() => frame(box, 900), [box]);
  const picture = useMemo(() => raster(box, 900, sunPainter(sun, v => rampColor(SOLAR_RAMP, v/max))).toDataURL('image/png'), [sun, box, max]);
  return <div className="sunPlan"><h4>{title}</h4>
    <svg ref={svg} viewBox={`0 0 ${f.width} ${f.height.toFixed(0)}`} fontFamily="system-ui, Segoe UI, sans-serif" role="img" aria-label={`Sun on the site, ${title}`}>
      <defs><clipPath id={name}><rect width={f.width} height={f.height}/></clipPath></defs>
      <g clipPath={`url(#${name})`}><rect width={f.width} height={f.height} fill="#fff"/><image href={picture} width={f.width} height={f.height} preserveAspectRatio="none"/>
        <Buildings f={f} box={box} model={siteModel}/><path d={f.path(points, true)} fill="none" stroke="#0b57d0" strokeWidth="5" strokeLinejoin="round"/><NorthAndScale f={f}/></g>
    </svg>
    <p>{sun.mean == null ? 'No open ground on the site.' : <>Site average: <b>{Math.round(solarBtu(sun.mean, 'day')).toLocaleString()} Btu/ft² per day</b></>}</p>
    <Downloads svg={svg} name={name}/>
  </div>;
}

const sunColor = t => rampColor(SOLAR_RAMP, t);

// The big sections on a page of their own, for the area picked with the Big sections tool. A site boundary is not needed.
function SectionPage({ site, post, parts }) {
  const {siteModel, sectionArea: {at: [x, y], half}, unknownHeight} = site, {lat, lon, radius_m: radius, address} = siteModel.location, {terrainHeight} = parts;
  const body = useMemo(() => ({lat, lon, radius_m: radius, polygon: [[x-half, y-half], [x+half, y-half], [x+half, y+half], [x-half, y+half]]}), [site]), load = useFetched(post, '/api/site-topography', body);
  const local = useMemo(() => {
    if (!load.data && !load.error) return null;
    const block = localSite({siteModel, points: body.polygon, routes: {walks: [], cars: [], arrows: []}}, load.data, 0);
    return {...block, points: site.points.map(([e, n]) => [e-block.center[0], n-block.center[1]])}; // the boundary is only shown, if there is one
  }, [site, load.data, load.error]);
  const heightAt = useMemo(() => local && ((e, n) => terrainHeight(local.terrain, e, n)), [local, terrainHeight]);
  const [cuts, setCuts] = useState({A: {along: 'we', at: 0}, B: {along: 'sn', at: 0}});
  return <div className="reportPage studyPage">
    <header className="reportHeader">
      <button className="backButton" onClick={() => backToModel(site)}>← Back to 3D model</button>
      <div><strong>Big sections</strong><span>{address} · {ft(half*2, 0)} × {ft(half*2, 0)} ft area</span></div>
      <button className="backButton" onClick={() => window.print()}>Print / save PDF</button>
    </header>
    <div className="reportBody"><div className="figureGrid"><div id="bigsection" className="studyPart"><Figure title="Two big sections" caption="Detailed cuts through the ground, buildings, streets and trees, with what stands behind them. Move and turn sections A and B separately." full>
      {local ? <BigSections local={local} cuts={cuts} onCut={(name, cut) => setCuts(old => ({...old, [name]: cut}))} heightAt={heightAt} fallback={unknownHeight}/> : <p className="calculating">Drawing the sections…</p>}
      {load.error && <p className="figNote">Detailed ground elevations could not be loaded, so the ground is less exact. <button className="backButton" onClick={load.retry}>Try again</button></p>}</Figure></div></div>
      <p className="methodFoot">Concept design only, not a land survey. Streets, paths and building outlines: © OpenStreetMap contributors.</p></div>
  </div>;
}

export function SiteStudy({ id, post, parts }) {
  const [site, setSite] = useState(undefined);
  useEffect(() => { loadSite(id).then(s => setSite(s), () => setSite(null)); }, [id]);
  useEffect(() => { document.title = site ? `${site.sectionArea ? 'Big sections' : 'Site analysis'}: ${site.model.location.address}` : 'Site analysis'; }, [site]);
  if (site === undefined) return <p className="studyMessage">Opening your site…</p>;
  if (!site) return <div className="studyMessage"><h2>This site is no longer saved</h2><p>Go back to the 3D model and open it again.</p><a href="/">Open Site2Model</a></div>;
  if (site.sectionArea) return <SectionPage site={site} post={post} parts={parts}/>;
  return <StudyPage site={site} post={post} parts={parts}/>;
}

// Goes to the 3D tab this page came from. If that tab was closed or lost its site, the site is opened again.
function backToModel(site) {
  const again = `${window.location.pathname}?from=${site.id}`, tab = window.open('', site.home || '_blank');
  if (!tab) { window.location.href = again; return; }
  let ready = false;
  try { ready = tab.site2modelReady; } catch { /* the tab has moved to another website */ }
  if (!ready) tab.location.href = again;
  tab.focus();
  // Some browsers refuse to switch tabs and say nothing. If this page is still in front, open the 3D model here instead.
  setTimeout(() => { if (document.visibilityState === 'visible' && document.hasFocus()) window.location.href = again; }, 700);
}

function StudyPage({ site, post, parts }) {
  const {model, siteModel, coverAfter, points, metrics, soilShares, rainDepth, stormKey, solidOutlines} = site, {lat, lon, radius_m: radius} = model.location, {area} = metrics;
  const topoBody = useMemo(() => ({lat, lon, radius_m: radius, polygon: points}), [site]), shedBody = useMemo(() => ({lat, lon, radius_m: radius, ...solidOutlines}), [site]);
  const topoLoad = useFetched(post, '/api/site-topography', topoBody), shedLoad = useFetched(post, '/api/watershed', shedBody), topo = topoLoad.data;
  // Finer ground for everything the 3D view shows, not only the site itself.
  const wideBody = useMemo(() => { const [w, s, e, n] = siteWindow(points, radius).box; return {lat, lon, radius_m: radius, polygon: [[w, s], [e, s], [e, n], [w, n]]}; }, [site]), wideLoad = useFetched(post, '/api/site-topography', wideBody);
  const windBody = useMemo(() => ({lat, lon, radius_m: radius}), [site]), detailLoad = useFetched(post, '/api/plan-details', windBody), planBox = useMemo(() => siteWindow(points, radius).box, [site]);
  const unmapped = useMemo(() => unmappedPaving(model), [model]);
  const drainage = useMemo(() => shedLoad.data ? prepareDrainage(shedLoad.data) : null, [shedLoad.data]);
  const depths = useMemo(() => drainage && runoffMap(coverAfter, unmapped, soilShares, rainDepth, radius), [drainage, site]);
  const water = useMemo(() => drainage && siteDrainage(drainage, depths, points, radius), [drainage, depths, site]);
  const watersheds = useMemo(() => drainage && studyWatersheds(drainage, depths, radius), [drainage, depths, radius]);
  const lines = useMemo(() => topo && siteContours(topo, points, 1), [topo, points]);
  const arrows = useMemo(() => topo && runoffArrows(topo, points, area, coverAfter.buildings.map(b => b.outline)), [topo, site]);
  const facts = useMemo(() => topo && groundFacts(topo, points, area), [topo, points]);
  const routes = useMemo(() => studyRoutes(model.roads, model.buildings, radius), [model]);
  const cover = useMemo(() => {
    const shape = {polygon: points, area};
    return {before: landCover({buildings: model.buildings, roads: model.roads, trees: model.trees || []}, unmapped, shape), after: landCover(coverAfter, unmapped, shape)};
  }, [site]);
  // Average weather comes with the site if the 3D view had loaded it; otherwise it is fetched here.
  const sunBody = useMemo(() => site.climate ? null : {lat, lon, radius_m: radius}, [site]), sunLoad = useFetched(post, '/api/solar-climate', sunBody);
  const light = useMemo(() => site.climate ? {climate: site.climate, sky: site.sky} : sunLoad.data?.status === 'available' ? {climate: sunLoad.data, sky: 'typical'} : sunLoad.data || sunLoad.error ? {climate: null, sky: 'clear'} : null, [site, sunLoad.data, sunLoad.error]);
  const windLoad = useFetched(post, '/api/wind-climate', windBody), climate = windLoad.data || (windLoad.error ? {status: 'unavailable'} : null), [ask, setAsk] = useState(null);
  // The block of ground that the 3D view and the big section share, and the line they are cut along.
  const local = useMemo(() => wideLoad.data || wideLoad.error ? localSite({siteModel, points, routes, lines, arrows, drainage}, wideLoad.data) : null, [site, routes, lines, arrows, drainage, wideLoad.data, wideLoad.error]);
  const [cuts, setCuts] = useState({A: {along: 'we', at: 0}, B: {along: 'sn', at: 0}}), setCut = (name, cut) => setCuts(old => ({...old, [name]: cut})), {terrainHeight} = parts, heightAt = useMemo(() => local && ((e, n) => terrainHeight(local.terrain, e, n)), [local, terrainHeight]);
  // The same two lines, just past the boundary, for the contour plan and the ground sections.
  const settled = useDeferredValue(cuts), sections = useMemo(() => { if (!local) return []; const [w, s, e, n] = bounds(points, 12), [x, y] = local.center; return Object.entries(settled).map(([name, c]) => c.along === 'we' ? {name, from: [w, y+c.at], to: [e, y+c.at]} : {name, from: [x+c.at, s], to: [x+c.at, n]}); }, [points, local, settled]);
  const sun = useSiteSun(site, light), sunMax = sun && Math.max(...sun.map(s => s.map.scale));
  const storms = model.hydrology?.rainfall?.depth_24h_mm, chosen = storms?.[stormKey] ? stormKey : null;
  const rows = (storms ? Object.entries(storms).filter(([y]) => Number(y) <= 100).map(([y, mm]) => [`${y}-yr`, mm]) : [1, 2, 3, 4, 6, 8].map(d => [`${d} in`, rainMm(d)])).map(([label, rain]) => ({label, rain, before: runoff(cover.before, soilShares, rain), after: runoff(cover.after, soilShares, rain)}));
  const now = runoff(cover.after, soilShares, rainDepth), onSite = list => (list || []).filter(t => pointInPolygon(t.position, points)).length, trees = onSite(siteModel.trees), cleared = onSite(model.trees)-trees;
  const designed = siteModel.buildings.some(b => b.proposed), future = designed ? 'With your design' : 'After clearing';
  const waiting = (load, text) => load.error ? <div className="calculating"><p>Could not load: {load.error}</p><button className="backButton" onClick={load.retry}>Try again</button></div> : <p className="calculating">{text}</p>;
  const dxf = () => { const url = URL.createObjectURL(new Blob([siteDxf(lines, arrows, topo, points)], {type: 'application/dxf'})), a = document.createElement('a'); a.href = url; a.download = 'site2model-site-topography.dxf'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const pageParts = [['view3d', '3D view'], ['bigsection', 'Big sections'], ['plan', 'Site plan'], ['topography', 'Topography'], ['sections', 'Ground sections'], ['watersheds', 'Watersheds'], ['drainage', 'Drainage'], ['routes', 'Walking & cars'], ['sun', 'Sun'], ['wind', 'Wind'], ['storms', 'Storm runoff']];
  return <div className="reportPage studyPage">
    <header className="reportHeader">
      <button className="backButton" onClick={() => backToModel(site)}>← Back to 3D model</button>
      <div><strong>Site analysis</strong><span>{model.location.address} · {acres(area).toFixed(2)} acres · copied from the 3D model {new Date(site.saved).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})}</span></div>
      {lines && arrows && <button className="backButton" onClick={dxf}>Export topography for Rhino (.dxf)</button>}
      <button className="backButton" onClick={() => window.print()}>Print / save PDF</button>
    </header>
    <nav className="reportTabs">{pageParts.map(([k, label]) => <button key={k} onClick={() => { if (k === 'wind') setAsk({mode: 'wind'}); document.getElementById(k === 'wind' ? 'view3d' : k).scrollIntoView({behavior: 'smooth'}); }}>{label}</button>)}</nav>
    <div className="reportBody">
      <section className="statRow">
        <Stat label="Site area" value={`${acres(area).toFixed(2)} acres`} note={`${ft2(area)} ft² · ${ft(metrics.perimeter, 0)} ft perimeter`}/>
        <Stat label="Elevation" value={facts ? `${feet(facts.low.z).toFixed(1)} to ${feet(facts.high.z).toFixed(1)} ft` : '…'} note={facts && `${feet(facts.high.z-facts.low.z).toFixed(1)} ft height difference`}/>
        <Stat label="Average slope" value={facts ? `${(facts.slope*100).toFixed(1)}%` : '…'}/>
        <Stat label="Site runoff" value={`${ft3(now.volume_m3)} ft³`} note={`${chosen ? `${chosen}-year storm, ` : ''}${rainIn(rainDepth)} in of rain`}/>
        <Stat label="Paved and roofed" value={`${Math.round(cover.after.paved_m2/cover.after.area_m2*100)}%`} note={`${trees} trees kept${cleared ? `, ${cleared} cleared` : ''}`}/>
      </section>
      <div className="figureGrid">
        <div id="view3d" className="studyPart"><Figure title="Your site in 3D" caption="Zoom in, look around, and choose what to show on the ground." full>{local ? <SiteView parts={parts} local={local} cuts={cuts} onCut={setCut} wide={wideLoad.data} siteModel={siteModel} points={points} area={area} unknownHeight={site.unknownHeight} routes={routes} lines={lines} arrows={arrows} drainage={drainage} water={water} facts={facts} sun={sun} sunMax={sunMax} sunColor={sunColor} year={site.year} climate={climate} ask={ask} siteId={site.id} savedWind={site.wind}/> : <p className="calculating">Building the 3D site…</p>}</Figure></div>
        <div id="bigsection" className="studyPart"><Figure title="Two big sections through the 3D site" caption="Detailed cuts through the ground, buildings, streets and trees, with what stands behind them. Move and turn sections A and B separately." full>{local ? <BigSections local={local} cuts={cuts} onCut={setCut} heightAt={heightAt} fallback={site.unknownHeight}/> : <p className="calculating">Drawing the sections…</p>}</Figure></div>
        <div id="plan" className="studyPart"><Figure title="Site plan drawing" caption="Your site and its surroundings as a line drawing: buildings, doors, streets, paths, steps, walls, trees and contours." full>{wideLoad.data || wideLoad.error ? <PlanDrawing siteModel={siteModel} details={detailLoad.data || (detailLoad.error ? {status: 'unavailable'} : null)} topo={wideLoad.data} points={points} box={planBox}/> : <p className="calculating">Drawing the plan…</p>}</Figure></div>
        <div id="topography" className="studyPart"><Figure title="Topography and slope" caption="1 ft contours with elevations in feet. Darker ground is steeper." full>{topo ? <SlopeDiagram topo={topo} points={points} siteModel={siteModel} facts={facts} sections={sections}/> : waiting(topoLoad, 'Loading detailed ground elevations…')}</Figure></div>
        <div id="sections" className="studyPart"><Figure title="Ground sections" caption="The ground inside the boundary along the same lines A and B, at true scale." full>{topo ? sections.map(s => <SectionDrawing key={s.name} section={s} topo={topo} points={points} siteModel={siteModel} unknownHeight={site.unknownHeight}/>) : waiting(topoLoad, 'Loading detailed ground elevations…')}</Figure></div>
        <div id="watersheds" className="studyPart"><Figure title={watersheds?.sheds.length > 1 ? `Watershed areas A to ${watersheds.sheds.at(-1).name}` : 'Watershed areas'} caption="The whole study area, sorted by where its water leaves. Rain that falls anywhere in one color flows to the same outlet. A is the largest." full>{watersheds ? <WatershedDiagram study={watersheds} drainage={drainage} official={shedLoad.data.official} year={shedLoad.data.year} siteModel={siteModel} site={points}/> : waiting(shedLoad, 'Tracing watersheds…')}</Figure></div>
        <div id="drainage" className="studyPart"><Figure title="Drainage plan" caption="The direction water runs, and where it enters and leaves the site." full>{lines && arrows && water ? <SiteDiagram points={points} area={area} lines={lines} arrows={arrows} topo={topo} water={water} made={now.volume_m3} drainage={drainage} siteModel={siteModel}/> : waiting(topoLoad.error ? topoLoad : shedLoad, 'Tracing water across the site…')}</Figure></div>
        <div id="routes" className="studyPart"><Figure title="Walking and car routes" caption="How people and cars reach the site." full>{routes.walks.length || routes.cars.length ? <RoutesDiagram routes={routes} siteModel={siteModel} points={points} area={area}/> : <p className="figNote">No streets or paths are mapped here.</p>}</Figure></div>
        <div id="sun" className="studyPart"><Figure title="Sun on the site" caption="Sunlight reaching the ground in one day, shaded by buildings, trees and terrain. All three plans use the same colors." full>
          {sun ? <><div className="sunRow">{sun.map((s, i) => <SunPlan key={i} sun={s} max={sunMax} title={SUN_DATES[i][0]} name={['site-sun-march', 'site-sun-june', 'site-sun-december'][i]} points={points} siteModel={siteModel}/>)}</div><RampLegend ramp={SOLAR_RAMP} max={solarBtu(sunMax, 'day')} unit="Btu/ft² per day"/><p className="figNote">{light.climate && light.sky !== 'clear' ? 'Average weather for each date.' : 'Clear sky, without clouds.'} Some building heights and tree sizes are estimated.</p></> : <p className="calculating">Calculating sun and shade…</p>}</Figure></div>
        <div id="storms" className="studyPart studyPair">
          <Figure title="Runoff in each storm" caption="Rain that runs off the site: as it is today, and with the clearing and design you set in the 3D model.">
            <GroupedBars categories={rows.map(r => r.label)} series={[{name: 'Today', color: '#84b9f3', values: rows.map(r => cubicFeet(r.before.volume_m3))}, {name: future, color: '#1757ac', values: rows.map(r => cubicFeet(r.after.volume_m3))}]} yLabel="ft³" format={compact} valueLabel={v => `${Math.round(v).toLocaleString()} ft³`}/>
            <TableView head={['Storm', 'Rain (in)', 'Today (ft³)', `${future} (ft³)`]} rows={rows.map(r => [r.label, rainIn(r.rain), ft3(r.before.volume_m3), ft3(r.after.volume_m3)])}/>
          </Figure>
          <Figure title="Ground cover" caption="Paved and roofed ground sheds almost all rain."><CoverBars rows={[{label: 'Today', cover: cover.before}, {label: future, cover: cover.after}]}/></Figure>
        </div>
      </div>
      <p className="methodFoot">Concept design only, not a land survey or a drainage design. Runoff volumes: USDA Curve Number method (TR-55). Streets, paths and building outlines: © OpenStreetMap contributors. Storm drains and curbs are not included.</p>
    </div>
  </div>;
}
