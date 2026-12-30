// The site plan drawing: thin black lines on white, for the site and as much around it as wanted.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Downloads, frame, Key, NorthAndScale, RhinoDownload } from './diagrams.jsx';
import { PLAN_LAYERS, planItems } from './plan.js';
import { rhinoFile } from './section3dm.js';
import { ft } from './units.js';

const WIDTH = 2400, LINE = ([color, weight]) => ({stroke: color, weight});

const LIMIT = 90; // seconds

// The plan is worked out by a worker. The last drawing stays until the next one is ready.
function usePlan({ siteModel, details, topo, points, box, interval }) {
  const [state, setState] = useState({});
  useEffect(() => {
    const worker = new Worker(new URL('./plan.worker.js', import.meta.url), {type: 'module'});
    const end = next => { clearTimeout(timer); worker.terminate(); setState(old => ({plan: old.plan, ...next})); };
    const timer = setTimeout(() => end({error: 'it took too long. Try a smaller site'}), LIMIT*1000);
    setState(old => ({plan: old.plan, busy: true}));
    worker.onmessage = ({data}) => end(data); worker.onerror = e => end({error: e.message || 'the calculation stopped'});
    const {buildings, roads, trees} = siteModel;
    worker.postMessage({siteModel: {buildings, roads, trees}, details, topo, points, box, interval});
    return () => { clearTimeout(timer); worker.terminate(); };
  }, [siteModel, details, topo, points, box, interval]);
  return state;
}

export function PlanDrawing(props) {
  const [interval, setInterval] = useState(5), {plan, busy, error} = usePlan({...props, interval});
  return <>{error && <p role="alert">The plan could not be drawn: {error}.</p>}{plan ? <PlanSheet {...props} plan={plan} busy={busy} interval={interval} setInterval={setInterval}/> : !error && <p className="calculating">Drawing the plan… A large site can take up to a minute. You can use the rest of the page meanwhile.</p>}</>;
}

