// Full-page analysis report: storm runoff, sun & shade and site summary, with charts.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flowAccumulation, runoff, runoffMap } from './runoff.js';
import { solarMap, solarPosition, sunTimes } from './solar.js';

const C = {blue:'#257de0', orange:'#f47230', aqua:'#00b894', blueLight:'#84b9f3', blueDark:'#1757ac', grid:'#e3eaec', axis:'#c9d4d7', text:'#14282e', muted:'#60757a'};
const RUNOFF_RAMP=['#cce3fd','#9dc8f7','#6aabf1','#338ced','#2370cd','#1757ac','#0e3d7e'];
const SOLAR_RAMP=['#fff4d9','#fde3a7','#f9c06f','#f39a42','#e0702a','#b84a1a','#7a2a0c'];
const fmt = (v, d=0) => Number(v).toLocaleString(undefined, {maximumFractionDigits:d, minimumFractionDigits:d});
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

function GroupedBars({ categories, series, format=v=>fmt(v), yLabel, height=250, valueLabel=v=>fmt(v) }) {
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

function CoverBars({ rows }) {
  const t = useTip();
  const parts = [['Paved and roofed','#5c6b70'],['Ground under trees','#008a17'],['Open ground','#f2a600']];
  return <div className="chart coverBars" ref={t.box}>
    <Legend items={parts}/>
    {rows.map(r => { const vals = [r.cover.paved_m2, r.cover.tree_ground_m2, r.cover.open_ground_m2], total = vals.reduce((a,b)=>a+b,0) || 1;
      return <div className="coverRow" key={r.label}><span>{r.label}</span><div className="coverStack">{vals.map((v,i) => v > 0 && <em key={i} style={{flexGrow:v, background:parts[i][1]}} onMouseMove={e=>t.show(e, `${r.label} · ${parts[i][0]}: ${fmt(v/total*100)}% (${fmt(v)} m²)`)} onMouseLeave={t.hide}/>)}</div><b>{fmt(vals[0]/total*100)}% paved</b></div>; })}
    {t.el}</div>;
}

function Stat({ label, value, note }) { return <div className="statTile"><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>; }

function Figure({ title, caption, children, wide }) {
  return <figure className={wide ? 'figure wide' : 'figure'}><figcaption><h3>{title}</h3>{caption && <p>{caption}</p>}</figcaption>{children}</figure>;
}

function TableView({ head, rows }) {
  return <details className="tableView"><summary>Show data table</summary><table><thead><tr>{head.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((c,j)=><td key={j}>{c}</td>)}</tr>)}</tbody></table></details>;
}

// ---------- plan maps (canvas) ----------
function rampColor(ramp, t) {
  const x = Math.max(0, Math.min(1, t)) * (ramp.length-1), i = Math.min(ramp.length-2, Math.floor(x)), f = x - i;
  const a = ramp[i].match(/\w\w/g).map(h=>parseInt(h,16)), b = ramp[i+1].match(/\w\w/g).map(h=>parseInt(h,16));
  return a.map((v,k)=>Math.round(v + (b[k]-v)*f));
}

