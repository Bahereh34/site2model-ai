// Full-page analysis report: storm runoff, sun & shade and site summary, with charts.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { runoff } from './runoff.js';
import { RoutesDiagram, SiteDiagram, WatershedDiagram } from './diagrams.jsx';
import { acres, cubicFeet, feet, ft, ft2, ft3, inches, miles, rainIn, rainMm, solarBtu } from './units.js';
import { solarMap, solarPosition, sunTimes } from './solar.js';

const C = {blue:'#257de0', orange:'#f47230', aqua:'#00b894', blueLight:'#84b9f3', blueDark:'#1757ac', grid:'#e3eaec', axis:'#c9d4d7', text:'#14282e', muted:'#60757a'};
export const SOLAR_RAMP=['#fff4d9','#fde3a7','#f9c06f','#f39a42','#e0702a','#b84a1a','#7a2a0c'];
const fmt = (v, d=0) => Number(v).toLocaleString(undefined, {maximumFractionDigits:d, minimumFractionDigits:d});
// Short axis numbers: 1500000 -> 1.5M.
const compact = v => Number(v).toLocaleString(undefined, {notation:'compact', maximumFractionDigits:1});
const clock = h => `${String(Math.floor(h)).padStart(2,'0')}:${String(Math.round(h%1*60)%60).padStart(2,'0')}`;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// ---------- chart building blocks (SVG) ----------
function useTip() {
  const [tip, setTip] = useState(null);
  const box = useRef();
  const show = (e, text) => { const r = box.current.getBoundingClientRect(); setTip({x:e.clientX-r.left, y:e.clientY-r.top, text}); };
  const el = tip && <div className="chartTip" style={{left:tip.x, top:tip.y}}>{tip.text}</div>;
  return {box, show, hide:()=>setTip(null), el};
}

function niceMax(v) { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 3 ? 3 : n <= 4 ? 4 : n <= 5 ? 5 : n <= 6 ? 6 : n <= 8 ? 8 : 10) * p; }
// Round gridline values: 4 to 6 equal steps that land on whole, readable numbers.
function tickValues(max) {
  const p = 10 ** Math.floor(Math.log10(max));
  for (const count of [5, 4, 6, 3]) { const step = max / count, m = step / (10 ** Math.floor(Math.log10(step))); if ([1, 1.5, 2, 2.5, 3, 5].some(c => Math.abs(m - c) < 1e-9)) return Array.from({length:count+1}, (_, i) => i*step); }
  return [0, max/2, max].filter(v => v >= 0 && p);
}
const W = 560, PAD = {l:58, r:16, t:26, b:38};

function YAxis({ max, h, format, label }) {
  const ticks = tickValues(max);
  return <g>
    {ticks.map((v,i) => { const y = PAD.t + (1 - v/max) * (h - PAD.t - PAD.b); return <g key={i}><line x1={PAD.l} x2={W-PAD.r} y1={y} y2={y} stroke={i ? C.grid : C.axis}/><text x={PAD.l-8} y={y+4} textAnchor="end" className="tick">{format(v)}</text></g>; })}
    {label && <text x={PAD.l-8} y={10} textAnchor="end" className="axisLabel">{label}</text>}
  </g>;
}

// Rounded top, square base: a bar anchored to the baseline.
function barPath(x, y, w, h, r=4) { r = Math.min(r, w/2, h); return `M${x},${y+h}V${y+r}Q${x},${y} ${x+r},${y}H${x+w-r}Q${x+w},${y} ${x+w},${y+r}V${y+h}Z`; }

function BarChart({ data, color=C.blue, emphasis=C.blueDark, format=v=>fmt(v), yLabel, height=240, valueLabel=v=>fmt(v), tipText }) {
  const t = useTip(), max = niceMax(Math.max(...data.map(d=>d.value), 0)), ih = height - PAD.t - PAD.b, step = (W - PAD.l - PAD.r) / data.length, bw = Math.min(46, step*.62);
  return <div className="chart" ref={t.box}><svg viewBox={`0 0 ${W} ${height}`} role="img">
    <YAxis max={max} h={height} format={format} label={yLabel}/>
    {data.map((d,i) => { const h = d.value/max*ih, x = PAD.l + i*step + (step-bw)/2, y = PAD.t + ih - h;
      return <g key={d.label} onMouseMove={e=>t.show(e, tipText ? tipText(d) : `${d.label}: ${valueLabel(d.value)}`)} onMouseLeave={t.hide}>
        <rect x={PAD.l + i*step} y={PAD.t} width={step} height={ih} fill="transparent"/>
        {h > 0 && <path d={barPath(x, y, bw, h)} fill={d.emphasis ? emphasis : color}/>}
        {d.emphasis && <text x={x+bw/2} y={y-6} textAnchor="middle" className="valueLabel">{valueLabel(d.value)}</text>}
        <text x={x+bw/2} y={height-PAD.b+16} textAnchor="middle" className={d.emphasis ? 'tick strong' : 'tick'}>{d.label}</text>
      </g>; })}
  </svg>{t.el}</div>;
}