function PlanSheet({ plan, busy, interval, setInterval, details, topo, box }) {
  const svg = useRef(), view = useRef(), [zoom, setZoom] = useState(1), [show, setShow] = useState({trees: true, contours: true, labels: true, boundary: true});
  const f = useMemo(() => frame(box, WIDTH), [box]), hidden = {Contours: !show.contours, Trees: !show.trees, 'Site boundary': !show.boundary};
  const paths = useMemo(() => Object.fromEntries(Object.entries(plan.lines).map(([k, list]) => [k, list.map(l => f.path(l)).join('')])), [plan, f]);
  useEffect(() => { const v = view.current; if (v) v.scrollLeft = (v.scrollWidth-v.clientWidth)/2; }, [zoom]);
  const draw = k => { const {stroke, weight} = LINE(PLAN_LAYERS[k]); return paths[k] && !hidden[k] && <path key={k} d={paths[k]} fill="none" stroke={stroke} strokeWidth={(weight*f.k).toFixed(2)} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={k === 'Site boundary' ? `${2*f.k} ${.8*f.k}` : k === 'Fences' ? `${.8*f.k} ${.4*f.k}` : undefined}/>; };
  const words = (at, lines, size, color, weight) => { const [x, y] = f.at(at), s = size*f.k; return lines.map((t, i) => <text key={`${t}${x}${i}`} x={x.toFixed(1)} y={(y+s*.36+(i-(lines.length-1)/2)*s*1.2).toFixed(1)} fontSize={s.toFixed(1)} fontWeight={weight} textAnchor="middle" fill={color} stroke="#fff" strokeWidth={(s*.3).toFixed(1)} strokeLinejoin="round" paintOrder="stroke">{t}</text>); };
  const toggle = (k, label) => <label key={k} className="sectionCheck"><input type="checkbox" checked={show[k]} onChange={() => setShow(old => ({...old, [k]: !old[k]}))}/>{label}</label>;
  const width = box[2]-box[0], height = box[3]-box[1];
  return <>
    <div className="bigSectionTop">
      <div className="diagramSide sectionKeys">
        <Key label="Building"><rect x="3" y="2" width="20" height="10" fill="#fff" stroke="#0c1113" strokeWidth="2.4"/></Key><Key label="Door"><path d="M8,12L13,3L18,12Z" fill="#0c1113"/></Key>
        <Key label="Tree, at its crown width"><circle cx="13" cy="7" r="6" fill="none" stroke="#9aa1a3" strokeWidth="1.2"/><circle cx="13" cy="7" r="1" fill="#6d7577"/></Key><Key label="Steps"><path d="M4,2V12M8,2V12M12,2V12M16,2V12M20,2V12M4,2H20M4,12H20" stroke="#3a4144"/></Key>
        <Key label="Street edge"><path d="M1,7H25" stroke="#3f474a" strokeWidth="1.8"/></Key><Key label="Path edge"><path d="M1,7H25" stroke="#6d7577" strokeWidth="1.1"/></Key>
        <Key label="Wall"><path d="M1,7H25" stroke="#1f2629" strokeWidth="2.4"/></Key><Key label={`Contour, every ${interval} ft`}><path d="M1,9Q9,2 25,7" fill="none" stroke="#b3babb" strokeWidth="1.2"/></Key></div>
      <div className="diagramSide"><h4>Size on screen</h4>
        <div className="siteModes">{[[1, 'Fit'], [2, 'Large'], [4, 'Very large']].map(([k, label]) => <button type="button" key={k} aria-pressed={zoom === k} className={zoom === k ? 'on' : ''} onClick={() => setZoom(k)}>{label}</button>)}</div>
        <h4>Contours</h4><div className="siteModes">{[1, 2, 5].map(k => <button type="button" key={k} aria-pressed={interval === k} className={interval === k ? 'on' : ''} onClick={() => setInterval(k)}>{k} ft</button>)}</div>
        {toggle('trees', 'Trees')}{toggle('contours', 'Contours')}{toggle('labels', 'Names')}{toggle('boundary', 'Site boundary')}</div>
    </div>
    <div className="bigSectionHead"><h4>{ft(width, 0)} × {ft(height, 0)} ft of ground, north up{busy && ' · updating…'}</h4>
      <div className="rhinoRow"><RhinoDownload name="site-plan" make={() => rhinoFile(planItems(plan), 'Site plan')}/><Downloads svg={svg} name="site-plan" size={8000}/></div></div>
    <div className="bigSectionView planView" ref={view} tabIndex={0} aria-label="Site plan, scroll to see all of it"><svg ref={svg} style={{width: `${zoom*100}%`}} viewBox={`0 0 ${WIDTH} ${f.height.toFixed(0)}`} fontFamily="Helvetica, Arial, sans-serif" role="img" aria-label="Site plan with buildings, streets, paths, trees and contours">
      <rect width={WIDTH} height={f.height} fill="#fff"/>
      {['Contours', 'Lawns', 'Water', 'Paths', 'Crosswalks', 'Streets', 'Steps', 'Fences', 'Hedges', 'Equipment', 'Walls'].map(draw)}
      {plan.fills.map((b, i) => <path key={i} d={f.path(b.outline, true)} fill={b.proposed ? '#fdeee9' : '#fff'}/>)}
      {show.trees && <g fill="none" stroke={PLAN_LAYERS.Trees[0]} strokeWidth={(PLAN_LAYERS.Trees[1]*f.k).toFixed(2)}>{plan.trees.map((t, i) => { const [x, y] = f.at(t.at); return <g key={i}><circle cx={x.toFixed(1)} cy={y.toFixed(1)} r={(t.radius*f.k).toFixed(1)}/><circle cx={x.toFixed(1)} cy={y.toFixed(1)} r={(.12*f.k).toFixed(1)} fill="#6d7577" stroke="none"/></g>; })}</g>}
      {['Buildings', 'Proposed design', 'Site boundary'].map(draw)}
      <path d={plan.doors.map(d => f.path(d, true)).join('')} fill="#0c1113"/>
      {show.contours && plan.levels.map(l => words(l.at, [`${l.feet} ft`], 1.5, '#8b9294', 400))}
      {show.labels && plan.labels.map(l => words(l.at, l.lines, l.size, '#0c1113', 500))}
      <g transform="scale(1.6)"><NorthAndScale f={{...f, width: WIDTH/1.6, k: f.k/1.6, height: f.height/1.6}}/></g>
    </svg></div>
    {!details && <p className="figNote">Loading walls, doors and parking…</p>}{details?.status === 'unavailable' && <p className="figNote">Walls, doors and parking could not be loaded, so they are missing here.</p>}
    <p className="figNote">Drawn to scale from OpenStreetMap{topo?.measured ? ` and the ${topo.year} USGS lidar scan` : ''}, not from a land survey. Only what is mapped is shown. Street and path widths are often estimated, corners are rounded by a typical amount, and the number of steps is an illustration.</p>
  </>;
}