function PlanMap({ grid, ramp, max, buildings, site, flow, legend }) {
  const canvas = useRef();
  useEffect(() => {
    const cv = canvas.current; if (!cv || !grid) return;
    const S = 520, g = cv.getContext('2d'), {n, radius} = grid, cell = S/n;
    cv.width = cv.height = S; g.clearRect(0,0,S,S);
    const px = (e, nn) => [(e + radius) / (2*radius) * S, (radius - nn) / (2*radius) * S];
    for (let i=0;i<n*n;i++) { const v = grid.values[i]; if (Number.isNaN(v)) continue; const [r,gg,b] = rampColor(ramp, v/max); g.fillStyle = `rgb(${r},${gg},${b})`; g.fillRect((i%n)*cell, (n-1-Math.floor(i/n))*cell, cell+.6, cell+.6); }
    if (flow) {
      const {n:fn, radius:fr, step, flow:f, down} = flow, vals = Array.from(f).filter(v=>v>0).sort((a,b)=>a-b), lim = vals[Math.floor(vals.length*.97)] ?? Infinity;
      g.strokeStyle = '#0e3d7e'; g.lineCap = 'round';
      for (let i=0;i<f.length;i++) { if (down[i] < 0 || f[i] < lim) continue; const a = px(-fr+(i%fn)*step, -fr+Math.floor(i/fn)*step), b = px(-fr+(down[i]%fn)*step, -fr+Math.floor(down[i]/fn)*step); g.lineWidth = f[i] > lim*6 ? 3 : f[i] > lim*2 ? 2 : 1.1; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); }
    }
    g.lineWidth = .8; g.strokeStyle = 'rgba(20,40,46,.75)'; g.fillStyle = 'rgba(245,244,238,.85)';
    for (const b of buildings) { if (!b.outline || b.outline.length < 3) continue; g.beginPath(); b.outline.forEach((p,k)=>{const [x,y]=px(...p); k?g.lineTo(x,y):g.moveTo(x,y);}); g.closePath(); g.fill(); g.stroke(); }
    if (site?.length > 2) { g.setLineDash([6,4]); g.lineWidth = 2.2; g.strokeStyle = '#ef8e3d'; g.beginPath(); site.forEach((p,k)=>{const [x,y]=px(...p); k?g.lineTo(x,y):g.moveTo(x,y);}); g.closePath(); g.stroke(); g.setLineDash([]); }
    g.fillStyle = C.text; g.font = '700 14px system-ui'; g.textAlign = 'center'; g.fillText('N', S-24, 26); g.beginPath(); g.moveTo(S-24, 32); g.lineTo(S-30, 46); g.lineTo(S-18, 46); g.closePath(); g.fill();
    const bar = Math.pow(10, Math.floor(Math.log10(radius/2))), w = bar / (2*radius) * S; g.fillRect(16, S-22, w, 4); g.textAlign = 'left'; g.font = '11px system-ui'; g.fillText(`${bar} m`, 16, S-28);
  }, [grid, ramp, max, buildings, site, flow]);
  return <div className="planMap"><canvas ref={canvas}/>{legend}</div>;
}

function RampLegend({ ramp, max, unit, digits=0 }) {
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
    <nav className="reportTabs">{[['runoff','Storm runoff'],['sun','Sun & shade'],['summary','Site summary']].map(([k,label]) => <button key={k} className={tab===k?'on':''} onClick={()=>setTab(k)}>{label}</button>)}</nav>
    <div className="reportBody">
      {tab === 'runoff' && <RunoffReport {...p}/>}
      {tab === 'sun' && <SunReport {...p}/>}
      {tab === 'summary' && <SummaryReport {...p}/>}
    </div>
  </div>;
}