export function GroupedBars({ categories, series, format=v=>fmt(v), yLabel, height=250, valueLabel=v=>fmt(v) }) {
  const t = useTip(), max = niceMax(Math.max(...series.flatMap(s=>s.values), 0)), ih = height - PAD.t - PAD.b, step = (W - PAD.l - PAD.r) / categories.length;
  const bw = Math.min(24, (step*.7 - 2*(series.length-1)) / series.length);
  return <div className="chart" ref={t.box}>
    <Legend items={series.map(s=>[s.name, s.color])}/>
    <svg viewBox={`0 0 ${W} ${height}`} role="img">
      <YAxis max={max} h={height} format={format} label={yLabel}/>
      {categories.map((c,i) => { const group = series.length*bw + 2*(series.length-1), x0 = PAD.l + i*step + (step-group)/2;
        return <g key={c} onMouseMove={e=>t.show(e, `${c}: ${series.map(s=>`${s.name} ${valueLabel(s.values[i])}`).join(' · ')}`)} onMouseLeave={t.hide}>
          <rect x={PAD.l + i*step} y={PAD.t} width={step} height={ih} fill="transparent"/>
          {series.map((s,k) => { const h = s.values[i]/max*ih; return h > 0 && <path key={s.name} d={barPath(x0 + k*(bw+2), PAD.t+ih-h, bw, h)} fill={s.color}/>; })}
          <text x={x0+group/2} y={height-PAD.b+16} textAnchor="middle" className="tick">{c}</text>
        </g>; })}
    </svg>{t.el}</div>;
}

function LineChart({ series, xMin, xMax, xTicks, xFormat=v=>v, yMax, yFormat=v=>fmt(v), yLabel, height=260, marker, tipFormat }) {
  const t = useTip(), max = yMax ?? niceMax(Math.max(...series.flatMap(s=>s.points.map(p=>p[1])), 0)), ih = height - PAD.t - PAD.b, iw = W - PAD.l - PAD.r;
  const X = x => PAD.l + (x-xMin)/(xMax-xMin)*iw, Y = y => PAD.t + (1 - Math.max(0,y)/max)*ih;
  const [hx, setHx] = useState(null);
  const move = e => { const svg = e.currentTarget, r = svg.getBoundingClientRect(), x = xMin + ((e.clientX-r.left)/r.width*W - PAD.l)/iw*(xMax-xMin);
    if (x < xMin || x > xMax) { setHx(null); t.hide(); return; }
    const near = series.map(s => s.points.reduce((a,p)=>Math.abs(p[0]-x)<Math.abs(a[0]-x)?p:a, s.points[0]));
    setHx(near[0][0]); t.show(e, tipFormat ? tipFormat(near[0][0], series.map((s,i)=>[s.name, near[i][1]])) : `${xFormat(near[0][0])}: ${series.map((s,i)=>`${s.name} ${yFormat(near[i][1])}`).join(' · ')}`); };
  return <div className="chart" ref={t.box}>
    {series.length > 1 && <Legend items={series.map(s=>[s.name, s.color])}/>}
    <svg viewBox={`0 0 ${W} ${height}`} role="img" onMouseMove={move} onMouseLeave={()=>{setHx(null);t.hide();}}>
      <YAxis max={max} h={height} format={yFormat} label={yLabel}/>
      {xTicks.map(x => <text key={x} x={X(x)} y={height-PAD.b+16} textAnchor="middle" className="tick">{xFormat(x)}</text>)}
      {marker != null && <g><line x1={X(marker.x)} x2={X(marker.x)} y1={PAD.t} y2={PAD.t+ih} stroke={C.orange} strokeDasharray="4 3"/><text x={X(marker.x)+5} y={PAD.t+11} className="tick strong">{marker.label}</text></g>}
      {series.map(s => <polyline key={s.name} points={s.points.map(p=>`${X(p[0])},${Y(p[1])}`).join(' ')} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"/>)}
      {hx != null && <g><line x1={X(hx)} x2={X(hx)} y1={PAD.t} y2={PAD.t+ih} stroke={C.axis}/>{series.map(s => { const p = s.points.find(q=>q[0]===hx); return p && <circle key={s.name} cx={X(p[0])} cy={Y(p[1])} r="4.5" fill={s.color} stroke="#fff" strokeWidth="2"/>; })}</g>}
    </svg>{t.el}</div>;
}

function Legend({ items }) {
  return <div className="chartLegend">{items.map(([name,color]) => <span key={name}><i style={{background:color}}/>{name}</span>)}</div>;
}

export function CoverBars({ rows }) {
  const t = useTip();
  const parts = [['Paved and roofed','#5c6b70'],['Ground under trees','#008a17'],['Open ground','#f2a600']];
  return <div className="chart coverBars" ref={t.box}>
    <Legend items={parts}/>
    {rows.map(r => { const vals = [r.cover.paved_m2, r.cover.tree_ground_m2, r.cover.open_ground_m2], total = vals.reduce((a,b)=>a+b,0) || 1;
      return <div className="coverRow" key={r.label}><span>{r.label}</span><div className="coverStack">{vals.map((v,i) => v > 0 && <em key={i} style={{flexGrow:v, background:parts[i][1]}} onMouseMove={e=>t.show(e, `${r.label} · ${parts[i][0]}: ${fmt(v/total*100)}% (${ft2(v)} ft²)`)} onMouseLeave={t.hide}/>)}</div><b>{fmt(vals[0]/total*100)}% paved</b></div>; })}
    {t.el}</div>;
}

export function Stat({ label, value, note }) { return <div className="statTile"><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>; }

export function Figure({ title, caption, children, wide, full }) {
  return <figure className={`figure${wide ? ' wide' : ''}${full ? ' full' : ''}`}><figcaption><h3>{title}</h3>{caption && <p>{caption}</p>}</figcaption>{children}</figure>;
}

export function TableView({ head, rows }) {
  return <details className="tableView"><summary>Show data table</summary><table><thead><tr>{head.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((c,j)=><td key={j}>{c}</td>)}</tr>)}</tbody></table></details>;
}