function RunoffReport({ model, siteModel, groundCover, soilShares, mappedSoil, storms, stormKey, rainDepth, coverAfter, unmapped, sitePoints, siteClosed }) {
  const study = runoff(groundCover.study, soilShares, rainDepth);
  const before = groundCover.siteBefore && runoff(groundCover.siteBefore, soilShares, rainDepth), after = groundCover.siteAfter && runoff(groundCover.siteAfter, soilShares, rainDepth);
  const stormList = storms ? Object.entries(storms).filter(([y])=>Number(y)<=100).map(([y,mm])=>({label:`${y}-yr`, rain:mm, key:y})) : [25,50,75,100,150,200].map(mm=>({label:`${mm} mm`, rain:mm, key:String(mm)}));
  const selectedKey = storms && storms[stormKey] ? stormKey : null;
  const byStorm = stormList.map(s => ({...s, study:runoff(groundCover.study, soilShares, s.rain), before:groundCover.siteBefore && runoff(groundCover.siteBefore, soilShares, s.rain), after:groundCover.siteAfter && runoff(groundCover.siteAfter, soilShares, s.rain)}));
  const soils = ['A','B','C','D'].map(g => ({label:`Soil ${g}`, value:runoff(groundCover.study, {[g]:1}, rainDepth).depth_mm, emphasis:mappedSoil ? (mappedSoil[g]||0) >= .5 : g === 'C'}));
  const map = useMemo(() => coverAfter ? runoffMap(coverAfter, unmapped, soilShares, rainDepth, model.location.radius_m, 220) : null, [coverAfter, unmapped, soilShares, rainDepth, model]);
  const flow = useMemo(() => map && flowAccumulation(model.terrain, map), [map, model]);
  const paved = groundCover.study.paved_m2 / groundCover.study.area_m2;
  return <>
    <section className="statRow">
      <Stat label="Design storm (24 h)" value={`${fmt(rainDepth)} mm`} note={selectedKey ? `${selectedKey}-year return period` : 'custom rainfall'}/>
      <Stat label="Study area runoff" value={`${fmt(study.volume_m3)} m³`} note={`≈ ${fmt(study.volume_m3/2500,1)} Olympic pools`}/>
      <Stat label="Runoff depth" value={`${fmt(study.depth_mm)} mm`} note={`${fmt(study.share_of_rain*100)}% of the rain runs off`}/>
      <Stat label="Paved and roofed" value={`${fmt(paved*100)}%`} note="of the study area"/>
      {after && <Stat label="Project site change" value={`${after.volume_m3-before.volume_m3>0?'+':''}${fmt(after.volume_m3-before.volume_m3)} m³`} note={`${fmt(before.volume_m3)} → ${fmt(after.volume_m3)} m³`}/>}
    </section>
    <div className="figureGrid">
      <Figure title="Where the water goes" caption="Runoff depth for the selected storm, with downhill flow paths (dark lines). Buildings shown in white, project site dashed." wide>
        {map ? <PlanMap grid={{n:map.n, radius:map.radius, values:map.depth}} ramp={RUNOFF_RAMP} max={rainDepth} buildings={siteModel.buildings} site={siteClosed ? sitePoints : null} flow={flow}
          legend={<><RampLegend ramp={RUNOFF_RAMP} max={rainDepth} unit="mm runoff"/>{!flow && <p className="figNote">Flow paths need detailed terrain; this site has no elevation data.</p>}</>}/> : <p className="figNote">No ground cover data.</p>}
      </Figure>
      <Figure title="Runoff for each design storm" caption={`Study area runoff volume. ${selectedKey ? 'The selected storm is highlighted.' : ''}`}>
        <BarChart data={byStorm.map(s=>({label:s.label, value:s.study.volume_m3, emphasis:s.key===selectedKey}))} yLabel="m³" format={v=>fmt(v)} valueLabel={v=>`${fmt(v)} m³`}
          tipText={d=>{const s=byStorm.find(b=>b.label===d.label);return `${d.label} storm, ${fmt(s.rain)} mm rain → ${fmt(s.study.volume_m3)} m³ (${fmt(s.study.share_of_rain*100)}%)`;}}/>
        <TableView head={['Storm','Rain (mm)','Runoff (m³)','Runoff (mm)','% of rain']} rows={byStorm.map(s=>[s.label, fmt(s.rain), fmt(s.study.volume_m3), fmt(s.study.depth_mm), `${fmt(s.study.share_of_rain*100)}%`])}/>
      </Figure>
      <Figure title="Rain vs runoff" caption="How much of each storm's rain becomes runoff (depth over the study area).">
        <GroupedBars categories={byStorm.map(s=>s.label)} series={[{name:'Rain', color:C.blueLight, values:byStorm.map(s=>s.rain)},{name:'Runoff', color:C.blueDark, values:byStorm.map(s=>s.study.depth_mm)}]} yLabel="mm" valueLabel={v=>`${fmt(v)} mm`}/>
      </Figure>
      <Figure title="Ground cover" caption="Paved and roofed ground sheds almost all rain; trees and open ground soak much of it up.">
        <CoverBars rows={[{label:'Study area', cover:groundCover.study}, ...(groundCover.siteBefore ? [{label:'Site before', cover:groundCover.siteBefore},{label:'Site after', cover:groundCover.siteAfter}] : [])]}/>
      </Figure>
      {groundCover.siteBefore ? <Figure title="Project site: before vs after" caption="Runoff from the project site for each storm, existing conditions vs your design.">
        <GroupedBars categories={byStorm.map(s=>s.label)} series={[{name:'Before', color:C.blueLight, values:byStorm.map(s=>s.before.volume_m3)},{name:'After', color:C.blueDark, values:byStorm.map(s=>s.after.volume_m3)}]} yLabel="m³" valueLabel={v=>`${fmt(v)} m³`}/>
        <TableView head={['Storm','Before (m³)','After (m³)','Change (m³)']} rows={byStorm.map(s=>[s.label, fmt(s.before.volume_m3), fmt(s.after.volume_m3), fmt(s.after.volume_m3-s.before.volume_m3)])}/>
      </Figure> : <Figure title="Project site: before vs after"><p className="figNote">Draw a project site boundary (Site tab) to compare runoff before and after your design.</p></Figure>}
      <Figure title="Effect of soil type" caption={`Runoff depth for the selected storm on each soil drainage group. ${mappedSoil ? 'Highlighted: the dominant mapped soil.' : 'Highlighted: the assumed soil (C).'}`}>
        <BarChart data={soils} yLabel="mm" valueLabel={v=>`${fmt(v)} mm`} tipText={d=>`${d.label}: ${fmt(d.value)} mm runoff`}/>
      </Figure>
    </div>
    <p className="methodFoot">USDA NRCS Curve Number method (TR-55), area-weighted. Event runoff volume only; not peak flow or a drainage design. Rainfall: NOAA Atlas 14. Soils: USDA SSURGO. Paving: NLCD + OpenStreetMap.</p>
  </>;
}

function SunReport({ model, siteModel, unknownHeight, includeTrees, solarDate, solarHour, sitePoints, siteClosed }) {
  const [data, setData] = useState(null);
  const lat = model.location.lat, radius = model.location.radius_m;
  useEffect(() => {
    setData(null);
    const id = setTimeout(() => {
      const base = {terrain:siteModel.terrain, buildings:siteModel.buildings, trees:includeTrees ? (siteModel.trees||[]) : [], unknownHeight, radius, latitude:lat};
      const day = solarMap({...base, date:solarDate, mode:'day', n:130});
      const hours = [];
      for (let h=4; h<=20; h+=.5) { const alt = solarPosition(lat, h, solarDate).altitude; hours.push([h, alt > 0 ? solarMap({...base, date:solarDate, hour:h, mode:'hour', n:64}).sunlitShare*100 : 0]); }
      const year = solarDate.getFullYear();
      const monthly = MONTHS.map((m,i) => { const d = new Date(year, i, 21, 12); return {label:m, value:solarMap({...base, date:d, mode:'day', n:44}).mean, emphasis:i===solarDate.getMonth()}; });
      setData({day, hours, monthly});
    }, 30);
    return () => clearTimeout(id);
  }, [siteModel, includeTrees, unknownHeight, solarDate, lat, radius]);
  const year = solarDate.getFullYear(), times = sunTimes(lat, solarDate);
  const altitude = d => { const pts = []; for (let h=4; h<=20; h+=.25) pts.push([h, Math.max(0, solarPosition(lat, h, d).altitude*180/Math.PI)]); return pts; };
  const dateLabel = solarDate.toLocaleDateString(undefined, {month:'short', day:'numeric'});
  const solstice = (solarDate.getMonth() === 5 || solarDate.getMonth() === 11) && solarDate.getDate() === 21;
  const altitudeSeries = [...(solstice ? [] : [{name:`Selected (${dateLabel})`, color:C.blue, points:altitude(solarDate)}]), {name:'Jun 21 (longest day)', color:C.orange, points:altitude(new Date(year,5,21,12))}, {name:'Dec 21 (shortest day)', color:C.aqua, points:altitude(new Date(year,11,21,12))}];
  const dayLength = m => { const t = sunTimes(lat, new Date(year, m, 21, 12)); return t ? t.sunset - t.sunrise : (Math.abs(lat) > 66 && ((lat > 0) === (m > 2 && m < 9)) ? 24 : 0); };
  return <>
    <section className="statRow">
      <Stat label="Date" value={solarDate.toLocaleDateString(undefined, {year:'numeric', month:'long', day:'numeric'})}/>
      <Stat label="Sunrise / sunset" value={times ? `${clock(times.sunrise)} / ${clock(times.sunset)}` : '—'} note="solar time"/>
      <Stat label="Day length" value={times ? `${fmt(times.sunset-times.sunrise,1)} h` : '—'}/>
      <Stat label="Average daily sun on the ground" value={data ? `${fmt(data.day.mean,2)} kWh/m²` : '…'} note="clear sky, with shading"/>
      <Stat label="Noon sun height" value={`${fmt(solarPosition(lat, 12, solarDate).altitude*180/Math.PI)}°`}/>
    </section>
    {!data ? <p className="calculating">Calculating sun and shade for the whole site…</p> : <div className="figureGrid">
      <Figure title="Daily solar radiation" caption={`Clear-sky sunlight reaching the ground over ${dateLabel}, shaded by terrain, buildings and trees. Buildings shown in white.`} wide>
        <PlanMap grid={data.day} ramp={SOLAR_RAMP} max={data.day.scale} buildings={siteModel.buildings} site={siteClosed ? sitePoints : null}
          legend={<RampLegend ramp={SOLAR_RAMP} max={data.day.scale} unit="kWh/m² per day" digits={1}/>}/>
      </Figure>
      <Figure title="Ground in direct sun through the day" caption={`Share of the study area's open ground that is in direct sun, ${dateLabel}.`}>
        <LineChart series={[{name:'In sun', color:C.orange, points:data.hours}]} xMin={4} xMax={20} xTicks={[4,6,8,10,12,14,16,18,20]} xFormat={h=>`${h}:00`} yMax={100} yFormat={v=>`${fmt(v)}%`} yLabel="% in sun"
          marker={{x:Math.min(20,Math.max(4,solarHour)), label:'now'}} tipFormat={(x,v)=>`${clock(x)}: ${fmt(v[0][1])}% of the ground in direct sun`}/>
      </Figure>
      <Figure title="Sun height through the day" caption="Sun altitude above the horizon on the selected date and at the solstices.">
        <LineChart series={altitudeSeries}
          xMin={4} xMax={20} xTicks={[4,6,8,10,12,14,16,18,20]} xFormat={h=>`${h}:00`} yMax={90} yFormat={v=>`${fmt(v)}°`} yLabel="altitude" tipFormat={(x,v)=>`${clock(x)} · ${v.map(([n,y])=>`${n}: ${fmt(y)}°`).join(' · ')}`}/>
      </Figure>
      <Figure title="Sun through the year" caption="Average daily clear-sky radiation on the study area's ground, 21st of each month. Selected month highlighted.">
        <BarChart data={data.monthly} color="#f9c06f" emphasis="#e0702a" yLabel="kWh/m²·day" format={v=>fmt(v,1)} valueLabel={v=>`${fmt(v,2)} kWh/m²`}/>
        <TableView head={['Month','kWh/m² per day','Day length (h)']} rows={data.monthly.map((m,i)=>[m.label, fmt(m.value,2), fmt(dayLength(i),1)])}/>
      </Figure>
      <Figure title="Day length through the year" caption="Hours between sunrise and sunset, 21st of each month.">
        <BarChart data={MONTHS.map((m,i)=>({label:m, value:dayLength(i), emphasis:i===solarDate.getMonth()}))} color={C.blueLight} emphasis={C.blue} yLabel="hours" format={v=>fmt(v)} valueLabel={v=>`${fmt(v,1)} h`}/>
      </Figure>
    </div>}
    <p className="methodFoot">Clear-sky estimate (no clouds or weather file), shaded by terrain, buildings and tree crowns. Ground only; roofs and façades are not included. For measured results run EnergyPlus + Radiance from the Analysis tab.</p>
  </>;
}