// ---------- plan maps (canvas) ----------
export function rampColor(ramp, t) {
  const x = Math.max(0, Math.min(1, t)) * (ramp.length-1), i = Math.min(ramp.length-2, Math.floor(x)), f = x - i;
  const a = ramp[i].match(/\w\w/g).map(h=>parseInt(h,16)), b = ramp[i+1].match(/\w\w/g).map(h=>parseInt(h,16));
  return a.map((v,k)=>Math.round(v + (b[k]-v)*f));
}

function PlanMap({ grid, ramp, max, buildings, site, siteColor = '#ef8e3d', legend }) {
  const canvas = useRef();
  useEffect(() => {
    const cv = canvas.current; if (!cv || !grid) return;
    const S = 520, g = cv.getContext('2d'), {n, radius} = grid, cell = S/n;
    cv.width = cv.height = S; g.clearRect(0,0,S,S);
    const px = (e, nn) => [(e + radius) / (2*radius) * S, (radius - nn) / (2*radius) * S];
    for (let i=0;i<n*n;i++) { const v = grid.values[i]; if (Number.isNaN(v)) continue; const [r,gg,b] = rampColor(ramp, v/max); g.fillStyle = `rgb(${r},${gg},${b})`; g.fillRect((i%n)*cell, (n-1-Math.floor(i/n))*cell, cell+.6, cell+.6); }
    g.lineWidth = .8; g.strokeStyle = 'rgba(20,40,46,.75)'; g.fillStyle = 'rgba(245,244,238,.85)';
    for (const b of buildings) { if (!b.outline || b.outline.length < 3) continue; g.beginPath(); b.outline.forEach((p,k)=>{const [x,y]=px(...p); k?g.lineTo(x,y):g.moveTo(x,y);}); g.closePath(); g.fill(); g.stroke(); }
    if (site?.length > 2) {
      // A white band under the dashes keeps the boundary visible on any map color.
      g.beginPath(); site.forEach((p,k)=>{const [x,y]=px(...p); k?g.lineTo(x,y):g.moveTo(x,y);}); g.closePath(); g.lineJoin = 'round';
      g.lineWidth = 5.5; g.strokeStyle = '#fff'; g.stroke(); g.setLineDash([7,4]); g.lineWidth = 2.8; g.strokeStyle = siteColor; g.stroke(); g.setLineDash([]);
      const spots = site.map(p=>px(...p)), x = Math.max(45, Math.min(S-45, (Math.min(...spots.map(q=>q[0]))+Math.max(...spots.map(q=>q[0])))/2)), top = Math.min(...spots.map(q=>q[1])), y = top > 24 ? top-9 : Math.max(...spots.map(q=>q[1]))+20;
      g.font = '700 13px system-ui'; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = '#fff'; g.strokeText('Project site', x, y); g.fillStyle = C.text; g.fillText('Project site', x, y);
    }
    g.fillStyle = C.text; g.font = '700 14px system-ui'; g.textAlign = 'center'; g.fillText('N', S-24, 26); g.beginPath(); g.moveTo(S-24, 32); g.lineTo(S-30, 46); g.lineTo(S-18, 46); g.closePath(); g.fill();
    const limit = feet(radius)/2, p = 10 ** Math.floor(Math.log10(limit)), bar = p * (limit >= 5*p ? 5 : limit >= 2*p ? 2 : 1), w = bar / feet(2*radius) * S; g.fillRect(16, S-22, w, 4); g.textAlign = 'left'; g.font = '11px system-ui'; g.fillText(`${fmt(bar)} ft`, 16, S-28);
  }, [grid, ramp, max, buildings, site, siteColor]);
  return <div className="planMap"><canvas ref={canvas}/>{legend}</div>;
}