function SummaryReport({ model, siteModel, unknownHeight, siteClosed, siteMetrics, design, elevation }) {
  const heights = siteModel.buildings.map(b=>b.height_m).filter(h=>h!=null);
  const bins = [[0,6],[6,12],[12,20],[20,35],[35,60],[60,Infinity]], labels = ['<6 m','6–12','12–20','20–35','35–60','60+ m'];
  const unknown = siteModel.buildings.length - heights.length;
  const trees = siteModel.trees || [];
  const treeBins = [[0,5],[5,10],[10,15],[15,20],[20,30],[30,Infinity]], treeLabels = ['<5 m','5–10','10–15','15–20','20–30','30+ m'];
  const roads = {};
  for (const r of model.roads) { const k = ['footway','path','pedestrian','steps','cycleway','bridleway'].includes(r.type) ? 'Paths & cycleways' : ['motorway','trunk','primary','secondary'].includes(r.type) ? 'Major roads' : 'Local & service roads'; roads[k] = (roads[k]||0) + r.path.reduce((s,p,i)=>i?s+Math.hypot(p[0]-r.path[i-1][0],p[1]-r.path[i-1][1]):0,0); }
  return <>
    <section className="statRow">
      <Stat label="Buildings" value={fmt(siteModel.buildings.length)} note={`${fmt(unknown)} with unknown height (shown at ${unknownHeight} m)`}/>
      <Stat label="Trees" value={fmt(trees.length)}/>
      <Stat label="Roads and paths" value={`${fmt(Object.values(roads).reduce((a,b)=>a+b,0)/1000,1)} km`}/>
      {elevation && <Stat label="Elevation" value={`${fmt(elevation.low,1)}–${fmt(elevation.high,1)} m`} note={`${fmt(elevation.relief,1)} m height difference`}/>}
      {siteClosed && <Stat label="Project site" value={`${fmt(siteMetrics.area)} m²`} note={`${fmt(siteMetrics.perimeter)} m perimeter`}/>}
      {design && <Stat label="Proposed design" value={design.value} note={design.note}/>}
    </section>
    <div className="figureGrid">
      <Figure title="Building heights" caption={`Buildings with a known height (${fmt(heights.length)} of ${fmt(siteModel.buildings.length)}).`}>
        <BarChart data={bins.map(([a,b],i)=>({label:labels[i], value:heights.filter(h=>h>=a&&h<b).length}))} color={C.blue} yLabel="buildings" valueLabel={v=>`${fmt(v)} buildings`}/>
      </Figure>
      <Figure title="Tree heights" caption={trees.length ? `${fmt(trees.length)} trees from the canopy height map and OpenStreetMap.` : 'No trees in this model.'}>
        {trees.length > 0 && <BarChart data={treeBins.map(([a,b],i)=>({label:treeLabels[i], value:trees.filter(t=>t.height_m>=a&&t.height_m<b).length}))} color="#008a17" yLabel="trees" valueLabel={v=>`${fmt(v)} trees`}/>}
      </Figure>
      <Figure title="Street network" caption="Length of mapped roads and paths in the study area.">
        <BarChart data={Object.entries(roads).map(([k,v])=>({label:k, value:v/1000}))} color={C.aqua} yLabel="km" format={v=>fmt(v,1)} valueLabel={v=>`${fmt(v,2)} km`}/>
      </Figure>
    </div>
    <p className="methodFoot">© OpenStreetMap contributors (ODbL). Terrain: AWS Terrain Tiles (USGS 3DEP, SRTM and others). Trees: Meta / WRI Canopy Height Map and OSM.</p>
  </>;
}