export function RampLegend({ ramp, max, unit, digits=0 }) {
  return <div className="rampLegend"><div style={{background:`linear-gradient(90deg,${ramp.join(',')})`}}/><p><span>0</span><span>{fmt(max/2,digits)}</span><span>{fmt(max,digits)} {unit}</span></p></div>;
}

// ---------- the page ----------
export function ReportPage({ onClose, initialTab='runoff', ...p }) {
  const [tab, setTab] = useState(initialTab);
  useEffect(() => { const k = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="reportPage" role="dialog" aria-label="Analysis report">
    <header className="reportHeader">
      <button className="backButton" onClick={onClose}>← Back to 3D model</button>
      <div><strong>Site analysis report</strong><span>{p.model.location.address}</span></div>
      <button className="backButton" onClick={()=>window.print()}>Print / save PDF</button>
    </header>
    <nav className="reportTabs">{[['runoff','Storm runoff'],['routes','Walking & car routes'],['sun','Sun & shade'],['summary','Site summary']].map(([k,label]) => <button key={k} className={tab===k?'on':''} onClick={()=>setTab(k)}>{label}</button>)}</nav>
    <div className="reportBody">
      {tab === 'runoff' && <RunoffReport {...p}/>}
      {tab === 'routes' && <RoutesReport {...p}/>}
      {tab === 'sun' && <SunReport {...p}/>}
      {tab === 'summary' && <SummaryReport {...p}/>}
    </div>
  </div>;
}

function RunoffReport({ model, siteModel, groundCover, soilShares, mappedSoil, storms, stormKey, rainDepth, sitePoints, siteClosed, siteMetrics, watershed, watersheds, siteWater, drainage, siteTopo, siteLines, siteRunoff, onDrawSite }) {
  const study = runoff(groundCover.study, soilShares, rainDepth);
  const before = groundCover.siteBefore && runoff(groundCover.siteBefore, soilShares, rainDepth), after = groundCover.siteAfter && runoff(groundCover.siteAfter, soilShares, rainDepth);
  const stormList = storms ? Object.entries(storms).filter(([y])=>Number(y)<=100).map(([y,mm])=>({label:`${y}-yr`, rain:mm, key:y})) : [1,2,3,4,6,8].map(d=>({label:`${d} in`, rain:rainMm(d), key:String(d)}));
  const selectedKey = storms && storms[stormKey] ? stormKey : null;
  const byStorm = stormList.map(s => ({...s, study:runoff(groundCover.study, soilShares, s.rain), before:groundCover.siteBefore && runoff(groundCover.siteBefore, soilShares, s.rain), after:groundCover.siteAfter && runoff(groundCover.siteAfter, soilShares, s.rain)}));
  const soils = ['A','B','C','D'].map(g => ({label:`Soil ${g}`, value:inches(runoff(groundCover.study, {[g]:1}, rainDepth).depth_mm), emphasis:mappedSoil ? (mappedSoil[g]||0) >= .5 : g === 'C'}));
  const paved = groundCover.study.paved_m2 / groundCover.study.area_m2;
  return <>
    <section className="statRow">
      <Stat label="Design storm (24 h)" value={`${rainIn(rainDepth)} in`} note={selectedKey ? `${selectedKey}-year return period` : 'custom rainfall'}/>
      <Stat label="Study area runoff" value={`${ft3(study.volume_m3)} ft³`} note={`≈ ${fmt(study.volume_m3/2500,1)} Olympic pools`}/>
      <Stat label="Runoff depth" value={`${rainIn(study.depth_mm)} in`} note={`${fmt(study.share_of_rain*100)}% of the rain runs off`}/>
      <Stat label="Paved and roofed" value={`${fmt(paved*100)}%`} note="of the study area"/>
      {after && <Stat label="Project site change" value={`${after.volume_m3-before.volume_m3>0?'+':''}${ft3(after.volume_m3-before.volume_m3)} ft³`} note={`${ft3(before.volume_m3)} → ${ft3(after.volume_m3)} ft³`}/>}
    </section>
    <div className="figureGrid">
      <Figure title="Watershed diagram" caption="Rain that falls anywhere in one color flows to the same outlet. Blue lines show where water gathers; thicker means more land uphill." full>
        {watersheds ? <WatershedDiagram study={watersheds} drainage={drainage} official={watershed.data.official} year={watershed.data.year} siteModel={siteModel} site={siteClosed ? sitePoints : null}/>
          : watershed.error ? <><p className="figNote">{watershed.error}</p><button className="backButton" onClick={watershed.onRetry}>Try again</button></> : <p className="calculating">Tracing watersheds…</p>}
      </Figure>
      <Figure title="Selected area" caption="Detailed drainage plan of your project site: 1 ft contours, the direction water runs, and where it enters and leaves." full>
        {!siteClosed ? <div className="calculating"><p>Select an area to see its detailed drainage plan.</p><button className="backButton" onClick={onDrawSite}>Draw site boundary in 3D</button></div>
          : siteLines && siteRunoff && siteWater ? <SiteDiagram points={sitePoints} area={siteMetrics.area} lines={siteLines} arrows={siteRunoff} topo={siteTopo.data} water={siteWater} made={after.volume_m3} drainage={drainage} siteModel={siteModel}/>
          : siteTopo.error || watershed.error ? <p className="figNote">{siteTopo.error || watershed.error}</p> : <p className="calculating">Drawing the site…</p>}
      </Figure>
    </div>
    <details className="moreCharts"><summary>More runoff charts: storms, ground cover, before and after, soil</summary><div className="figureGrid">
      <Figure title="Runoff for each design storm" caption={`Study area runoff volume. ${selectedKey ? 'The selected storm is highlighted.' : ''}`}>
        <BarChart data={byStorm.map(s=>({label:s.label, value:cubicFeet(s.study.volume_m3), emphasis:s.key===selectedKey}))} yLabel="ft³" format={compact} valueLabel={v=>`${fmt(v)} ft³`}
          tipText={d=>{const s=byStorm.find(b=>b.label===d.label);return `${d.label} storm, ${rainIn(s.rain)} in rain → ${ft3(s.study.volume_m3)} ft³ (${fmt(s.study.share_of_rain*100)}%)`;}}/>
        <TableView head={['Storm','Rain (in)','Runoff (ft³)','Runoff (in)','% of rain']} rows={byStorm.map(s=>[s.label, rainIn(s.rain), ft3(s.study.volume_m3), rainIn(s.study.depth_mm), `${fmt(s.study.share_of_rain*100)}%`])}/>
      </Figure>
      <Figure title="Rain vs runoff" caption="How much of each storm's rain becomes runoff (depth over the study area).">
        <GroupedBars categories={byStorm.map(s=>s.label)} series={[{name:'Rain', color:C.blueLight, values:byStorm.map(s=>inches(s.rain))},{name:'Runoff', color:C.blueDark, values:byStorm.map(s=>inches(s.study.depth_mm))}]} yLabel="in" format={v=>fmt(v,1)} valueLabel={v=>`${fmt(v,2)} in`}/>
      </Figure>
      <Figure title="Ground cover" caption="Paved and roofed ground sheds almost all rain; trees and open ground soak much of it up.">
        <CoverBars rows={[{label:'Study area', cover:groundCover.study}, ...(groundCover.siteBefore ? [{label:'Site before', cover:groundCover.siteBefore},{label:'Site after', cover:groundCover.siteAfter}] : [])]}/>
      </Figure>
      {groundCover.siteBefore ? <Figure title="Project site: before vs after" caption="Runoff from the project site for each storm, existing conditions vs your design.">
        <GroupedBars categories={byStorm.map(s=>s.label)} series={[{name:'Before', color:C.blueLight, values:byStorm.map(s=>cubicFeet(s.before.volume_m3))},{name:'After', color:C.blueDark, values:byStorm.map(s=>cubicFeet(s.after.volume_m3))}]} yLabel="ft³" format={compact} valueLabel={v=>`${fmt(v)} ft³`}/>
        <TableView head={['Storm','Before (ft³)','After (ft³)','Change (ft³)']} rows={byStorm.map(s=>[s.label, ft3(s.before.volume_m3), ft3(s.after.volume_m3), ft3(s.after.volume_m3-s.before.volume_m3)])}/>
      </Figure> : <Figure title="Project site: before vs after"><p className="figNote">Draw a project site boundary (Site tab) to compare runoff before and after your design.</p></Figure>}
      <Figure title="Effect of soil type" caption={`Runoff depth for the selected storm on each soil drainage group. ${mappedSoil ? 'Highlighted: the dominant mapped soil.' : 'Highlighted: the assumed soil (C).'}`}>
        <BarChart data={soils} yLabel="in" format={v=>fmt(v,1)} valueLabel={v=>`${fmt(v,2)} in`} tipText={d=>`${d.label}: ${fmt(d.value,2)} in runoff`}/>
      </Figure>
    </div></details>
    <p className="methodFoot">USDA NRCS Curve Number method (TR-55), area-weighted. Event runoff volume only; not peak flow or a drainage design. Rainfall: NOAA Atlas 14. Soils: USDA SSURGO. Paving: NLCD + OpenStreetMap.</p>
  </>;
}

function SunReport({ model, siteModel, solarInput, solarDate, solarHour, sitePoints, siteClosed }) {
  const [data, setData] = useState(null);
  const {lat, lon} = model.location, {sky, climate} = solarInput, weather = sky === 'epw' ? `EPW weather file, ${climate.epw.station}` : sky === 'typical' ? 'typical weather' : 'clear sky';
  useEffect(() => {
    setData(null);
    const id = setTimeout(() => {
      const day = solarMap({...solarInput, date:solarDate, mode:'day', n:200});
      const hours = [];
      for (let h=4; h<=20; h+=.5) { const alt = solarPosition(lat, h, solarDate, lon).altitude; hours.push([h, alt > 0 ? solarMap({...solarInput, date:solarDate, hour:h, mode:'hour', n:100}).sunlitShare*100 : 0]); }
      const year = solarDate.getFullYear();
      const monthly = MONTHS.map((m,i) => { const d = new Date(year, i, 21, 12); return {label:m, value:solarBtu(solarMap({...solarInput, date:d, mode:'day', n:100}).mean,'day'), emphasis:i===solarDate.getMonth()}; });
      setData({day, hours, monthly});
    }, 30);
    return () => clearTimeout(id);
  }, [solarInput, solarDate, lat, lon]);
  const year = solarDate.getFullYear(), times = sunTimes(lat, solarDate, lon);
  const altitude = d => { const pts = []; for (let h=4; h<=20; h+=.25) pts.push([h, Math.max(0, solarPosition(lat, h, d, lon).altitude*180/Math.PI)]); return pts; };
  const dateLabel = solarDate.toLocaleDateString(undefined, {month:'short', day:'numeric'});
  const solstice = (solarDate.getMonth() === 5 || solarDate.getMonth() === 11) && solarDate.getDate() === 21;
  const altitudeSeries = [...(solstice ? [] : [{name:`Selected (${dateLabel})`, color:C.blue, points:altitude(solarDate)}]), {name:'Jun 21 (longest day)', color:C.orange, points:altitude(new Date(year,5,21,12))}, {name:'Dec 21 (shortest day)', color:C.aqua, points:altitude(new Date(year,11,21,12))}];
  const dayLength = m => { const t = sunTimes(lat, new Date(year, m, 21, 12), lon); return t ? t.sunset - t.sunrise : (Math.abs(lat) > 66 && ((lat > 0) === (m > 2 && m < 9)) ? 24 : 0); };
  return <>
    <section className="statRow">
      <Stat label="Date" value={solarDate.toLocaleDateString(undefined, {year:'numeric', month:'long', day:'numeric'})}/>
      <Stat label="Sunrise / sunset" value={times ? `${clock(times.sunrise)} / ${clock(times.sunset)}` : '—'} note="solar time"/>
      <Stat label="Day length" value={times ? `${fmt(times.sunset-times.sunrise,1)} h` : '—'}/>
      <Stat label="Average daily sun on the ground" value={data ? `${fmt(solarBtu(data.day.mean,'day'))} Btu/ft²` : '…'} note={`${weather}, with shading`}/>
      <Stat label="Noon sun height" value={`${fmt(solarPosition(lat, 12, solarDate, lon).altitude*180/Math.PI)}°`}/>
    </section>
    {!data ? <p className="calculating">Calculating sun and shade for the whole site…</p> : <div className="figureGrid">
      <Figure title="Daily solar radiation" caption={`Sunlight reaching the ground over ${dateLabel} (${weather}), shaded by terrain, buildings and trees. Buildings shown in white${siteClosed ? ', project site dashed in blue' : ''}.`} wide>
        <PlanMap grid={data.day} ramp={SOLAR_RAMP} max={data.day.scale} buildings={siteModel.buildings} site={siteClosed ? sitePoints : null} siteColor="#0b57d0"
          legend={<RampLegend ramp={SOLAR_RAMP} max={solarBtu(data.day.scale,'day')} unit="Btu/ft² per day"/>}/>
      </Figure>
      <Figure title="Ground in direct sun through the day" caption={`Share of the study area's open ground that is in direct sun, ${dateLabel}.`}>
        <LineChart series={[{name:'In sun', color:C.orange, points:data.hours}]} xMin={4} xMax={20} xTicks={[4,6,8,10,12,14,16,18,20]} xFormat={h=>`${h}:00`} yMax={100} yFormat={v=>`${fmt(v)}%`} yLabel="% in sun"
          marker={{x:Math.min(20,Math.max(4,solarHour)), label:'now'}} tipFormat={(x,v)=>`${clock(x)}: ${fmt(v[0][1])}% of the ground in direct sun`}/>
      </Figure>
      <Figure title="Sun height through the day" caption="Sun altitude above the horizon on the selected date and at the solstices.">
        <LineChart series={altitudeSeries}
          xMin={4} xMax={20} xTicks={[4,6,8,10,12,14,16,18,20]} xFormat={h=>`${h}:00`} yMax={90} yFormat={v=>`${fmt(v)}°`} yLabel="altitude" tipFormat={(x,v)=>`${clock(x)} · ${v.map(([n,y])=>`${n}: ${fmt(y)}°`).join(' · ')}`}/>
      </Figure>
      <Figure title="Sun through the year" caption={`Average daily radiation on the study area's ground (${weather}), 21st of each month. Selected month highlighted.`}>
        <BarChart data={data.monthly} color="#f9c06f" emphasis="#e0702a" yLabel="Btu/ft²" format={v=>fmt(v)} valueLabel={v=>`${fmt(v)} Btu/ft²`}/>
        <TableView head={['Month','Btu/ft² per day','Day length (h)']} rows={data.monthly.map((m,i)=>[m.label, fmt(m.value), fmt(dayLength(i),1)])}/>
      </Figure>
      <Figure title="Day length through the year" caption="Hours between sunrise and sunset, 21st of each month.">
        <BarChart data={MONTHS.map((m,i)=>({label:m, value:dayLength(i), emphasis:i===solarDate.getMonth()}))} color={C.blueLight} emphasis={C.blue} yLabel="hours" format={v=>fmt(v)} valueLabel={v=>`${fmt(v,1)} h`}/>
      </Figure>
    </div>}
    <p className="methodFoot">{sky === 'epw' ? `Sunlight: ${climate.epw.station} weather file (${climate.epw.data}), ${fmt(miles(climate.epw.distance_km*1000),1)} miles from the site, averaged by hour for each month. ` : climate?.years ? `Sunlight: NASA POWER hourly satellite data, ${climate.years.join('–')} averages (${weather}), for an area of about 60 miles. ` : 'Sunlight: clear-sky formula without weather data. '}Shaded by terrain, buildings and tree crowns; deciduous and unidentified trees are bare from November to mid-April. Building heights and tree sizes are partly estimated. Ground only; roofs and façades are not included.</p>
  </>;
}

function RoutesReport({ routes, siteModel, sitePoints, siteClosed, siteMetrics, onDrawSite }) {
  if (!routes?.walks.length && !routes?.cars.length) return <p className="calculating">No streets or paths are mapped here. Keep Roads checked and generate the site again.</p>;
  return <div className="figureGrid">
    <Figure title="Walking and car routes" caption="Orange is for people walking, blue is for cars. The thicker the line, the more important the route." full>
      <RoutesDiagram routes={routes} siteModel={siteModel} site={siteClosed ? sitePoints : null}/>
    </Figure>
    <Figure title="Routes at the selected area" caption="How people and cars reach your site. Markers show where each route crosses the site boundary." full>
      {siteClosed ? <RoutesDiagram routes={routes} siteModel={siteModel} points={sitePoints} area={siteMetrics.area}/> : <div><p>Select an area to see its ways in, on foot and by car.</p><button className="backButton" onClick={onDrawSite}>Draw site boundary in 3D</button></div>}
    </Figure>
  </div>;
}

function SummaryReport({ model, siteModel, unknownHeight, siteClosed, siteMetrics, design, elevation }) {
  const heights = siteModel.buildings.map(b=>b.height_m).filter(h=>h!=null).map(feet);
  const bins = [[0,20],[20,40],[40,65],[65,115],[115,200],[200,Infinity]], labels = ['<20 ft','20–40','40–65','65–115','115–200','200+ ft'];
  const unknown = siteModel.buildings.length - heights.length;
  const trees = siteModel.trees || [];
  const treeBins = [[0,15],[15,30],[30,50],[50,65],[65,100],[100,Infinity]], treeLabels = ['<15 ft','15–30','30–50','50–65','65–100','100+ ft'];
  const roads = {};
  for (const r of model.roads) { const k = ['footway','path','pedestrian','steps','cycleway','bridleway'].includes(r.type) ? 'Paths & cycleways' : ['motorway','trunk','primary','secondary'].includes(r.type) ? 'Major roads' : 'Local & service roads'; roads[k] = (roads[k]||0) + r.path.reduce((s,p,i)=>i?s+Math.hypot(p[0]-r.path[i-1][0],p[1]-r.path[i-1][1]):0,0); }
  return <>
    <section className="statRow">
      <Stat label="Buildings" value={fmt(siteModel.buildings.length)} note={`${fmt(unknown)} with unknown height (shown at ${ft(unknownHeight,0)} ft)`}/>
      <Stat label="Trees" value={fmt(trees.length)}/>
      <Stat label="Roads and paths" value={`${fmt(miles(Object.values(roads).reduce((a,b)=>a+b,0)),1)} mi`}/>
      {elevation && <Stat label="Elevation" value={`${ft(elevation.low)}–${ft(elevation.high)} ft`} note={`${ft(elevation.relief)} ft height difference`}/>}
      {siteClosed && <Stat label="Project site" value={`${ft2(siteMetrics.area)} ft²`} note={`${fmt(acres(siteMetrics.area),2)} acres · ${ft(siteMetrics.perimeter,0)} ft perimeter`}/>}
      {design && <Stat label="Proposed design" value={design.value} note={design.note}/>}
    </section>
    <div className="figureGrid">
      <Figure title="Building heights" caption={`Buildings with a known height (${fmt(heights.length)} of ${fmt(siteModel.buildings.length)}).`}>
        <BarChart data={bins.map(([a,b],i)=>({label:labels[i], value:heights.filter(h=>h>=a&&h<b).length}))} color={C.blue} yLabel="buildings" valueLabel={v=>`${fmt(v)} buildings`}/>
      </Figure>
      <Figure title="Tree heights" caption={trees.length ? `${fmt(trees.length)} trees from the canopy height map and OpenStreetMap.` : 'No trees in this model.'}>
        {trees.length > 0 && <BarChart data={treeBins.map(([a,b],i)=>({label:treeLabels[i], value:trees.filter(t=>feet(t.height_m)>=a&&feet(t.height_m)<b).length}))} color="#008a17" yLabel="trees" valueLabel={v=>`${fmt(v)} trees`}/>}
      </Figure>
      <Figure title="Street network" caption="Length of mapped roads and paths in the study area.">
        <BarChart data={Object.entries(roads).map(([k,v])=>({label:k, value:miles(v)}))} color={C.aqua} yLabel="miles" format={v=>fmt(v,1)} valueLabel={v=>`${fmt(v,2)} mi`}/>
      </Figure>
    </div>
    <p className="methodFoot">© OpenStreetMap contributors (ODbL). Terrain: AWS Terrain Tiles (USGS 3DEP, SRTM and others). Trees: Meta / WRI Canopy Height Map and OSM.</p>
  </>;
}
