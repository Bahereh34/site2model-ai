import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, Grid, Line } from '@react-three/drei';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import ClipperLib from 'clipper-lib';
import { placeLamps } from './lamps.js';
import { averageWithin, solarMap, solarPosition, sunTimes } from './solar.js';
import { flowAccumulation, landCover, pointInPolygon, runoff, runoffMap, unmappedPaving } from './runoff.js';
import { ReportPage } from './report.jsx';
import { isPath, RoadCard, Roads } from './roads.jsx';
import { Trees, treesForExport } from './trees.jsx';
import { AccessCard, AccessOverlay, AccessSummary } from './access.jsx';
import { CameraHome, ExploreTools, PinCard, PinMarker, SurroundingMap } from './explore.jsx';
import { localProjection } from './geo.js';
import { runoffArrows, siteContours, siteDxf } from './topo.js';
import { loadSite, saveSite } from './snapshot.js';
import { SiteStudy } from './study.jsx';
import { SiteTopography } from './sitetopo.jsx';
import { drainageLines, prepareDrainage, siteDrainage, studyWatersheds } from './watershed.js';
import { WatershedOverlay, WatershedPanel } from './watershed.jsx';
import { RoutesOverlay, RoutesPanel } from './routes.jsx';
import { studyRoutes } from './routes.js';
import { TransportCard, TransportOverlay, TransportPanel } from './transport.jsx';
import { acres, feet, feetNote, ft, ft2, ft3, inches, meters, miles, mph, radiusFt, rainIn, rainMm, solarBtu, solarUnit } from './units.js';
import './style.css';

const EPW_FAR_KM = 100; // a weather station farther than this may have a different climate
const NO_TREES = []; // a constant, so the solar grid can be reused
const START_CENTER = {lat:38.9869, lon:-76.9426}; // map view before any site is generated
const DEFAULT_ADDRESS = 'University of Maryland, College Park';

// Backend address. Empty (the default) means the same site: Vite's dev proxy locally,
// Vercel's /api rewrite in production. Set VITE_API_URL only if the API is hosted elsewhere.
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const apiUrl = path => API_BASE + path;
// Hosted serverless functions reject request bodies over 4.5 MB.
const HOSTED_UPLOAD_LIMIT = 4.4 * 1024 * 1024;

// Large photos are resized in the browser before upload. The backend reduces every
// photo to 512 px anyway, so a 2048 px copy gives the same result and stays under the limit.
async function uploadableImage(file) {
  if (file.size <= 4 * 1024 * 1024) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not resize the photo')), 'image/jpeg', .9));
}

async function readApiResponse(response) {
  const body = await response.text();
  let data = null;
  try { data = body ? JSON.parse(body) : null; } catch { /* handled below with a useful status */ }
  if (!data) throw new Error(`Server returned an empty or non-JSON response (HTTP ${response.status})${body ? `: ${body.slice(0,180)}` : '. Restart the backend if this endpoint was added recently.'}`);
  return data;
}

function terrainHeight(terrain, east, north) {
  if (!terrain || terrain.status === 'disabled') return 0;
  const { n, radius_m: r, elevations_m: h } = terrain;
  const x = Math.max(0, Math.min(n - 1, (east + r) / (2 * r) * (n - 1)));
  const y = Math.max(0, Math.min(n - 1, (north + r) / (2 * r) * (n - 1)));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1);
  const a = x - x0, b = y - y0;
  return (1-a)*(1-b)*h[y0*n+x0] + a*(1-b)*h[y0*n+x1] + (1-a)*b*h[y1*n+x0] + a*b*h[y1*n+x1];
}

function polygonMetrics(points) {
  let twiceArea=0, perimeter=0;
  points.forEach(([x,y],i)=>{const [u,v]=points[(i+1)%points.length];twiceArea+=x*v-u*y;perimeter+=Math.hypot(u-x,v-y);});
  return {area:Math.abs(twiceArea)/2, perimeter};
}

// Area centroid: the visual center of the drawn shape, also for irregular outlines.
function polygonCentroid(points) {
  let twiceArea=0, cx=0, cy=0;
  points.forEach(([x,y],i)=>{const [u,v]=points[(i+1)%points.length], cross=x*v-u*y;twiceArea+=cross;cx+=(x+u)*cross;cy+=(y+v)*cross;});
  if (Math.abs(twiceArea)<1e-9) return [points.reduce((s,p)=>s+p[0],0)/points.length, points.reduce((s,p)=>s+p[1],0)/points.length];
  return [cx/(3*twiceArea), cy/(3*twiceArea)];
}

// The point farthest from every edge; used when a U-shaped site has its centroid outside.
function deepestPoint(points) {
  const edgeDistance=([x,y])=>Math.min(...points.map(([ax,ay],i)=>{
    const [bx,by]=points[(i+1)%points.length], dx=bx-ax, dy=by-ay, len2=dx*dx+dy*dy;
    const t=len2?Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/len2)):0;
    return Math.hypot(x-ax-t*dx,y-ay-t*dy);
  }));
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  let best=null, bestDistance=-1, cx=(Math.min(...xs)+Math.max(...xs))/2, cy=(Math.min(...ys)+Math.max(...ys))/2;
  let span=Math.max(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys));
  for (let pass=0;pass<4;pass++,span/=8) { // coarse grid, then zoom in around the best point
    for (let i=0;i<=40;i++) for (let j=0;j<=40;j++) {
      const p=[cx+(i/40-.5)*span, cy+(j/40-.5)*span];
      if (!pointInPolygon(p,points)) continue;
      const d=edgeDistance(p);
      if (d>bestDistance) {bestDistance=d;best=p;}
    }
    if (best) [cx,cy]=best;
  }
  return best||polygonCentroid(points);
}

function selfIntersects(points) {
  const n=points.length;
  const side=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  for (let i=0;i<n;i++) for (let j=i+2;j<n;j++) {
    if (i===0 && j===n-1) continue; // neighbouring edges share a corner
    const a=points[i],b=points[(i+1)%n],c=points[j],d=points[(j+1)%n];
    if (side(a,b,c)*side(a,b,d)<0 && side(c,d,a)*side(c,d,b)<0) return true;
  }
  return false;
}

// A building belongs to the site when most of it is inside, so a boundary that
// only clips a neighbour's corner does not remove that neighbour.
function buildingInSite(building, site) {
  const inside=building.outline.filter(p=>pointInPolygon(p,site)).length;
  return inside>building.outline.length/2;
}

function useTerrainGeometry(data) {
  return useMemo(() => {
    if (!data) return null;
    const { n, radius_m: r, elevations_m: heights } = data;
    const positions = [], indices = [];
    for (let row=0; row<n; row++) for (let col=0; col<n; col++) {
      positions.push(-r + col*2*r/(n-1), heights[row*n+col], -(-r + row*2*r/(n-1)));
    }
    for (let row=0; row<n-1; row++) for (let col=0; col<n-1; col++) {
      const a=row*n+col, b=a+1, c=a+n, d=c+1;
      indices.push(a,c,b, b,c,d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex(indices); g.computeVertexNormals();
    return g;
  }, [data]);
}

const CONTOUR_INTERVALS=[1,2,5,10,20,50,100,200,500]; // feet
const TERRAIN_LABELS={usgs_lidar:'measured (USGS lidar)',terrain_tiles:'detailed (~33 ft)',srtm90m:'coarse (~295 ft)',flat_fallback:'unavailable (flat)',disabled:'off'};

function elevationRange(terrain) {
  if (!terrain || terrain.datum_min_m==null) return null;
  let relief=0;
  for (const h of terrain.elevations_m) if (h>relief) relief=h;
  return {low:terrain.datum_min_m, high:terrain.datum_min_m+relief, relief};
}

// Contours are cut from the same triangles that draw the terrain, so they lie
// exactly on it. Levels are real elevations at whole multiples of the interval in
// feet; every fifth one is an index contour. The geometry itself stays in meters.
// The project site is left out when it has its own finer contours.
function buildContours(terrain, intervalFeet, skip=null) {
  const interval=meters(intervalFeet);
  const {n,radius_m:r,elevations_m:h,datum_min_m:datum}=terrain, lift=.6;
  const minor=[], index=[], labels=[];
  const point=i=>[-r+(i%n)*2*r/(n-1), h[i]+datum, -(-r+Math.floor(i/n)*2*r/(n-1))];
  const cut=(tri)=>{
    const p=tri.map(point), ys=p.map(q=>q[1]);
    for (let k=Math.ceil(Math.min(...ys)/interval);k*interval<=Math.max(...ys);k++) {
      const level=k*interval, ends=[];
      for (let e=0;e<3;e++) {
        const a=p[e], b=p[(e+1)%3];
        if ((a[1]>=level)===(b[1]>=level)) continue;
        const t=(level-a[1])/(b[1]-a[1]);
        ends.push([a[0]+(b[0]-a[0])*t, level-datum+lift, a[2]+(b[2]-a[2])*t]);
      }
      if (ends.length!==2) continue;
      if (skip && pointInPolygon([(ends[0][0]+ends[1][0])/2,-(ends[0][2]+ends[1][2])/2],skip)) continue;
      if (k%5) { minor.push(...ends[0],...ends[1]); continue; }
      index.push(...ends);
      const [x,y,z]=ends[0];
      if (labels.length<40 && Math.max(Math.abs(x),Math.abs(z))<r*.92 && labels.every(l=>Math.hypot(l.position[0]-x,l.position[2]-z)>r*.3)) labels.push({position:[x,y+4,z],text:`${(k*intervalFeet).toLocaleString()} ft`});
    }
  };
  for (let row=0;row<n-1;row++) for (let col=0;col<n-1;col++) {
    const a=row*n+col, b=a+1, c=a+n, d=c+1;
    cut([a,c,b]); cut([b,c,d]);
  }
  return {minor,index,labels};
}

function Contours({ contours }) {
  const geometry=useMemo(()=>[contours.minor,contours.index.flat()].map(list=>{
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(list,3));return g;
  }),[contours]);
  useEffect(()=>()=>geometry.forEach(g=>g.dispose()),[geometry]);
  return <group name="Topography">
    {contours.minor.length>0 && <lineSegments name="Contours" geometry={geometry[0]}><lineBasicMaterial color="#8a6a45"/></lineSegments>}
    {contours.index.length>0 && <lineSegments name="Index contours" geometry={geometry[1]}><lineBasicMaterial color="#5c3d1e"/></lineSegments>}
  </group>;
}

function ContourLabel({ position, text, size, color='#5c3d1e' }) {
  const texture=useMemo(()=>{
    const canvas=document.createElement('canvas'), font='700 40px system-ui,sans-serif', c=canvas.getContext('2d');
    c.font=font;canvas.width=Math.max(192,Math.ceil(c.measureText(text).width)+24);canvas.height=64; // resizing clears the font
    c.font=font;c.textAlign='center';c.textBaseline='middle';
    c.lineWidth=10;c.strokeStyle='#ffffff';c.strokeText(text,canvas.width/2,32);c.fillStyle=color;c.fillText(text,canvas.width/2,32);
    const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;return t;
  },[text,color]);
  useEffect(()=>()=>texture.dispose(),[texture]);
  return <sprite position={position} scale={[size*texture.image.width/192,size/3,1]} renderOrder={9}><spriteMaterial map={texture} depthTest={false} transparent toneMapped={false}/></sprite>;
}

// On-screen emphasis only: thick index contours and elevation labels.
function ContourEmphasis({ contours, radius }) {
  return <group>
    {contours.index.length>0 && <Line points={contours.index} segments color="#5c3d1e" lineWidth={2}/>}
    {contours.labels.map((l,i)=><ContourLabel key={i} {...l} size={radius*.085}/>)}
  </group>;
}

function Terrain({ data, visible }) {
  const geometry = useTerrainGeometry(data);
  if (!visible || !geometry) return null;
  return <mesh geometry={geometry} receiveShadow><meshStandardMaterial color="#b3c4b4" side={THREE.DoubleSide} roughness={1} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1}/></mesh>;
}

// Draws the project site boundary. Clicks land on the terrain surface itself, so
// corners stay where the user clicked on sloping sites.
function ProjectSite({ points, drawing, closed, terrain, onAddPoint, onFinish }) {
  const surface = useTerrainGeometry(drawing ? terrain : null);
  const path = useMemo(() => {
    const result=[], edges=closed ? points.length : points.length-1;
    for (let i=0;i<edges;i++) {
      const a=points[i], b=points[(i+1)%points.length];
      const steps=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/5));
      for (let s=i===0?0:1;s<=steps;s++) {
        const east=a[0]+(b[0]-a[0])*s/steps, north=a[1]+(b[1]-a[1])*s/steps;
        result.push([east,terrainHeight(terrain,east,north)+1,-north]);
      }
    }
    return result;
  }, [points, closed, terrain]);
  return <group>
    {surface && <mesh geometry={surface} onClick={e=>{e.stopPropagation();if(e.delta<=4)onAddPoint([e.point.x,-e.point.z]);}}>
      <meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide}/>
    </mesh>}
    {path.length>1 && <Line points={path} color="#d9381e" lineWidth={3.5} depthTest={false} transparent renderOrder={10}/>}
    {drawing && points.map(([east,north],i)=><mesh key={i} renderOrder={11} position={[east,terrainHeight(terrain,east,north)+1,-north]} onClick={i===0&&points.length>=3 ? e=>{e.stopPropagation();if(e.delta<=4)onFinish();} : undefined}>
      <sphereGeometry args={[i===0?5:3.5,16,12]}/><meshBasicMaterial color={i===0?'#ffffff':'#d9381e'} depthTest={false} transparent/>
    </mesh>)}
  </group>;
}

// Plain mesh version of the boundary, so it is included in GLB exports.
function SiteBoundaryMesh({ points, terrain }) {
  const geometry = useMemo(() => {
    const positions=[], half=.4;
    points.forEach((a,i)=>{
      const b=points[(i+1)%points.length], length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      if (!length) return;
      const nx=-(b[1]-a[1])/length*half, ny=(b[0]-a[0])/length*half, steps=Math.ceil(length/5);
      const at=(t,k)=>{const x=a[0]+(b[0]-a[0])*t, y=a[1]+(b[1]-a[1])*t;return [x+nx*k,terrainHeight(terrain,x,y)+.8,-(y+ny*k)];};
      for (let s=0;s<steps;s++) {
        const p=at(s/steps,1),q=at(s/steps,-1),r=at((s+1)/steps,1),t=at((s+1)/steps,-1);
        positions.push(...p,...q,...r,...r,...q,...t);
      }
    });
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.computeVertexNormals();
    return g;
  }, [points, terrain]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return <mesh name="Project site boundary" geometry={geometry}><meshStandardMaterial color="#d9381e" side={THREE.DoubleSide}/></mesh>;
}

// Offsets a polygon by meters (negative = inward). A narrow site can split into
// several pieces, or vanish, so this returns a list of outlines.
function offsetPolygon(points, distance) {
  const scale=1000;
  const path=points.map(([x,y])=>({X:Math.round(x*scale),Y:Math.round(y*scale)}));
  if (!ClipperLib.Clipper.Orientation(path)) path.reverse();
  const offset=new ClipperLib.ClipperOffset(4, 0.25*scale), result=new ClipperLib.Paths();
  offset.AddPath(path, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  offset.Execute(result, distance*scale);
  return result.map(p=>p.map(({X,Y})=>[X/scale,Y/scale])).filter(p=>p.length>=3 && polygonMetrics(p).area>=1);
}

function convexHull(points) {
  const sorted=[...points].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const half=list=>{
    const hull=[];
    for (const p of list) {
      while (hull.length>1) {
        const a=hull.at(-2), b=hull.at(-1);
        if ((b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0])>0) break;
        hull.pop();
      }
      hull.push(p);
    }
    return hull.slice(0,-1);
  };
  return [...half(sorted),...half(sorted.reverse())];
}

function extrudeOutline(outline, bottom, top) {
  const g=new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([x,y])=>new THREE.Vector2(x,y))),{depth:top-bottom,bevelEnabled:false,steps:1});
  g.rotateX(-Math.PI/2); g.translate(0,bottom,0);
  return g;
}

function Massing({ outlines, floors, floorHeight, terrain }) {
  const geometry=useMemo(()=>{
    const walls=[], slabs=[], slab=.3;
    let firstBase=null;
    for (const outline of outlines) {
      const ground=outline.flatMap(([x,y],i)=>{const [u,v]=outline[(i+1)%outline.length];return [0,.25,.5,.75].map(t=>terrainHeight(terrain,x+(u-x)*t,y+(v-y)*t));});
      // Ground floor at the average level, with walls reaching the lowest terrain.
      const base=ground.reduce((a,b)=>a+b,0)/ground.length, lowest=Math.min(...ground);
      if (firstBase===null) firstBase=base;
      const edge=offsetPolygon(outline,.15)[0]||outline;
      for (let f=0;f<floors;f++) {
        const top=base+(f+1)*floorHeight;
        walls.push(extrudeOutline(outline,f===0?lowest:base+f*floorHeight,top-slab));
        slabs.push(extrudeOutline(edge,top-slab,top));
      }
    }
    const merged={walls:mergeGeometries(walls),slabs:mergeGeometries(slabs),base:firstBase??0};
    [...walls,...slabs].forEach(g=>g.dispose());
    return merged;
  },[outlines,floors,floorHeight,terrain]);
  // One window row per floor, between the slabs.
  const floorGrid=useMemo(()=>({uFloorH:{value:3.4},uBase:{value:0}}),[]);
  floorGrid.uFloorH.value=floorHeight; floorGrid.uBase.value=geometry.base-.15;
  const massingWindows=useMemo(()=>windowShader(floorGrid),[floorGrid]);
  useEffect(()=>()=>{geometry.walls.dispose();geometry.slabs.dispose();},[geometry]);
  return <group name="Proposed massing">
    <mesh name="Massing floors" geometry={geometry.walls} castShadow receiveShadow><meshStandardMaterial color="#7fb2d9" roughness={.6} onBeforeCompile={massingWindows} customProgramCacheKey={windowCacheKey}/></mesh>
    <mesh name="Massing slabs" geometry={geometry.slabs} castShadow receiveShadow><meshStandardMaterial color="#2f6690" roughness={.8}/></mesh>
  </group>;
}

const MODEL_UNITS={meters:1,feet:.3048,inches:.0254,centimeters:.01,millimeters:.001};

// Scales an imported scene to meters and puts its base center at the origin.
function prepareImport(scene, units, zUp) {
  const object=new THREE.Group();
  scene.removeFromParent();
  object.add(scene);
  object.scale.setScalar(MODEL_UNITS[units]);
  if (zUp) object.rotation.x=-Math.PI/2;
  object.updateMatrixWorld(true);
  const box=new THREE.Box3(), seen=new Map(), v=new THREE.Vector3();
  scene.traverse(node=>{
    const position=node.isMesh && node.geometry.attributes.position;
    if (!position) return;
    node.castShadow=node.receiveShadow=true;
    for (let i=0;i<position.count;i++) {
      v.fromBufferAttribute(position,i).applyMatrix4(node.matrixWorld);
      box.expandByPoint(v);
      const key=`${Math.round(v.x*10)},${Math.round(v.z*10)}`;
      if (!seen.has(key)) seen.set(key,[v.x,-v.z]);
    }
  });
  if (box.isEmpty()) return null;
  const center=box.getCenter(new THREE.Vector3()), size=box.getSize(new THREE.Vector3());
  object.position.set(-center.x,-box.min.y,-center.z);
  return {object, size, hull:convexHull([...seen.values()].map(([x,n])=>[x-center.x,n+center.z]))};
}

function placeOutline(outline, {east,north,rotation}) {
  const c=Math.cos(rotation*Math.PI/180), s=Math.sin(rotation*Math.PI/180);
  return outline.map(([x,y])=>[Number((east+x*c-y*s).toFixed(2)),Number((north+x*s+y*c).toFixed(2))]);
}

// The user's own model. Drag it to move it over the terrain.
function ImportedDesign({ object, placement, terrain, locked, onMove }) {
  const group=useRef();
  const stopDrag=useRef(null);
  const {camera,gl,controls}=useThree();
  useEffect(()=>()=>stopDrag.current?.(),[]);
  const height=(east,north)=>terrainHeight(terrain,east,north)+placement.elevation;
  function startDrag(e) {
    if (locked || e.button!==0) return;
    e.stopPropagation();
    const plane=new THREE.Plane(new THREE.Vector3(0,1,0),-e.point.y);
    const dx=placement.east-e.point.x, dn=placement.north+e.point.z;
    const ray=new THREE.Raycaster(), hit=new THREE.Vector3();
    let next=null;
    const move=event=>{
      const r=gl.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2((event.clientX-r.left)/r.width*2-1,1-(event.clientY-r.top)/r.height*2),camera);
      if (!ray.ray.intersectPlane(plane,hit)) return;
      const limit=terrain.radius_m, clamp=value=>Math.max(-limit,Math.min(limit,value));
      next={east:Number(clamp(hit.x+dx).toFixed(2)),north:Number(clamp(-hit.z+dn).toFixed(2))};
      group.current?.position.set(next.east,height(next.east,next.north),-next.north);
    };
    const stop=()=>{
      window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);
      if (controls) controls.enabled=true;
      stopDrag.current=null;
    };
    const end=()=>{stop();if(next)onMove(next);};
    if (controls) controls.enabled=false;
    window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
    stopDrag.current=stop;
  }
  return <group ref={group} name="Imported design" position={[placement.east,height(placement.east,placement.north),-placement.north]} rotation={[0,placement.rotation*Math.PI/180,0]}
    onPointerDown={startDrag} onClick={e=>{if(!locked)e.stopPropagation();}}>
    <primitive object={object}/>
  </group>;
}

// A length stored in meters but shown and typed in feet.
function FeetField({ value, onChange, ...props }) {
  return <NumberField {...props} value={Number(feet(value).toFixed(2))} onChange={n=>onChange(Number(meters(n).toFixed(4)))}/>;
}

// Keeps partial typing such as "-" or "" without resetting the value.
function NumberField({ label, value, onChange, step=1 }) {
  const [draft,setDraft]=useState(null);
  return <label>{label}<input type="number" step={step} value={draft??value} onBlur={()=>setDraft(null)}
    onChange={e=>{setDraft(e.target.value);const n=e.target.valueAsNumber;if(Number.isFinite(n))onChange(n);}}/></label>;
}

function Building({ building, terrain, heightFallback, selected, onSelect, onDrawPoint }) {
  const geometry = useMemo(() => {
    if (building.outline.length < 3) return null;
    const outline = building.outline;
    const points = outline.map(([x,north]) => new THREE.Vector2(x, north));
    const shape = new THREE.Shape(points);
    // Clockwise and counter-clockwise closed ways are both supported by THREE.Shape.
    const height = building.height_m ?? heightFallback;
    const [sumX,sumN] = outline.reduce(([a,b],p)=>[a+p[0],b+p[1]],[0,0]);
    const ground = terrainHeight(terrain, sumX/outline.length, sumN/outline.length);
    // On slopes, extend the walls down so no side of the building floats.
    const lowest = Math.min(ground, ...outline.map(([x,north])=>terrainHeight(terrain,x,north)));
    const extrude = (form, bottom, top) => {
      const g = new THREE.ExtrudeGeometry(form, { depth: top - bottom, bevelEnabled: false, steps: 1, curveSegments: 1 });
      g.rotateX(-Math.PI/2);
      g.translate(0, bottom, 0);
      return g;
    };
    if (!building.parts?.length) return extrude(shape, lowest, ground + height);
    // Roof levels measured by lidar, each standing on the one below.
    const vectors = ring => ring.map(([x,north]) => new THREE.Vector2(x, north));
    const pieces = building.parts.map(part => {
      const form = new THREE.Shape(vectors(part.outline));
      form.holes = part.holes.map(hole => new THREE.Path(vectors(hole)));
      return extrude(form, part.base_m > 0 ? ground + part.base_m : lowest, ground + part.top_m);
    });
    const merged = mergeGeometries(pieces);
    pieces.forEach(g => g.dispose());
    return merged;
  }, [building, terrain, heightFallback]);
  if (!geometry) return null;
  return <mesh geometry={geometry} onClick={(e)=>{e.stopPropagation();if(!onDrawPoint)onSelect(building);else if(e.delta<=4)onDrawPoint([e.point.x,-e.point.z]);}} castShadow receiveShadow>
    <meshStandardMaterial color={selected ? '#ec9b54' : building.height_m === null ? '#e5ddce' : '#f5f4ee'} roughness={0.92} onBeforeCompile={addWindows} customProgramCacheKey={windowCacheKey}/>
  </mesh>;
}

// Half-width of the terrain square, so analysis graphics match the ground model.
function terrainRadius(model) {
  return model?.terrain?.status !== 'disabled' && model?.terrain?.radius_m ? model.terrain.radius_m : (model?.location?.radius_m || 500);
}

// Unit vector pointing from the ground toward the sun (scene axes: x=east, y=up, z=-north).
function sunVector(sun) {
  const horizontal = Math.cos(sun.altitude);
  return new THREE.Vector3(Math.sin(sun.azimuth)*horizontal, Math.sin(sun.altitude), -Math.cos(sun.azimuth)*horizontal);
}

// Sun path drawn as a dome whose horizon circle has the same radius as the terrain.
function SunPath({ model, visible, hour, date }) {
  const path = useMemo(() => {
    if (!model?.location) return null;
    const radius = terrainRadius(model);
    const points = [];
    for (let h=3; h<=21; h+=.1) {
      const sun = solarPosition(model.location.lat, h, date, model.location.lon);
      if (sun.altitude > 0) points.push(sunVector(sun).multiplyScalar(radius).toArray());
    }
    const horizon = Array.from({length:129}, (_, i) => { const a=i/128*Math.PI*2; return [Math.sin(a)*radius, 0, -Math.cos(a)*radius]; });
    const current = solarPosition(model.location.lat, hour, date, model.location.lon);
    const marker = current.altitude > 0 ? sunVector(current).multiplyScalar(radius).toArray() : null;
    return {points, horizon, marker, radius};
  }, [model, hour, date]);
  if (!visible || !path) return null;
  return <group position={[0,terrainHeight(model.terrain,0,0),0]}>
    <Line points={path.horizon} color="#f2a33b" lineWidth={1} transparent opacity={.45}/>
    {path.points.length > 1 && <Line points={path.points} color="#f2a33b" lineWidth={2.5} transparent opacity={.85}/>}
    {path.marker && <><Line points={[[0,0,0], path.marker]} color="#f2a33b" lineWidth={1} dashed dashSize={path.radius*.03} gapSize={path.radius*.02}/>
      <mesh position={path.marker}><sphereGeometry args={[path.radius*.02,16,12]}/><meshBasicMaterial color="#ffd35a"/></mesh></>}
  </group>;
}

// A directional light placed at the real sun position. Its shadow camera covers the
// whole terrain, so trees, buildings and the terrain itself cast true shadows.
function SunLight({ model, hour, date, shadows, phase }) {
  const light = useRef();
  const radius = terrainRadius(model);
  const sun = model?.location ? solarPosition(model.location.lat, hour, date, model.location.lon) : null;
  const up = shadows && sun && sun.altitude > 0;
  const groundY = model ? terrainHeight(model.terrain, 0, 0) : 0;
  const position = up ? sunVector(sun).multiplyScalar(radius*3).add(new THREE.Vector3(0, groundY, 0)).toArray() : [250, groundY+450, 150];
  useEffect(() => {
    const l = light.current; if (!l) return;
    l.target.position.set(0, groundY, 0); l.target.updateMatrixWorld();
    const cam = l.shadow.camera, half = radius*1.45; // covers the terrain corners
    cam.left=-half; cam.right=half; cam.top=half; cam.bottom=-half; cam.near=radius*.5; cam.far=radius*6;
    cam.updateProjectionMatrix(); l.shadow.needsUpdate = true;
  }, [radius, groundY, up, shadows, position[0], position[1], position[2]]);
  const dark = phase?.night ?? 0, golden = phase?.golden ?? 0;
  const intensity = (up ? 1.2 + 1.8*Math.sin(sun.altitude) : 2.4) * (1 - dark);
  const sunColor = new THREE.Color('#ffffff').lerp(new THREE.Color('#ffb070'), golden*.8);
  const ambientColor = new THREE.Color('#ffffff').lerp(new THREE.Color('#ffd2a8'), golden*.4).lerp(new THREE.Color('#6f84c4'), dark);
  return <>
    <ambientLight intensity={(shadows ? .75 : 1.4)*(1-dark) + .32*dark} color={ambientColor}/>
    {dark > .02 && <directionalLight position={[-radius*.8, radius*1.6, radius*.5]} intensity={.7*dark} color="#9fb6ff"/>}
    {(!shadows || up) && intensity > .01 && <directionalLight ref={light} position={position} intensity={intensity} color={sunColor} castShadow={shadows}
      shadow-mapSize={[4096,4096]} shadow-bias={-.0002} shadow-normalBias={radius*.0012}/>}
  </>;
}

// ---------- Day / night look ----------
const smoothstep=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};

// How dark it is: night 0 = full day, 1 = full night; golden peaks near sunrise/sunset.
function dayPhase(model, hour, date) {
  if (!model?.location) return {altitude:45, night:0, golden:0, label:'Day'};
  const altitude=solarPosition(model.location.lat,hour,date, model.location.lon).altitude*180/Math.PI;
  const night=smoothstep(4,-9,altitude);
  const golden=Math.max(0,1-Math.abs(altitude-2)/9)*(1-night*.6);
  const label=altitude>10?'Day':altitude>0?'Golden hour':altitude>-6?'Twilight':'Night';
  return {altitude, night, golden, label};
}

const SKY={day:['#6fa3cf','#dbe6e9'], golden:['#4a5f8f','#f4a76a'], night:['#030814','#14213d']};
function skyColors(phase) {
  const mix=(k)=>new THREE.Color(SKY.day[k]).lerp(new THREE.Color(SKY.golden[k]),phase.golden).lerp(new THREE.Color(SKY.night[k]),phase.night);
  return {zenith:mix(0), horizon:mix(1)};
}

// Shared by every building material, so one number switches all windows on.
const NIGHT_UNIFORM={value:0};
const WINDOW_GLSL=`
  if (uNight > 0.01 && abs(vWNormal.y) < 0.35) {
    vec2 h = normalize(vWNormal.xz + 1e-5);
    float along = dot(vWPos.xz, vec2(-h.y, h.x));
    vec2 uv = vec2(along / 3.1, (vWPos.y - uBase) / uFloorH);
    vec2 cell = floor(uv), f = fract(uv);
    float pane = step(.22, f.x) * step(f.x, .78) * step(.28, f.y) * step(f.y, .74);
    float r = fract(sin(dot(cell + floor(h * 37.0), vec2(12.9898, 78.233))) * 43758.5453);
    float lit = step(.42, r);
    vec3 warm = mix(vec3(1.0, .55, .2), vec3(.7, .82, 1.0), step(.88, r));
    totalEmissiveRadiance += warm * pane * lit * uNight * (.45 + .65 * fract(r * 7.13));
  }`;
// Windows on a fixed 3.4 m floor grid, or on a building's own floors when given.
function windowShader(floors={uFloorH:{value:3.4},uBase:{value:0}}) {
  return shader=>{
    shader.uniforms.uFloorH=floors.uFloorH;shader.uniforms.uBase=floors.uBase;
    addWindowsCode(shader);
  };
}
function addWindowsCode(shader) {
  shader.uniforms.uNight=NIGHT_UNIFORM;
  shader.vertexShader=shader.vertexShader
    .replace('#include <common>','#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNormal;')
    .replace('#include <begin_vertex>','#include <begin_vertex>\nvWPos=(modelMatrix*vec4(transformed,1.0)).xyz;\nvWNormal=normalize(mat3(modelMatrix)*objectNormal);');
  shader.fragmentShader=shader.fragmentShader
    .replace('#include <common>','#include <common>\nuniform float uNight;\nuniform float uFloorH;\nuniform float uBase;\nvarying vec3 vWPos;\nvarying vec3 vWNormal;')
    .replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\n'+WINDOW_GLSL);
}
const addWindows=windowShader();
const windowCacheKey=()=>'lit-windows';

// Gradient sky with a sun glow and stars that fade in after dusk. Follows the camera.
function SkyDome({ phase, sunDirection }) {
  const group=useRef();
  const material=useMemo(()=>new THREE.ShaderMaterial({
    side:THREE.BackSide, depthWrite:false, fog:false,
    uniforms:{uZenith:{value:new THREE.Color()},uHorizon:{value:new THREE.Color()},uSun:{value:new THREE.Vector3(0,1,0)},uGlow:{value:0},uGlowColor:{value:new THREE.Color('#ffb36b')}},
    vertexShader:`varying vec3 vDir; void main(){ vDir=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader:`uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSun; uniform float uGlow; uniform vec3 uGlowColor; varying vec3 vDir;
      void main(){ vec3 d=normalize(vDir); float h=clamp(d.y,0.0,1.0);
        vec3 col=mix(uHorizon,uZenith,pow(h,.55));
        if(d.y<0.0) col=mix(uHorizon,uHorizon*.55,clamp(-d.y*4.0,0.0,1.0));
        float s=max(dot(d,normalize(uSun)),0.0);
        col+=uGlowColor*(pow(s,6.0)*.45+pow(s,60.0)*.6)*uGlow;
        gl_FragColor=vec4(col,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }),[]);
  const stars=useMemo(()=>{
    const count=2600, pos=[], col=[];
    for(let i=0;i<count;i++){
      const u=Math.random(), v=Math.random()*.97+.03, theta=u*Math.PI*2, y=Math.pow(v,.8), r=Math.sqrt(1-y*y);
      pos.push(Math.cos(theta)*r*9000,y*9000,Math.sin(theta)*r*9000);
      const c=new THREE.Color().setHSL(.58+Math.random()*.1,.4,.75+Math.random()*.25).multiplyScalar(.6+Math.random()*1.2);
      col.push(c.r,c.g,c.b);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
    return g;
  },[]);
  useEffect(()=>()=>{material.dispose();stars.dispose();},[material,stars]);
  const colors=skyColors(phase);
  material.uniforms.uZenith.value.copy(colors.zenith);material.uniforms.uHorizon.value.copy(colors.horizon);
  material.uniforms.uSun.value.copy(sunDirection);material.uniforms.uGlow.value=Math.max(phase.golden,(1-phase.night)*.25);
  useFrame(({camera})=>group.current?.position.copy(camera.position));
  return <group ref={group}>
    <mesh material={material} frustumCulled={false} renderOrder={-10}><sphereGeometry args={[9500,48,24]}/></mesh>
    {phase.night>.05 && <points geometry={stars} frustumCulled={false} renderOrder={-9}>
      <pointsMaterial vertexColors size={1.8} sizeAttenuation={false} transparent opacity={phase.night} depthWrite={false} fog={false}/>
    </points>}
  </group>;
}

function glowTexture(inner='rgba(255,255,255,1)') {
  const c=document.createElement('canvas');c.width=c.height=128;
  const g=c.getContext('2d'), grad=g.createRadialGradient(64,64,0,64,64,64);
  grad.addColorStop(0,inner);grad.addColorStop(.25,'rgba(255,255,255,.55)');grad.addColorStop(1,'rgba(255,255,255,0)');
  g.fillStyle=grad;g.fillRect(0,0,128,128);
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
}

// Lamps with warm pools of light. Mapped and estimated lamps differ in color.
const LAMP_COLORS={mapped:{head:'#ffd29a',pool:'#ffb060'},estimated:{head:'#9db8ff',pool:'#6f8fe8'}};
function StreetLights({ lamps, terrain, night }) {
  if(!lamps)return null;
  return <group visible={night>.02} name="Street lights">
    {['estimated','mapped'].map(kind=>lamps[kind].length>0&&<LampSet key={kind+lamps[kind].length} lamps={lamps[kind]} colors={LAMP_COLORS[kind]} terrain={terrain} night={night}/>)}
  </group>;
}
function LampSet({ lamps, colors, terrain, night }) {
  const textures=useMemo(()=>({head:glowTexture(),pool:glowTexture('rgba(255,255,255,.9)')}),[]);
  const heads=useMemo(()=>{
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(lamps.flatMap(l=>[l.e,terrainHeight(terrain,l.e,l.n)+l.height,-l.n]),3));
    return g;
  },[lamps,terrain]);
  const pools=useRef();
  useEffect(()=>{
    const m=pools.current; if(!m)return;
    const o=new THREE.Object3D();
    lamps.forEach((l,i)=>{o.position.set(l.e,terrainHeight(terrain,l.e,l.n)+.45,-l.n);o.rotation.set(-Math.PI/2,0,0);o.scale.setScalar(l.pedestrian?.65:1);o.updateMatrix();m.setMatrixAt(i,o.matrix);});
    m.instanceMatrix.needsUpdate=true;m.computeBoundingSphere();
  },[lamps,terrain]);
  useEffect(()=>()=>{heads.dispose();textures.head.dispose();textures.pool.dispose();},[heads,textures]);
  return <>
    <instancedMesh ref={pools} args={[null,null,lamps.length]} frustumCulled={false} renderOrder={3}>
      <circleGeometry args={[11,24]}/>
      <meshBasicMaterial map={textures.pool} color={colors.pool} transparent opacity={.5*night} blending={THREE.AdditiveBlending} depthWrite={false} polygonOffset polygonOffsetFactor={-3} polygonOffsetUnits={-3}/>
    </instancedMesh>
    <points geometry={heads} renderOrder={4}>
      <pointsMaterial map={textures.head} color={colors.head} size={7} sizeAttenuation transparent opacity={night} blending={THREE.AdditiveBlending} depthWrite={false}/>
    </points>
  </>;
}

// Soft glow around windows and lamps at night (only mounted after dark).
function NightBloom({ strength }) {
  const {gl,scene,camera,size}=useThree();
  const composer=useMemo(()=>{
    const target=new THREE.WebGLRenderTarget(1,1,{samples:4,type:THREE.HalfFloatType});
    const c=new EffectComposer(gl,target);
    c.addPass(new RenderPass(scene,camera));
    c.bloom=new UnrealBloomPass(new THREE.Vector2(512,512),strength,.55,.65);
    c.addPass(c.bloom);c.addPass(new OutputPass());
    return c;
  },[gl,scene,camera]);
  useEffect(()=>{composer.setPixelRatio(gl.getPixelRatio());composer.setSize(size.width,size.height);},[composer,gl,size]);
  useEffect(()=>{composer.bloom.strength=strength;},[composer,strength]);
  useEffect(()=>()=>composer.dispose(),[composer]);
  useFrame(()=>composer.render(),1);
  return null;
}

// Warm sequential ramp for the solar heat map: light = little sun, dark red = full sun.
const SOLAR_RAMP=['#fff4d9','#fde3a7','#f9c06f','#f39a42','#e0702a','#b84a1a','#7a2a0c'];

// Clear-sky solar radiation on the ground, shaded by terrain, buildings and trees.
function SolarHeatmap({ map, terrain }) {
  if (!map) return null;
  return <GridOverlay grid={map} terrain={terrain} ramp={SOLAR_RAMP} max={map.scale} alpha={215}/>;
}

// Outline of the area used by the focused analysis.
function FocusOutline({ result, visible, terrain }) {
  const points=useMemo(()=>{
    if(!result)return null;
    const b=result.bounds_m, ring=result.polygon?.length>2?result.polygon:[[b.min_east,b.min_north],[b.max_east,b.min_north],[b.max_east,b.max_north],[b.min_east,b.max_north]];
    return ring.flatMap(([ax,ay],i)=>{const [bx,by]=ring[(i+1)%ring.length],steps=Math.max(1,Math.ceil(Math.hypot(bx-ax,by-ay)/8));return Array.from({length:steps+(i===ring.length-1?1:0)},(_,k)=>{const e=ax+(bx-ax)*k/steps,n=ay+(by-ay)*k/steps;return [e,terrainHeight(terrain,e,n)+1.5,-n];});});
  },[result,terrain]);
  return visible&&points ? <Line points={points} color="#1b4f54" lineWidth={3}/> : null;
}

function AreaDrawingSurface({ terrain, drawing, points, onAddPoint }) {
  const surface = useTerrainGeometry(drawing ? terrain : null);
  const outline = points.map(([east, north]) => [east, terrainHeight(terrain, east, north) + 1, -north]);
  if (!drawing) return null;
  return <group>
    <mesh geometry={surface} onPointerDown={event => { event.stopPropagation(); if (event.button === 0) onAddPoint([Number(event.point.x.toFixed(2)), Number((-event.point.z).toFixed(2))]); }}>
      <meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide}/>
    </mesh>
    {outline.length > 1 && <Line points={[...outline, outline[0]]} color="#ef8e3d" lineWidth={3}/>} 
    {outline.map((point, index) => <mesh key={index} position={point}><sphereGeometry args={[4,12,8]}/><meshBasicMaterial color="#ef8e3d"/></mesh>)}
  </group>;
}

// Invisible ground that takes the click while a pin is being placed on the site itself.
function PinSurface({ terrain, onPick }) {
  const surface=useTerrainGeometry(terrain);
  return <mesh geometry={surface} onClick={e=>{e.stopPropagation();if(e.delta<=4)onPick(e.point);}}><meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide}/></mesh>;
}

// The area for the big sections, with the two cut lines through its middle. It is not the site boundary.
function SectionArea({ at:[e,n], half, terrain }) {
  const lift=list=>list.map(([x,y])=>[x,terrainHeight(terrain,x,y)+1.2,-y]), size=half*.5;
  const line=(a,b)=>Array.from({length:41},(_,i)=>[a[0]+(b[0]-a[0])*i/40,a[1]+(b[1]-a[1])*i/40]);
  const corners=[[e-half,n-half],[e+half,n-half],[e+half,n+half],[e-half,n+half]], lines={A:[[e-half,n],[e+half,n]],B:[[e,n-half],[e,n+half]]};
  return <group>
    <Line points={lift(corners.flatMap((p,i)=>line(p,corners[(i+1)%4])))} color="#c2007a" lineWidth={5} depthTest={false} transparent renderOrder={10}/>
    {Object.entries(lines).map(([name,[a,b]])=><group key={name}><Line points={lift(line(a,b))} color="#c2007a" lineWidth={4} dashed dashSize={half*.08} gapSize={half*.04} depthTest={false} transparent renderOrder={10}/>
      {[[a,name],[b,`${name}′`]].map(([p,text])=><ContourLabel key={text} position={[p[0],terrainHeight(terrain,...p)+size*.2,-p[1]]} text={text} size={size} color="#c2007a"/>)}</group>)}
  </group>;
}

function WindArrows({ radius, visible, direction, terrain }) {
  const arrows = useMemo(() => {
    const count = 5;
    const step = radius * 1.55 / count;
    const angle = direction * Math.PI / 180;
    const vector = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle));
    return Array.from({length:count*count}, (_, index) => {
      const row=Math.floor(index/count), col=index%count;
      const x=-radius*.78+col*step, z=radius*.78-row*step;
      return {position:[x, terrainHeight(terrain,x,-z)+3, z], vector};
    });
  }, [radius, direction, terrain]);
  if (!visible) return null;
  return <group>{arrows.map((arrow,index)=><primitive key={index} object={new THREE.ArrowHelper(arrow.vector, new THREE.Vector3(...arrow.position), radius*.16, '#2b6673', radius*.045, radius*.03)}/>)}</group>;
}

// Sequential blue ramp (light = little runoff, dark = most of the rain runs off).
const RUNOFF_RAMP=['#cce3fd','#9dc8f7','#6aabf1','#338ced','#2370cd','#1757ac','#0e3d7e'];
function rampColor(t, ramp=RUNOFF_RAMP) {
  const x=Math.max(0,Math.min(1,t))*(ramp.length-1), i=Math.min(ramp.length-2,Math.floor(x));
  return new THREE.Color(ramp[i]).lerp(new THREE.Color(ramp[i+1]),x-i);
}

function RunoffMap({ map, terrain, rain }) {
  if (!map) return null;
  return <GridOverlay grid={{n:map.n,radius:map.radius,values:map.depth}} terrain={terrain} ramp={RUNOFF_RAMP} max={rain} alpha={200}/>;
}

// Paints an n x n grid of values onto the terrain as a texture (NaN cells are left clear).
function GridOverlay({ grid: map, terrain, ramp, max, alpha }) {
  const base=useTerrainGeometry(terrain);
  const geometry=useMemo(()=>{
    if(!base||!map)return null;
    const g=base.clone(), p=g.attributes.position, uv=[];
    for(let i=0;i<p.count;i++) uv.push((p.getX(i)+map.radius)/(2*map.radius),(-p.getZ(i)+map.radius)/(2*map.radius));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    return g;
  },[base,map]);
  const texture=useMemo(()=>{
    if(!map)return null;
    const data=new Uint8Array(map.n*map.n*4);
    for(let i=0;i<map.values.length;i++){
      const d=map.values[i];
      if(Number.isNaN(d))continue;
      const c=rampColor(max?d/max:0,ramp).convertLinearToSRGB(); // the texture holds sRGB, like the legend
      data.set([c.r*255,c.g*255,c.b*255,alpha],i*4);
    }
    const t=new THREE.DataTexture(data,map.n,map.n,THREE.RGBAFormat);
    t.colorSpace=THREE.SRGBColorSpace;t.magFilter=THREE.NearestFilter;t.needsUpdate=true;
    return t;
  },[map,max,ramp,alpha]);
  useEffect(()=>()=>{geometry?.dispose();texture?.dispose();},[geometry,texture]);
  if(!geometry||!texture)return null;
  return <mesh geometry={geometry} renderOrder={2}><meshBasicMaterial map={texture} toneMapped={false} transparent depthWrite={false} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2}/></mesh>;
}

// Where the runoff goes: downhill flow lines, thicker where more water collects,
// and labels on the low points that receive the most water.
function FlowPaths({ acc, radius }) {
  const paths=useMemo(()=>{
    if(!acc)return null;
    const {n,radius:r,step,flow,down}=acc, values=Array.from(flow).filter(v=>v>0).sort((a,b)=>a-b);
    if(!values.length)return null;
    const q=f=>values[Math.min(values.length-1,Math.floor(values.length*f))];
    const limits=[q(.93),q(.98),q(.995)], classes=[[],[],[]], sinks=[];
    const at=i=>{const col=i%n,row=Math.floor(i/n);return [-r+col*step,-r+row*step];};
    for(let i=0;i<flow.length;i++){
      if(down[i]<0){ if(flow[i]>=limits[1]) sinks.push(i); continue; }
      const k=flow[i]>=limits[2]?2:flow[i]>=limits[1]?1:flow[i]>=limits[0]?0:-1;
      if(k<0)continue;
      const [ae,an]=at(i),[be,bn]=at(down[i]);
      classes[k].push([ae,acc.h[i]+.8,-an],[be,acc.h[down[i]]+.8,-bn]);
    }
    const top=sinks.sort((a,b)=>flow[b]-flow[a]).slice(0,3).map(i=>{const [e,nn]=at(i);return {position:[e,acc.h[i]+radius*.04,-nn],text:`${ft3(flow[i])} ft³`};});
    return {classes,top};
  },[acc,radius]);
  if(!paths)return null;
  const styles=[['#2370cd',1.2],['#1757ac',2.4],['#0e3d7e',4]];
  return <group>
    {paths.classes.map((pts,k)=>pts.length>1&&<Line key={k} points={pts} segments color={styles[k][0]} lineWidth={styles[k][1]}/>)}
    {paths.top.map((s,i)=><group key={i}>
      <mesh position={[s.position[0],s.position[1]-radius*.04,s.position[2]]}><sphereGeometry args={[radius*.012,16,12]}/><meshBasicMaterial color="#0e3d7e"/></mesh>
      <ContourLabel position={s.position} text={s.text} size={radius*.09} color="#0e3d7e"/>
    </group>)}
  </group>;
}

// Small sidebar charts for the storm runoff results.
function RunoffCharts({ result, rain, showMap, onToggleMap, hasFlow, watershed, showDepth }) {
  const study=result.study, pct=v=>Math.round(v*100);
  const cover=[['Paved and roofed',study.paved_m2,'#5c6b70'],['Ground under trees',study.tree_ground_m2,'#008a17'],['Open ground',study.open_ground_m2,'#f2a600']];
  const site=result.siteBefore&&[['Before',result.siteBefore.volume_m3],['After',result.siteAfter.volume_m3]];
  const siteMax=site?Math.max(...site.map(s=>s[1]),1):1;
  return <div className="runoffViz">
    <div className="vizTitle">Rain vs runoff (study area)</div>
    <div className="hbar" title={`Rain: ${rainIn(rain)} in`}><span>Rain</span><i><em style={{width:'100%',background:'#84b9f3'}}/></i><b>{rainIn(rain)} in</b></div>
    <div className="hbar" title={`Runoff: ${rainIn(study.depth_mm)} in (${pct(study.share_of_rain)}% of rain)`}><span>Runoff</span><i><em style={{width:`${study.share_of_rain*100}%`,background:'#1757ac'}}/></i><b>{rainIn(study.depth_mm)} in</b></div>
    <div className="vizTitle">Ground cover</div>
    <div className="stack">{cover.map(([name,v,color])=>v>0&&<em key={name} title={`${name}: ${pct(v/study.area_m2)}%`} style={{flexGrow:v,background:color}}/>)}</div>
    <div className="vizLegend">{cover.map(([name,v,color])=><span key={name}><i style={{background:color}}/>{name} {pct(v/study.area_m2)}%</span>)}</div>
    {site && <>
      <div className="vizTitle">Project site runoff</div>
      {site.map(([name,v])=><div className="hbar" key={name} title={`${name}: ${ft3(v)} ft³`}><span>{name}</span><i><em style={{width:`${v/siteMax*100}%`,background:name==='Before'?'#84b9f3':'#1757ac'}}/></i><b>{ft3(v)} ft³</b></div>)}
    </>}
    <label className="layer vizToggle"><input type="checkbox" checked={showMap} onChange={onToggleMap}/><span>Show watersheds and runoff on the 3D map</span></label>
    {watershed}
    {showMap && showDepth && <>
      <div className="vizTitle">Runoff depth on the map</div>
      <div className="gradient" style={{background:`linear-gradient(90deg,${RUNOFF_RAMP.join(',')})`}}/>
      <div className="gradientScale"><span>0 in</span><span>{rainIn(rain/2)} in</span><span>{rainIn(rain)} in</span></div>
      {watershed ? null : hasFlow ? <div className="vizLegend"><span><i className="line"/>Flow paths: thicker = more water</span><span><i className="dot"/>Low points, with the volume that drains to them</span></div>
        : <p>Flow paths need detailed terrain; this site has no elevation data.</p>}
    </>}
  </div>;
}

// An explicitly APPROXIMATE façade-depth panel anchored to one OSM footprint edge.
// It is NOT camera-calibrated, true photogrammetry, or metric reconstruction.
function AnchoredFacade({ building, result, terrain, fallbackHeight, reliefMeters, panelRef }) {
  const edge = useMemo(() => {
    if (!building || !result || building.outline.length < 2) return null;
    const pts = building.outline;
    let best = null;
    for (let i=0;i<pts.length;i++) {
      const a=pts[i], b=pts[(i+1)%pts.length];
      const dx=b[0]-a[0], dz=-(b[1]-a[1]);
      const dist=Math.hypot(dx,dz);
      if (!best || dist>best.len) best={a,b,dx,dz,len:dist};
    }
    return best;
  }, [building,result]);
  const geometry=useMemo(()=>{
    if (!result || !edge) return null;
    const {width:w,height:h,depth}=result;
    const positions=[],uvs=[],indices=[];
    const height=building.height_m??fallbackHeight;
    const imageAspect=w/h;
    let panelHeight=Math.min(height*.92, edge.len/imageAspect);
    let panelWidth=panelHeight*imageAspect;
    if(panelWidth>edge.len*.94){
      panelWidth=edge.len*.94;
      panelHeight=panelWidth/imageAspect;
    }
    const bottomMargin=Math.max(.12,height*.04);
    for(let y=0;y<h;y++) for(let x=0;x<w;x++){
      const depthZ=(depth[y*w+x]/255-.5)*reliefMeters;
      positions.push(((x/(w-1))-.5)*panelWidth,bottomMargin+((1-y/(h-1))*panelHeight),depthZ);
      uvs.push(x/(w-1),1-y/(h-1));
    }
    for(let y=0;y<h-1;y++) for(let x=0;x<w-1;x++){
      const k=y*w+x; indices.push(k,k+w,k+1,k+1,k+w,k+w+1);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
    g.setIndex(indices);g.computeVertexNormals();return g;
  },[result,edge,building,fallbackHeight,reliefMeters]);
  const texture=useMemo(()=>{
    if(!result)return null;
    const tex=new THREE.TextureLoader().load(result.image_data_url);
    tex.colorSpace=THREE.SRGBColorSpace;
    return tex;
  },[result]);
  useEffect(()=>()=>{geometry?.dispose();texture?.dispose();},[geometry,texture]);
  if(!geometry||!texture||!edge)return null;
  const midpointX=(edge.a[0]+edge.b[0])/2;
  const midpointZ=-(edge.a[1]+edge.b[1])/2;
  const normalX=-edge.dz/edge.len, normalZ=edge.dx/edge.len;
  const baseY=terrainHeight(terrain,(edge.a[0]+edge.b[0])/2,(edge.a[1]+edge.b[1])/2);
  const height=building.height_m??fallbackHeight;
  const imageAspect=result.width/result.height;
  let panelHeight=Math.min(height*.92, edge.len/imageAspect);
  let panelWidth=panelHeight*imageAspect;
  if(panelWidth>edge.len*.94){panelWidth=edge.len*.94;panelHeight=panelWidth/imageAspect;}
  const bottomMargin=Math.max(.12,height*.04);
  return <mesh ref={panelRef} geometry={geometry}
    position={[midpointX+normalX*.16,baseY+bottomMargin+panelHeight/2,midpointZ+normalZ*.16]}
    rotation={[0,Math.atan2(normalX,normalZ),0]}>
    <meshStandardMaterial map={texture} side={THREE.DoubleSide} roughness={.82} metalness={.02}/>
  </mesh>;
}

function Scene({ model, layers, analysisLayers, runoffViz, solarMapData, solarDate, solarHour, phase, windDirection, unknownHeight, onSelect, selected, sceneRef, facade, panelRef, focusedAnalysis, drawingArea, drawingPoints, onAddAreaPoint, site, design, contours, transport, onSelectRoad, explore, access, lamps, siteTopo, watershed, routes, section }) {
  const radius = model?.location.radius_m || 500;
  const actualWindDirection = model?.wind?.direction_deg ?? windDirection;
  const terrain = model?.terrain;
  const heightAt = useCallback((east,north)=>terrainHeight(terrain,east,north),[terrain]);
  const night = model ? phase.night : 0;
  NIGHT_UNIFORM.value = night;
  const busy = site.drawing||drawingArea||explore.pinMode||!!section;
  const pickPoint = useCallback(p=>explore.onPick({x:p.x,y:p.y,z:p.z}),[explore.onPick]);
  const buttons = useMemo(()=>explore.nav==='pan'?{LEFT:THREE.MOUSE.PAN,MIDDLE:THREE.MOUSE.DOLLY,RIGHT:THREE.MOUSE.ROTATE}:{LEFT:THREE.MOUSE.ROTATE,MIDDLE:THREE.MOUSE.DOLLY,RIGHT:THREE.MOUSE.PAN},[explore.nav]);
  const touches = useMemo(()=>({ONE:explore.nav==='pan'?THREE.TOUCH.PAN:THREE.TOUCH.ROTATE,TWO:THREE.TOUCH.DOLLY_PAN}),[explore.nav]);
  const sunDirection = useMemo(()=>model?.location ? sunVector(solarPosition(model.location.lat, solarHour, solarDate, model.location.lon)) : new THREE.Vector3(0,1,0),[model,solarHour,solarDate]);
  const fogColor = '#'+skyColors(phase).horizon.getHexString();
  return <Canvas shadows camera={{ position: [radius*0.98, radius*0.95, radius*1.22], fov: 50, near: 0.1, far: 15000 }} onPointerMissed={()=>onSelect(null)}>
    <color attach="background" args={['#dbe6e9']}/>
    {model && <>
      <SkyDome phase={phase} sunDirection={sunDirection}/>
      <fog attach="fog" args={[fogColor, radius*1.5, 1e6]} color={fogColor} near={radius*(1.4+3*(1-night))} far={night>.05 ? radius*(4+30*(1-night)) : 1e6}/>
      {layers.roads && <StreetLights lamps={lamps} terrain={model.terrain} night={night}/>}
      {night > .3 && <NightBloom strength={.9*night}/>}
    </>}
    <SunLight model={model} hour={solarHour} date={solarDate} phase={phase} shadows={!!model && analysisLayers.shadows}/>
    <group ref={sceneRef}>
      {model && <>
        <Terrain data={model.terrain} visible={layers.terrain}/>
        {contours && <Contours contours={contours}/>}
        {analysisLayers.solar && <SolarHeatmap map={solarMapData} terrain={model.terrain}/>}
        <FocusOutline terrain={model.terrain} result={focusedAnalysis} visible={analysisLayers.solar}/>
        <AreaDrawingSurface terrain={model.terrain} drawing={drawingArea} points={drawingPoints} onAddPoint={onAddAreaPoint}/>
        <SunPath model={model} visible={analysisLayers.solar} hour={solarHour} date={solarDate}/>
        {analysisLayers.runoff && runoffViz?.map && (!watershed||watershed.mode==='depth') && <RunoffMap map={runoffViz.map} terrain={model.terrain} rain={runoffViz.rain}/>}
        {analysisLayers.runoff && !watershed && <FlowPaths acc={runoffViz?.acc} radius={radius}/>}
        <WindArrows terrain={model.terrain} radius={radius} visible={analysisLayers.wind} direction={actualWindDirection}/>
        {layers.roads && <Roads roads={model.roads} terrain={model.terrain} night={night} onSelect={busy?null:onSelectRoad}/>}
        {layers.buildings && model.buildings.filter(b=>!b.proposed).map((b)=><Building key={b.id} building={b} terrain={model.terrain} heightFallback={unknownHeight} selected={selected?.id===b.id} onSelect={onSelect} onDrawPoint={explore.pinMode?p=>pickPoint({x:p[0],y:terrainHeight(model.terrain,p[0],p[1]),z:-p[1]}):section?section.onPick:site.drawing?site.onAddPoint:null}/>)}
        {design.massing && <Massing {...design.massing} terrain={model.terrain}/>}
        {design.imported && <ImportedDesign {...design.imported} terrain={model.terrain} locked={busy}/>}
        {site.closed && <SiteBoundaryMesh points={site.points} terrain={model.terrain}/>}
        {layers.buildings && facade?.buildingId && model.buildings.filter(b=>String(b.id)===String(facade.buildingId)).map(b=><AnchoredFacade key={'facade-'+b.id} building={b} result={facade.result} terrain={model.terrain} fallbackHeight={unknownHeight} reliefMeters={facade.reliefMeters} panelRef={panelRef}/>)}
      </>}
    </group>
    {model && layers.trees && <Trees trees={model.trees} terrain={model.terrain} heightAt={heightAt}/>}
    {model && contours && <ContourEmphasis contours={contours} radius={radius}/>}
    {model && watershed && <WatershedOverlay {...watershed} radius={radius} heightAt={heightAt} Label={ContourLabel}/>}
    {model && routes && <RoutesOverlay {...routes} radius={radius} heightAt={heightAt}/>}
    {model && siteTopo && <SiteTopography {...siteTopo} heightAt={heightAt} Label={ContourLabel}/>}
    {model && access && <AccessOverlay data={access} radius={radius} heightAt={heightAt} onSelect={busy?null:transport.onSelect} Label={ContourLabel}/>}
    {model && transport.data && <TransportOverlay data={transport.data} layers={transport.layers} radius={radius} heightAt={heightAt} onSelect={busy?null:transport.onSelect} Label={ContourLabel}/>}
    {model && <ProjectSite {...site} terrain={model.terrain}/>}
    {explore.map && <SurroundingMap center={model?.location||START_CENTER} datum={model?.terrain?.datum_min_m??null} hole={model&&layers.terrain?model.terrain.radius_m:0} night={night} onPick={explore.pinMode?pickPoint:null}/>}
    {explore.pinMode && model && <PinSurface terrain={model.terrain} onPick={pickPoint}/>}
    {section && model && <><PinSurface terrain={model.terrain} onPick={p=>section.onPick([p.x,-p.z])}/><SectionArea at={section.at} half={section.half} terrain={model.terrain}/></>}
    {explore.pin && <PinMarker pin={explore.pin} radius={explore.radius}/>}
    <CameraHome radius={radius} trigger={`${model?.location.lat},${model?.location.lon},${explore.home}`}/>
    {!model && !explore.map && <Grid args={[1000,1000]} cellSize={50} sectionSize={100} sectionColor="#a0aeb5" cellColor="#ced6d9" fadeDistance={1800} infiniteGrid/>}
    <OrbitControls makeDefault enablePan screenSpacePanning={false} mouseButtons={buttons} touches={touches} minDistance={20} maxDistance={6000} maxPolarAngle={Math.PI/2-0.02}/>
    <axesHelper args={[30]}/>
  </Canvas>;
}

// Image-to-3D is a 2.5D textured depth mesh, NOT a surveyed or watertight building model.
function ImageMesh({ result, depthScale, meshRef }) {
  const geometry = useMemo(() => {
    if (!result) return null;
    const { width:w, height:h, depth } = result;
    const positions=[],uvs=[],indices=[];
    const aspect=w/h;
    for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const z = (depth[y*w+x]/255 - .5)*depthScale;
      positions.push(((x/(w-1))-.5)*100*aspect, ((.5-y/(h-1))*100), z);
      uvs.push(x/(w-1),1-y/(h-1));
    }
    for(let y=0;y<h-1;y++) for(let x=0;x<w-1;x++) {
      const i=y*w+x;
      indices.push(i,i+w,i+1,i+1,i+w,i+w+1);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
    g.setIndex(indices);g.computeVertexNormals();
    return g;
  },[result,depthScale]);
  const texture=useMemo(()=>{
    if(!result) return null;
    const tex=new THREE.TextureLoader().load(result.image_data_url);
    tex.colorSpace=THREE.SRGBColorSpace;
    return tex;
  },[result]);
  useEffect(()=>()=>{geometry?.dispose();texture?.dispose();},[geometry,texture]);
  if(!geometry || !texture)return null;
  return <mesh ref={meshRef} geometry={geometry} rotation={[-Math.PI/10,0,0]}>
    <meshStandardMaterial map={texture} side={THREE.DoubleSide} roughness={.95} />
  </mesh>;
}
function ImageScene({ result, depthScale, meshRef }) {
  return <Canvas camera={{position:[15,15,155],fov:45,near:.1,far:3000}}>
    <color attach="background" args={['#dbe6e9']}/>
    <ambientLight intensity={2}/><directionalLight position={[30,80,100]} intensity={2}/>
    <ImageMesh result={result} depthScale={depthScale} meshRef={meshRef}/>
    <OrbitControls makeDefault enablePan minDistance={45} maxDistance={500}/>
    <axesHelper args={[15]}/>
  </Canvas>;
}

// Extra data for the current site: fetched when first switched on, and again for each new site.
function useSiteData(path, what, enabled, model, extra=null) {
  const [data,setData]=useState(null), [status,setStatus]=useState({loading:false,error:''}), [attempt,setAttempt]=useState(0);
  useEffect(()=>{setData(null);},[model]);
  const load=!!model&&enabled&&!data;
  useEffect(()=>{
    if(!load){setStatus({loading:false,error:''});return;}
    const abort=new AbortController(), {lat,lon,radius_m}=model.location;
    setStatus({loading:true,error:''});
    (async()=>{
      try{
        const response=await fetch(apiUrl(path),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lat,lon,radius_m,...extra?.(model)}),signal:abort.signal});
        const result=await readApiResponse(response);
        if(!response.ok)throw new Error(typeof result.detail==='string'?result.detail:`HTTP ${response.status}`);
        if(!abort.signal.aborted)setData(result);
      }catch(err){if(!abort.signal.aborted)setStatus({loading:false,error:`${what} failed to load: ${err.message}`});}
    })();
    return()=>abort.abort();
  },[path,what,load,model,attempt,extra]);
  return {data,...status,onRetry:()=>{setData(null);setAttempt(n=>n+1);}};
}

// Water flows around buildings, but through open structures such as stadiums.
const sitePolygon=site=>({polygon:site.polygon});
const solidOutlines=model=>({outlines:model.buildings.filter(b=>!b.open_structure).map(b=>b.outline)});

function App() {
  const [address,setAddress]=useState(DEFAULT_ADDRESS);
  const [viewMode,setViewMode]=useState('massing');
  const [sideTab,setSideTab]=useState('site');
  const [report,setReport]=useState(null);
  const [sourceMode,setSourceMode]=useState('address');
  const [imageResult,setImageResult]=useState(null);
  const [imageMethod,setImageMethod]=useState('relief');
  const [depthScale,setDepthScale]=useState(35);
  const [imageFile,setImageFile]=useState(null);
  const imageMeshRef=useRef();
  const [referenceImage,setReferenceImage]=useState(null);
  const [referenceName,setReferenceName]=useState('');
  const [radius,setRadius]=useState(500);
  const [pinnedSite,setPinnedSite]=useState(null); // {lat,lon,buildingId?,name?} while the site comes from a pin or building, not the address
  const [pin,setPin]=useState(null);
  const [pinMode,setPinMode]=useState(false);
  const [nav,setNav]=useState('orbit');
  const [showMap,setShowMap]=useState(true);
  const [home,setHome]=useState(0);
  const [layers,setLayers]=useState({buildings:true,roads:true,terrain:true,topography:true,trees:true,accessibility:true});
  const [analysisLayers,setAnalysisLayers]=useState({solar:false,wind:false,shadows:false,runoff:false});
  const [solarHour,setSolarHour]=useState(12);
  const [solarDay,setSolarDay]=useState(()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;});
  const [solarMode,setSolarMode]=useState('hour');
  const solarDate=useMemo(()=>{const [y,m,d]=solarDay.split('-').map(Number);return y?new Date(y,m-1,d,12):new Date();},[solarDay]);
  const [windDirection,setWindDirection]=useState(225);
  const [model,setModel]=useState(null);
  const [generatedFor,setGeneratedFor]=useState('');
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [selected,setSelected]=useState(null);
  const [photoFiles,setPhotoFiles]=useState([]);
  const [activePhoto,setActivePhoto]=useState(0);
  const [facadeResult,setFacadeResult]=useState(null);
  const [facadeBuildingId,setFacadeBuildingId]=useState(null);
  const [facadeRelief,setFacadeRelief]=useState(0.35);
  const [facadeMethod,setFacadeMethod]=useState('relief');
  const [analysisResult,setAnalysisResult]=useState(null);
  const [weatherResult,setWeatherResult]=useState(null);
  const [epwFile,setEpwFile]=useState(null);
  const [focusScope,setFocusScope]=useState('all');
  const [focusBuildingIds,setFocusBuildingIds]=useState([]);
  const [focusWidth,setFocusWidth]=useState(100);
  const [focusDepth,setFocusDepth]=useState(100);
  const [focusEast,setFocusEast]=useState(0);
  const [focusNorth,setFocusNorth]=useState(0);
  const [focusedAnalysis,setFocusedAnalysis]=useState(null);
  const [drawingArea,setDrawingArea]=useState(false);
  const [drawingPoints,setDrawingPoints]=useState([]);
  const [transportLayers,setTransportLayers]=useState({stops:false,routes:false,traffic:false,rail:false});
  const [gisSelected,setGisSelected]=useState(null);
  const [roadSelected,setRoadSelected]=useState(null);
  const [routeLayers,setRouteLayers]=useState({walks:true,cars:true});
  const routes=useMemo(()=>model?.roads.length?studyRoutes(model.roads,model.buildings,model.location.radius_m):null,[model]);
  useEffect(()=>{setGisSelected(null);setRoadSelected(null);},[model]);
  const transport=useSiteData('/api/transport','Transportation data',Object.values(transportLayers).some(Boolean),model);
  const climate=useSiteData('/api/solar-climate','Satellite sun data',analysisLayers.solar||!!report,model);
  const lampData=useSiteData('/api/street-lamps','Street lamps',layers.roads,model);
  const access=useSiteData('/api/accessibility','Accessibility data',layers.accessibility,model);
  const [contourChoice,setContourChoice]=useState('auto');
  const elevation=useMemo(()=>elevationRange(model?.terrain),[model]);
  // Offer only intervals that give a readable number of lines on this site.
  const contourOptions=CONTOUR_INTERVALS.filter(i=>elevation&&feet(elevation.relief)/i<=120);
  const autoInterval=contourOptions.find(i=>feet(elevation.relief)/i<=25)??500;
  const contourInterval=contourOptions.includes(Number(contourChoice))?Number(contourChoice):autoInterval;
  const [sitePoints,setSitePoints]=useState([]);
  const [drawingSite,setDrawingSite]=useState(false);
  const [clearSite,setClearSite]=useState({buildings:true,trees:true});
  const panelRef=useRef();
  const siteClosed=!drawingSite && sitePoints.length>=3;
  const siteMetrics=useMemo(()=>polygonMetrics(sitePoints),[sitePoints]);
  // Fine topography inside the project site: 1 ft contours and runoff arrows.
  // Both start switched off, and the elevations load only when something needs them.
  const [siteLayers,setSiteLayers]=useState({contours:false,arrows:false});
  const siteArea=useMemo(()=>model&&siteClosed?{location:model.location,polygon:sitePoints}:null,[model,siteClosed,sitePoints]);
  const siteTopo=useSiteData('/api/site-topography','Site topography',siteLayers.contours||siteLayers.arrows||!!report,siteArea,sitePolygon);
  const siteLines=useMemo(()=>siteTopo.data&&siteClosed?siteContours(siteTopo.data,sitePoints,1):null,[siteTopo.data,siteClosed,sitePoints]);
  const showSiteContours=!!siteLines&&siteLayers.contours;
  const contours=useMemo(()=>layers.topography&&elevation?buildContours(model.terrain,contourInterval,showSiteContours?sitePoints:null):null,[layers.topography,elevation,model,contourInterval,showSiteContours,sitePoints]);
  // Everything inside the project site, whether or not it is currently cleared.
  const siteContents=useMemo(()=>{
    if(!model||!siteClosed)return {buildings:[],trees:[]};
    return {buildings:model.buildings.filter(b=>buildingInSite(b,sitePoints)),trees:(model.trees||[]).filter(t=>pointInPolygon(t.position,sitePoints))};
  },[model,siteClosed,sitePoints]);
  // The model with the project site cleared.
  const clearedModel=useMemo(()=>{
    if(!model)return null;
    const removed=new Set([...(clearSite.buildings?siteContents.buildings:[]),...(clearSite.trees?siteContents.trees:[])]);
    if(!removed.size)return model;
    return {...model,buildings:model.buildings.filter(b=>!removed.has(b)),trees:(model.trees||[]).filter(t=>!removed.has(t))};
  },[model,siteContents,clearSite]);
  const [designMode,setDesignMode]=useState('none');
  const [massing,setMassing]=useState({setback:meters(20),floors:4,floorHeight:meters(11.5)});
  const [importedFile,setImportedFile]=useState(null);
  const [importOptions,setImportOptions]=useState({units:'meters',zUp:false});
  const [placement,setPlacement]=useState({east:0,north:0,rotation:0,elevation:0});
  const massingOutlines=useMemo(()=>designMode==='massing'&&siteClosed?offsetPolygon(sitePoints,-massing.setback):[],[designMode,siteClosed,sitePoints,massing.setback]);
  const footprintArea=massingOutlines.reduce((sum,o)=>sum+polygonMetrics(o).area,0);
  const importedDesign=useMemo(()=>importedFile?prepareImport(importedFile.scene,importOptions.units,importOptions.zUp):null,[importedFile,importOptions]);
  // The proposed design as simple buildings, so every analysis takes it into account.
  const proposedBuildings=useMemo(()=>{
    if(designMode==='massing')return massingOutlines.map((outline,i)=>({id:`proposed-massing-${i+1}`,name:`Proposed massing${massingOutlines.length>1?` ${i+1}`:''}`,outline,height_m:massing.floors*massing.floorHeight,height_source:'proposed_massing',proposed:true}));
    if(designMode==='import'&&importedDesign&&importedDesign.hull.length>=3)return [{id:'proposed-import',name:'Imported design',outline:placeOutline(importedDesign.hull,placement),height_m:Number(importedDesign.size.y.toFixed(2)),height_source:'imported_model_outline',proposed:true}];
    return [];
  },[designMode,massingOutlines,massing.floors,massing.floorHeight,importedDesign,placement]);
  // Proposed buildings go first because the engine adapters use the first 100 buildings.
  const siteModel=useMemo(()=>clearedModel&&proposedBuildings.length?{...clearedModel,buildings:[...proposedBuildings,...clearedModel.buildings]}:clearedModel,[clearedModel,proposedBuildings]);
  const [storm,setStorm]=useState('10');
  const [customRain,setCustomRain]=useState(rainMm(4));
  const [soilChoice,setSoilChoice]=useState('auto');
  const storms=model?.hydrology?.rainfall?.depth_24h_mm;
  const rainDepth=storms&&storm!=='custom'&&storms[storm]?storms[storm]:customRain;
  const mappedSoil=model?.hydrology?.soil?.group_shares;
  const soilShares=useMemo(()=>soilChoice==='auto'?(mappedSoil||{C:1}):{[soilChoice]:1},[soilChoice,mappedSoil]);
  const unmapped=useMemo(()=>model?unmappedPaving(model):null,[model]);
  // Floors, heights and analysis settings do not change the ground, so key on the footprints.
  const proposedFootprints=JSON.stringify(proposedBuildings.map(b=>b.outline));
  const coverAfter=useMemo(()=>model&&clearedModel?{buildings:[...clearedModel.buildings,...JSON.parse(proposedFootprints).map(outline=>({outline}))],roads:model.roads,trees:clearedModel.trees||[],cleared:clearSite.buildings?siteContents.buildings:[]}:null,[model,clearedModel,proposedFootprints,siteContents,clearSite.buildings]);
  const groundCover=useMemo(()=>{
    if(!model||!coverAfter)return null;
    const before={buildings:model.buildings,roads:model.roads,trees:model.trees||[]}, after=coverAfter;
    const r=model.location.radius_m, study={radius:r,area:Math.PI*r*r};
    const site=siteClosed?{polygon:sitePoints,area:siteMetrics.area}:null;
    return {study:landCover(after,unmapped,study),siteBefore:site&&landCover(before,unmapped,site),siteAfter:site&&landCover(after,unmapped,site)};
  },[model,coverAfter,unmapped,siteClosed,sitePoints,siteMetrics]);
  const runoffResult=useMemo(()=>groundCover&&Object.fromEntries(Object.entries(groundCover).map(([k,c])=>[k,c&&{...c,...runoff(c,soilShares,rainDepth)}])),[groundCover,soilShares,rainDepth]);
  const showRunoff=analysisLayers.runoff;
  const [runoffMode,setRunoffMode]=useState('watersheds');
  const watershed=useSiteData('/api/watershed','Watersheds',showRunoff||!!report,model,solidOutlines);
  const drainage=useMemo(()=>watershed.data?prepareDrainage(watershed.data):null,[watershed.data]);
  const runoffGrid=useMemo(()=>(showRunoff||report)&&coverAfter?runoffMap(coverAfter,unmapped,soilShares,rainDepth,model.location.radius_m):null,[showRunoff||!!report,coverAfter,unmapped,soilShares,rainDepth,model]);
  const flow=useMemo(()=>{const a=runoffGrid&&flowAccumulation(model.terrain,runoffGrid);return a&&{...a,h:model.terrain.elevations_m};},[runoffGrid,model]);
  const siteRunoff=useMemo(()=>siteLines&&coverAfter?runoffArrows(siteTopo.data,sitePoints,siteMetrics.area,coverAfter.buildings.map(b=>b.outline)):null,[siteLines,siteTopo.data,sitePoints,siteMetrics,coverAfter]);
  const siteTopoView=useMemo(()=>siteLines?{lines:siteLayers.contours?siteLines:null,runoff:siteLayers.arrows?siteRunoff:null,size:Math.sqrt(siteMetrics.area)}:null,[siteLines,siteRunoff,siteLayers,siteMetrics]);
  const watersheds=useMemo(()=>drainage&&runoffGrid?studyWatersheds(drainage,runoffGrid,model.location.radius_m):null,[drainage,runoffGrid,model]);
  const siteWater=useMemo(()=>drainage&&runoffGrid&&siteClosed?siteDrainage(drainage,runoffGrid,sitePoints,model.location.radius_m):null,[drainage,runoffGrid,siteClosed,sitePoints,model]);
  const streamLines=useMemo(()=>drainage?drainageLines(drainage,model.location.radius_m):null,[drainage,model]);
  const waterMode=runoffMode==='site'&&!siteWater?'watersheds':runoffMode;
  const watershedView=useMemo(()=>showRunoff&&watersheds?{mode:waterMode,study:watersheds,site:siteWater,lines:streamLines,county:watershed.data.official.county,drainage}:null,[showRunoff,watersheds,waterMode,siteWater,streamLines,watershed.data,drainage]);
  const treesNow=siteModel?.trees?.length??0;
  // A building the site was centered on is the default target of the focused analysis.
  const centerId=pinnedSite?.buildingId;
  // Results computed for a different set of buildings would be misleading.
  useEffect(()=>{setAnalysisResult(null);setFocusedAnalysis(null);setFocusBuildingIds(siteModel?.buildings.some(b=>b.id===centerId)?[centerId]:[]);},[siteModel,centerId]);

  const [unknownHeight,setUnknownHeight]=useState(meters(33));
  const phase=useMemo(()=>dayPhase(model,solarHour,solarDate),[model,solarHour,solarDate]);
  const sunUp=phase.altitude>0;
  const mapHour=solarMode==='hour'?solarHour:0; // the whole-day map does not depend on the hour
  const [skyChoice,setSkyChoice]=useState('typical');
  // Sunlight from the user's EPW file. A station far away is offered but not chosen automatically.
  const [epwSun,setEpwSun]=useState(null);
  const epwName=weatherResult?.filename, siteLat=model?.location.lat, siteLon=model?.location.lon;
  useEffect(()=>{
    setEpwSun(null);setSkyChoice(old=>old==='epw'?'typical':old);
    if(!epwName||siteLat==null)return;
    let current=true;
    (async()=>{
      try{
        const response=await fetch(apiUrl('/api/weather/solar'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filename:epwName,lat:siteLat,lon:siteLon})});
        const data=await readApiResponse(response);
        if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:`HTTP ${response.status}`);
        if(!current)return;
        setEpwSun({...data,far:data.distance_km>EPW_FAR_KM});if(data.distance_km<=EPW_FAR_KM)setSkyChoice('epw');
      }catch(err){if(current)setEpwSun({error:err.message});}
    })();
    return()=>{current=false;};
  },[weatherResult,epwName,siteLat,siteLon]);
  const nasa=climate.data?.status==='available'?climate.data:null, epw=epwSun?.beam?epwSun:null;
  const solarClimate=useMemo(()=>nasa||epw?{...nasa,...(epw&&{epw})}:null,[nasa,epw]);
  const climateReady=!!(climate.data||climate.error), sky=solarClimate?.[skyChoice]?skyChoice:nasa?'typical':'clear';
  const solarInput=useMemo(()=>siteModel&&{terrain:siteModel.terrain,buildings:siteModel.buildings,trees:layers.trees&&siteModel.trees||NO_TREES,unknownHeight,radius:siteModel.location.radius_m,latitude:siteModel.location.lat,longitude:siteModel.location.lon,climate:solarClimate,sky},[siteModel,layers.trees,unknownHeight,solarClimate,sky]);
  // The yearly map adds up 144 hours, so it uses larger cells.
  const solarMapData=useMemo(()=>analysisLayers.solar&&climateReady&&solarInput&&sourceMode==='address'&&(solarMode!=='hour'||sunUp)?solarMap({...solarInput,hour:mapHour,date:solarDate,mode:solarMode,n:solarMode==='year'?160:250}):null,[analysisLayers.solar,climateReady,solarInput,sourceMode,mapHour,sunUp,solarDate,solarMode]);
  // Nothing is drawn until the lamp data arrives, so estimates never pose as final.
  const lamps=useMemo(()=>model&&(lampData.data||lampData.error)?placeLamps(model.roads,lampData.data?.lamps):null,[model,lampData.data,lampData.error]);
  const focusedSolar=useMemo(()=>solarMapData&&focusedAnalysis?averageWithin(solarMapData,focusedAnalysis.bounds_m,focusedAnalysis.polygon):null,[solarMapData,focusedAnalysis]);
  const [playing,setPlaying]=useState(false);
  useEffect(()=>{if(!playing)return;const id=setInterval(()=>setSolarHour(h=>(h+.25)%24),140);return()=>clearInterval(id);},[playing]);
  const times=model?.location?sunTimes(model.location.lat,solarDate, model.location.lon):null;
  const sceneRef=useRef();
  const isUMD = ['university of maryland college park','university of maryland','umd college park','umd'].includes(address.toLowerCase().replace(/,/g,' ').replace(/\s+/g,' ').trim());

  function selectImage(e) {
    const file=e.target.files?.[0];
    if (referenceImage) URL.revokeObjectURL(referenceImage);
    if (!file) {setReferenceImage(null); setReferenceName('');setImageFile(null);return;}
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 8*1024*1024) {setError('Choose a JPG, PNG or WebP image under 8 MB.');return;}
    setReferenceImage(URL.createObjectURL(file)); setReferenceName(file.name);setImageFile(file);setImageResult(null);
  }
  function selectPhotos(e){
    const files=Array.from(e.target.files||[]);
    if(files.length>8){setError('Choose up to 8 images.');return;}
    if(files.some(f=>!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size>8*1024*1024)){
      setError('Each photograph must be a JPG, PNG or WebP under 8 MB.');return;
    }
    setPhotoFiles(files);setActivePhoto(0);setFacadeResult(null);setError('');
  }
  function analyzePhoto(){setError('Site analysis is available in the Site analysis panel above.');}
  async function attachFacade(e){
    e.preventDefault();setError('');
    if(!model){setError('Generate the address-based site model first.');return;}
    if(!selected){setError('Click the target building in the 3D scene first.');return;}
    if(!photoFiles.length){setError('Upload your own building photographs first.');return;}
    setLoading(true);
    try{
      const file=photoFiles[activePhoto];
      const upload=await uploadableImage(file);
      const response=await fetch(apiUrl(`/api/image-to-3d?method=${facadeMethod}`),{method:'POST',headers:{'Content-Type':upload.type},body:upload});
      const data=await readApiResponse(response);
      if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:`HTTP ${response.status}`);
      setFacadeResult(data);setFacadeBuildingId(selected.id);setViewMode('massing');
    }catch(err){setError(err.message||'Façade processing failed');}
    finally{setLoading(false);}
  }
  const mapCenter=model?.location||START_CENTER;
  const placePin=useCallback(point=>{
    const [lat,lon]=localProjection(mapCenter.lat,mapCenter.lon).toLatLon(point.x,-point.z);
    setPin({point,lat:Number(lat.toFixed(6)),lon:Number(lon.toFixed(6))});
  },[mapCenter.lat,mapCenter.lon]);
  function togglePinMode(){
    if(!pinMode){setSection(null);if(drawingSite)clearSiteBoundary();setDrawingArea(false);setSelected(null);setGisSelected(null);setRoadSelected(null);setShowMap(true);}
    setPinMode(on=>!on);
  }
  function removePin(){setPin(null);setPinMode(false);}
  function startSite(){removePin();setSection(null);setSitePoints([]);setDrawingSite(true);setDrawingArea(false);setSelected(null);setError('');}
  function addSitePoint([east,north]){
    const point=[Number(east.toFixed(2)),Number(north.toFixed(2))];
    // Ignore the second half of an accidental double-click.
    setSitePoints(old=>old.length&&Math.hypot(old.at(-1)[0]-point[0],old.at(-1)[1]-point[1])<.5?old:[...old,point]);
  }
  function finishSite(){
    if(sitePoints.length<3)return;
    if(selfIntersects(sitePoints)){setError('The site boundary crosses itself. Undo the last points and try again.');return;}
    setError('');setDrawingSite(false);
  }
  function clearSiteBoundary(){setSitePoints([]);setDrawingSite(false);setError('');}
  function siteCenter(){
    if(!siteClosed)return {east:0,north:0};
    const centroid=polygonCentroid(sitePoints);
    const [east,north]=pointInPolygon(centroid,sitePoints)?centroid:deepestPoint(sitePoints);
    return {east:Number(east.toFixed(2)),north:Number(north.toFixed(2))};
  }
  // Put an uploaded model in the middle of the site whenever the boundary is
  // finished or redrawn, including when the model was uploaded first.
  useEffect(()=>{if(siteClosed&&importedFile)setPlacement(old=>({...old,...siteCenter()}));},[siteClosed,sitePoints]);
  async function importDesign(e){
    const input=e.target, file=input.files?.[0];
    if(!file)return;
    setError('');
    try{
      if(!/\.glb$/i.test(file.name))throw new Error('choose a .glb file (binary glTF).');
      if(file.size>100*1024*1024)throw new Error('the model must be smaller than 100 MB.');
      if(await file.slice(0,4).text()!=='glTF')throw new Error('this is not a valid GLB file. Export it again as binary glTF (.glb).');
      const gltf=await new GLTFLoader().parseAsync(await file.arrayBuffer(),'');
      if(!prepareImport(gltf.scene,'meters',false))throw new Error('this file contains no mesh geometry.');
      setImportedFile({name:file.name,scene:gltf.scene});
      setImportOptions({units:'meters',zUp:false});
      setPlacement({...siteCenter(),rotation:0,elevation:0});
    }catch(err){
      const compressed=/draco|meshopt|ktx2/i.test(err.message||'');
      setError('Model import failed: '+(compressed?'the file uses compression. Export it again with compression turned off.':err.message||'unreadable file'));
    }finally{input.value='';}
  }
  const toggle=(name)=>setLayers(old=>({...old,[name]:!old[name]}));
  const toggleAnalysis=(name)=>setAnalysisLayers(old=>({...old,[name]:!old[name]}));
  // Rebuilds the site with the selected building in the middle.
  function centerOnBuilding(building){generate(null,{lat:building.lat,lon:building.lon,buildingId:building.id,name:building.name});}
  async function generate(event, place=pinnedSite) {
    event?.preventDefault(); setLoading(true);setError('');setSelected(null);setFacadeBuildingId(null);setFacadeResult(null);
    try {
      const response=await fetch(apiUrl('/api/generate'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...(place?{lat:place.lat,lon:place.lon}:{address}),radius_m:radius, ...layers})});
      const data=await readApiResponse(response);
      if(!response.ok) throw new Error(typeof data.detail==='string'?data.detail:`HTTP ${response.status}`);
      // Keep the boundary when the same place is regenerated; it is relative to the site center.
      if(data.location.lat!==model?.location.lat||data.location.lon!==model?.location.lon){clearSiteBoundary();setPlacement(old=>({...old,east:0,north:0}));}
      if(place?.name){const near=data.location.address.replace(/^Near /,'');data.location.address=near.startsWith(place.name)?near:`${place.name} · ${near}`;}
      if(place)setAddress(data.location.address);
      setSelected(place?.buildingId!=null&&data.buildings.find(b=>b.id===place.buildingId)||null);
      if(place?.buildingId!=null)setFocusScope('buildings');
      setPinnedSite(place); removePin();
      setModel(data); setGeneratedFor(address); setAnalysisResult(null); setFocusedAnalysis(null); setFocusBuildingIds([]);
      setWeatherResult(null);
      if (data.wind?.status === 'available') setWindDirection(data.wind.direction_deg);
    } catch (err) {setError(err.message || 'Unable to load site');}
    finally {setLoading(false);}
  }
  async function runValidatedAnalysis() {
    if (!model) { setError('Generate the address-based site model first.'); return; }
    setLoading(true); setError('');
    try {
      const response = await fetch(apiUrl('/api/simulate'), {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model:siteModel, weather_file:weatherResult?.filename || null, run_energyplus:true, run_radiance:true, solar_hour:Math.max(6,Math.min(18,Math.round(solarHour)))})});
      const data = await readApiResponse(response);
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${response.status}`);
      setAnalysisResult(data);
    } catch (e) { setError(e.message || 'Validated simulation failed'); }
    finally { setLoading(false); }
  }
  async function downloadWeather() {
    if (!model) { setError('Generate the address-based site model first.'); return; }
    setLoading(true); setError('');
    try {
      const response = await fetch(apiUrl('/api/weather/download'), {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({latitude:model.location.lat, longitude:model.location.lon, label:model.location.address})});
      const data = await readApiResponse(response);
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${response.status}`);
      setWeatherResult(data);
    } catch (e) { setError(e.message || 'EPW download failed'); }
    finally { setLoading(false); }
  }
  function openWeatherMap() {
    window.open('https://www.ladybug.tools/epwmap/', '_blank', 'noopener,noreferrer');
  }
  async function uploadWeather() {
    if (!epwFile) { setError('Choose the .epw file you downloaded from EPWMap first.'); return; }
    if (import.meta.env.PROD && epwFile.size > HOSTED_UPLOAD_LIMIT) { setError('This EPW file is larger than the 4.5 MB the hosted version accepts. Use a smaller EPW (most are 1–2 MB) or run the app locally.'); return; }
    setLoading(true); setError('');
    try {
      const response = await fetch(apiUrl(`/api/weather/upload?filename=${encodeURIComponent(epwFile.name)}`), {method:'PUT', headers:{'Content-Type':'application/octet-stream'}, body:epwFile});
      const data = await readApiResponse(response);
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${response.status}`);
      setWeatherResult(data);
    } catch (e) { setError(e.message || 'EPW upload failed'); }
    finally { setLoading(false); }
  }
  async function runFocusedAnalysis() {
    if (!model) { setError('Generate the address-based site model first.'); return; }
    setLoading(true); setError('');
    try {
      const response = await fetch(apiUrl('/api/analyze-focused'), {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model:siteModel, scope:focusScope, building_ids:focusBuildingIds, center_east_m:Number(focusEast), center_north_m:Number(focusNorth), width_m:Number(focusWidth), depth_m:Number(focusDepth), polygon:drawingPoints})});
      const data = await readApiResponse(response);
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${response.status}`);
      setFocusedAnalysis(data);
    } catch (e) { setError(e.message || 'Focused analysis failed'); }
    finally { setLoading(false); }
  }
  async function generateImage(event) {
    event.preventDefault();setError('');
    if(!imageFile){setError('Choose a JPG, PNG or WebP image first.');return;}
    setLoading(true);
    try {
      const upload=await uploadableImage(imageFile);
      const response=await fetch(apiUrl(`/api/image-to-3d?method=${imageMethod}`),{
        method:'POST',headers:{'Content-Type':upload.type},body:upload
      });
      const data=await readApiResponse(response);
      if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:`HTTP ${response.status}`);
      setImageResult(data);setViewMode('image');
    } catch(e){setError(e.message||'Image conversion failed');}
    finally{setLoading(false);}
  }
  async function exportImageGLB() {
    if(!imageMeshRef.current || !imageResult)return;
    try {
      const exporter=new GLTFExporter();
      const output=await exporter.parseAsync(imageMeshRef.current,{binary:true,onlyVisible:true});
      const url=URL.createObjectURL(new Blob([output],{type:'model/gltf-binary'}));
      const a=document.createElement('a');a.href=url;a.download='site2model-image-relief.glb';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),3000);
    } catch(e){setError('Image GLB export failed: '+e.message);}
  }
  async function exportGLB() {
    if (!sceneRef.current || !model) return;
    const exporter=new GLTFExporter();
    try {
      const data=await exporter.parseAsync([sceneRef.current,...(layers.trees&&siteModel.trees?.length?[treesForExport(siteModel.trees,(e,n)=>terrainHeight(siteModel.terrain,e,n))]:[])],{binary:true,onlyVisible:true});
      const url=URL.createObjectURL(new Blob([data],{type:'model/gltf-binary'}));
      const a=document.createElement('a');a.href=url;a.download='site2model-umd.glb';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch (e) {setError('GLB export failed: '+e.message);}
  }
  // Read by the site analysis tab, to know whether this tab still holds a site.
  useEffect(()=>{window.site2modelReady=!!model;},[model]);
  // ?from=<id>: the 3D tab was closed or refreshed, so its site is brought back from the saved copy.
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get('from');
    if(!id)return;
    setLoading(true);
    loadSite(id).then(saved=>{
      if(!saved){setError('This site is no longer saved. Generate it again.');return;}
      const {setup,model:data,points}=saved, {lat,lon,address:place,radius_m}=data.location;
      window.name=saved.home||window.name;
      setAddress(setup?.address||place);setPinnedSite(setup?.pinnedSite||{lat,lon});setRadius(setup?.radius||radius_m);
      if(setup){setClearSite(setup.clearSite);setMassing(setup.massing);setDesignMode(setup.designMode);}
      setStorm(saved.stormKey);if(saved.stormKey==='custom'||!data.hydrology?.rainfall?.depth_24h_mm)setCustomRain(saved.rainDepth);
      setUnknownHeight(saved.unknownHeight);setModel(data);setGeneratedFor(setup?.address||place);setSitePoints(points);
      if(data.wind?.status==='available')setWindDirection(data.wind.direction_deg);
      window.history.replaceState(null,'',window.location.pathname);
    }).catch(()=>setError('The saved site could not be opened. Generate it again.')).finally(()=>setLoading(false));
  },[]);
  // The big sections have their own area: one click and a size, apart from the site boundary.
  const [section,setSection]=useState(null);
  useEffect(()=>{setSection(null);},[model]);
  const studyRadius=model?.location.radius_m||500, sectionLimit=Math.min(200,studyRadius);
  const keepInside=(at,half)=>({at:at.map(v=>Number(Math.max(half-studyRadius,Math.min(studyRadius-half,v)).toFixed(2))),half});
  function toggleSection() {
    if(section){setSection(null);return;}
    if(drawingSite)clearSiteBoundary();
    removePin();setDrawingArea(false);setSelected(null);setGisSelected(null);setRoadSelected(null);setError('');
    const {east,north}=siteCenter();
    setSection(keepInside([east,north],Math.min(110,sectionLimit)));
  }
  function moveSection(at) {setSection(old=>old&&keepInside(at,old.half));}
  function openStudyTab(data) {
    const id=`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
    const tab=window.open(`${window.location.pathname}?site=${id}`,'_blank'); // must follow the click directly, or browsers block it
    if(!tab){setError('Your browser blocked the new tab. Allow pop-ups for this page and try again.');return;}
    setError('');
    window.name=window.name||`site2model-${id}`; // lets the new tab find its way back here
    saveSite({id,home:window.name,setup:{address,pinnedSite,radius,clearSite,massing,designMode:designMode==='massing'?'massing':'none'},model,siteModel,points:siteClosed?sitePoints:[],rainDepth,stormKey:storm,unknownHeight,...data})
      .catch(err=>{tab.close();setError(`The page could not be opened in a new tab: ${err?.message||'browser storage is not available'}`);});
  }
  const openSiteStudy=()=>openStudyTab({coverAfter,metrics:siteMetrics,soilShares,climate:solarClimate,sky,year:solarDate.getFullYear(),solidOutlines:solidOutlines(model)});
  const openSections=()=>openStudyTab({sectionArea:{at:section.at,half:section.half}});
  function exportSiteDXF() {
    const url=URL.createObjectURL(new Blob([siteDxf(siteLines,siteRunoff,siteTopo.data,sitePoints)],{type:'application/dxf'}));
    const a=document.createElement('a');a.href=url;a.download='site2model-site-topography.dxf';a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportJSON() {
    if (!model) return;
    const blob=new Blob([JSON.stringify({...model,viewer_unknown_building_height_m:Number(unknownHeight.toFixed(4)),contour_interval_ft:contours?contourInterval:null,contour_interval_m:contours?Number(meters(contourInterval).toFixed(4)):null,transportation:transport.data,accessibility:access.data,storm_runoff:runoffResult?{method:'USDA NRCS Curve Number (TR-55), area-weighted runoff; event volume only',rainfall_24h_mm:rainDepth,return_period_years:storms&&storms[storm]?Number(storm):null,soil_group_shares:soilShares,study_area:runoffResult.study,project_site_before:runoffResult.siteBefore,project_site_after:runoffResult.siteAfter}:null,watersheds:watersheds?{areas:watersheds.sheds.map(({name,area_m2,volume_m3,outlet})=>({name,area_m2:Math.round(area_m2),runoff_m3:Math.round(volume_m3),outlet_m:outlet})),site_uphill_m2:siteWater?Math.round(siteWater.incoming_m2):null,notes:'Surface drainage from lidar ground; storm drains not included'}:null,project_site: siteClosed ? {outline:sitePoints,area_m2:Number(siteMetrics.area.toFixed(1)),perimeter_m:Number(siteMetrics.perimeter.toFixed(1)),cleared_building_ids:clearSite.buildings?siteContents.buildings.map(b=>b.id):[],cleared_tree_ids:clearSite.trees?siteContents.trees.map(t=>t.id):[],notes:'Outline is [east, north] in meters from the local origin, drawn by the user; not a legal parcel boundary'} : null,proposed_design: designMode==='massing'&&massingOutlines.length ? {type:'massing',outlines:massingOutlines,setback_m:Number(massing.setback.toFixed(4)),floors:massing.floors,floor_height_m:Number(massing.floorHeight.toFixed(4)),height_m:Number((massing.floors*massing.floorHeight).toFixed(2)),footprint_area_m2:Number(footprintArea.toFixed(1)),total_floor_area_m2:Number((footprintArea*massing.floors).toFixed(1))} : designMode==='import'&&importedDesign ? {type:'imported_model',filename:importedFile.name,units:importOptions.units,z_up:importOptions.zUp,east_m:placement.east,north_m:placement.north,rotation_deg_counterclockwise:placement.rotation,elevation_offset_m:placement.elevation,height_m:Number(importedDesign.size.y.toFixed(2)),analysis_outline:proposedBuildings[0]?.outline||null,notes:'Analyses use the outer outline extruded to full height, not the detailed mesh'} : null,attached_facade: facadeResult ? {building_id:facadeBuildingId,photo_filename:photoFiles[activePhoto]?.name||null,method:facadeResult.method_label,visual_relief_strength:facadeRelief,geometrically_calibrated:false,notes:'Unregistered photograph; longest OSM footprint edge; visual 2.5D approximation only'} : null},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob); const a=document.createElement('a');a.href=url;a.download='site2model-geodata.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const unknownCount=model?.buildings.filter(b=>b.height_m===null).length ?? 0;
  return <div className="app">
    {report && model && groundCover && <ReportPage initialTab={report} onClose={()=>setReport(null)} routes={routes} onDrawSite={()=>{setReport(null);setSideTab('site');startSite();}} watershed={watershed} watersheds={watersheds} siteWater={siteWater} drainage={drainage} siteTopo={siteTopo} siteLines={siteLines} siteRunoff={siteRunoff} model={model} siteModel={siteModel} groundCover={groundCover} soilShares={soilShares} mappedSoil={mappedSoil} storms={storms} stormKey={storm} rainDepth={rainDepth} coverAfter={coverAfter} unmapped={unmapped} sitePoints={sitePoints} siteClosed={siteClosed} siteMetrics={siteMetrics} unknownHeight={unknownHeight} includeTrees={layers.trees} solarDate={solarDate} solarHour={solarHour} solarInput={solarInput} elevation={elevation}
      design={designMode==='massing'&&massingOutlines.length?{value:`${massing.floors} floors · ${ft(massing.floors*massing.floorHeight)} ft`,note:`FAR ${(footprintArea*massing.floors/siteMetrics.area).toFixed(2)} · ${ft2(footprintArea*massing.floors)} ft² floor area`}:designMode==='import'&&importedDesign?{value:importedFile.name,note:`${ft(importedDesign.size.x,0)} × ${ft(importedDesign.size.z,0)} × ${ft(importedDesign.size.y,0)} ft`}:null}/>}
    <aside className="sidebar">
      <div className="brand"><span className="brandIcon">▧</span><div><strong>Site2Model <em>AI</em></strong><small>ARCHITECTURAL CONTEXT GENERATOR</small></div></div>
      {sourceMode==='address' && <nav className="sideTabs" role="tablist">{[['site','1','Site'],['design','2','Design'],['analysis','3','Analysis']].map(([k,n,label])=><button key={k} type="button" role="tab" aria-selected={sideTab===k} className={sideTab===k?'on':''} disabled={k!=='site'&&!model} title={k!=='site'&&!model?'Generate a 3D site first':''} onClick={()=>setSideTab(k)}><i>{n}</i>{label}</button>)}</nav>}
      {sourceMode==='address' ? <form onSubmit={generate}>{(sideTab==='site'||!model) && <>
        <label htmlFor="address">SITE ADDRESS</label><input id="address" value={address} onChange={e=>{setAddress(e.target.value);setPinnedSite(null);}} placeholder="Address or landmark" required/>
        <label htmlFor="radius">STUDY RADIUS</label><select id="radius" value={radius} onChange={e=>setRadius(Number(e.target.value))}>{[...new Set([250,500,1000,radius])].sort((a,b)=>a-b).map(r=><option key={r} value={r}>{radiusFt(r)} ft</option>)}</select>
        <label>MODEL LAYERS</label><div className="layerList">{Object.entries(layers).map(([name,enabled])=><label className="layer" key={name}><input type="checkbox" checked={enabled} onChange={()=>toggle(name)}/><span>{name[0].toUpperCase()+name.slice(1)}</span></label>)}</div>
        {model && layers.accessibility && <AccessSummary {...access}/>}
        {model && layers.topography && (elevation ? <><label htmlFor="contourInterval">CONTOUR INTERVAL</label><select id="contourInterval" value={contourOptions.includes(Number(contourChoice))?contourChoice:'auto'} onChange={e=>setContourChoice(e.target.value)}><option value="auto">Automatic ({autoInterval} ft)</option>{contourOptions.map(i=><option key={i} value={i}>{i} ft</option>)}</select></> : <p className="dataNote">No elevation data for this model. Keep Topography checked and generate the site again.</p>)}
        {model && <section className="siteAnalysisPanel">
          <h3>Project site</h3>
          <p>Draw a boundary around the area where your building design will go.</p>
          {drawingSite ? <div className="focusFields">
            <button type="button" className="secondary drawButton" onClick={finishSite} disabled={sitePoints.length<3}>Finish boundary</button>
            <button type="button" className="secondary" onClick={()=>setSitePoints(old=>old.slice(0,-1))} disabled={!sitePoints.length}>Undo point</button>
            <button type="button" className="secondary" onClick={clearSiteBoundary}>Cancel</button>
            <span className="dataNote">{sitePoints.length<3 ? `Click the corners of your site in the 3D view (${sitePoints.length} of at least 3).` : `${sitePoints.length} corners. Click the white first corner or “Finish boundary” to close it.`}</span>
          </div> : <div className="focusFields">
            <button type="button" className="secondary drawButton" onClick={startSite}>{siteClosed?'Redraw site boundary':'Draw site boundary'}</button>
            {siteClosed && <button type="button" className="secondary" onClick={clearSiteBoundary}>Remove boundary</button>}
          </div>}
          {siteClosed && <>
            <div className="analysisCard"><div><span>Site area</span><b>{ft2(siteMetrics.area)} ft² ({acres(siteMetrics.area).toFixed(2)} ac)</b></div><div><span>Perimeter</span><b>{ft(siteMetrics.perimeter,0)} ft</b></div></div>
            <div className="layerList">{['buildings','trees'].map(name=><label className="layer" key={name}><input type="checkbox" checked={clearSite[name]} onChange={()=>setClearSite(old=>({...old,[name]:!old[name]}))}/><span>Clear existing {name} ({siteContents[name].length})</span></label>)}</div>
            <button type="button" className="reportLink" onClick={()=>openSiteStudy()}>Open site analysis in a new tab ↗</button>
            <h3>Show on the 3D model</h3>
            <div className="layerList">{[['contours','1 ft site topography'],['arrows','Runoff direction arrows']].map(([k,label])=><label className="layer" key={k}><input type="checkbox" checked={siteLayers[k]} onChange={()=>setSiteLayers(old=>({...old,[k]:!old[k]}))}/><span>{label}</span></label>)}</div>
            {siteTopo.loading && <p className="dataNote">Loading detailed ground elevations…</p>}
            {siteTopo.error && <><p className="dataNote">{siteTopo.error}</p><button type="button" className="secondary" onClick={siteTopo.onRetry}>Try again</button></>}
            {siteLines && siteRunoff && (siteLayers.contours||siteLayers.arrows) && <>
              <div className="analysisCard">{siteLines.length>0 && <div><span>Contour range</span><b>{siteLines[0].feet} to {siteLines.at(-1).feet} ft</b></div>}<div><span>Source</span><b>{siteTopo.data.measured?`USGS lidar, ${siteTopo.data.year}`:'Estimated'}</b></div></div>
              <p className="dataNote">{siteTopo.data.note} Arrows point straight downhill{siteRunoff.flat>0?`; ${siteRunoff.flat} nearly flat spots (under 0.5%) have none`:''}. Storm drains and curbs are not included.</p>
              <button type="button" className="secondary" onClick={exportSiteDXF}>Export site topography for Rhino (.dxf)</button>
            </>}
          </>}
        </section>}
        {routes && <RoutesPanel routes={routes} layers={routeLayers} onToggle={name=>setRouteLayers(old=>({...old,[name]:!old[name]}))} onReport={()=>setReport('routes')}/>}
        {model && <TransportPanel {...transport} layers={transportLayers} onToggle={name=>{setGisSelected(null);setTransportLayers(old=>({...old,[name]:!old[name]}));}}/>}
        </>}
        {model && sideTab==='design' && <section className="siteAnalysisPanel designPanel">
          <h3>Building design</h3>
          <select aria-label="Building design type" value={designMode} onChange={e=>setDesignMode(e.target.value)}><option value="none">No design</option><option value="massing">Simple massing</option><option value="import">Upload my own model (.glb)</option></select>
          {designMode==='massing' && (!siteClosed ? <p className="dataNote">Draw a site boundary above to create the massing.</p> : <>
            <label htmlFor="setback">SETBACK: {ft(massing.setback,0)} ft</label><input id="setback" type="range" min="0" max="160" step="1" value={Math.round(feet(massing.setback))} onChange={e=>setMassing(old=>({...old,setback:meters(e.target.value)}))}/>
            <label htmlFor="floors">NUMBER OF FLOORS: {massing.floors}</label><input id="floors" type="range" min="1" max="60" step="1" value={massing.floors} onChange={e=>setMassing(old=>({...old,floors:Number(e.target.value)}))}/>
            <label htmlFor="floorHeight">FLOOR HEIGHT: {ft(massing.floorHeight)} ft</label><input id="floorHeight" type="range" min="8" max="20" step="0.5" value={Number(feet(massing.floorHeight).toFixed(1))} onChange={e=>setMassing(old=>({...old,floorHeight:meters(e.target.value)}))}/>
            {massingOutlines.length ? <div className="analysisCard"><div><span>Total floor area</span><b>{ft2(footprintArea*massing.floors)} ft²</b></div><div><span>Footprint</span><b>{ft2(footprintArea)} ft²</b></div><div><span>Building height</span><b>{ft(massing.floors*massing.floorHeight)} ft</b></div><div><span>Site coverage</span><b>{(footprintArea/siteMetrics.area*100).toFixed(0)}%</b></div><div><span>Floor area ratio (FAR)</span><b>{(footprintArea*massing.floors/siteMetrics.area).toFixed(2)}</b></div></div> : <p className="dataNote">This setback leaves no room for a building. Reduce it.</p>}
          </>)}
          {designMode==='import' && <>
            <div className="weatherUpload"><label htmlFor="designFile">GLB FROM RHINO OR BLENDER</label><input id="designFile" type="file" accept=".glb,model/gltf-binary" onChange={importDesign}/></div>
            {importedDesign && <>
              <div className="analysisCard"><div><span>File</span><b>{importedFile.name}</b></div><div><span>Width × depth</span><b>{ft(importedDesign.size.x)} × {ft(importedDesign.size.z)} ft</b></div><div><span>Height</span><b>{ft(importedDesign.size.y)} ft</b></div></div>
              {(Math.max(importedDesign.size.x,importedDesign.size.z)>1000||Math.max(importedDesign.size.x,importedDesign.size.y,importedDesign.size.z)<2) && <p className="dataNote">This size looks unusual for a building. Check the file units below.</p>}
              <p className="dataNote">Drag the model in the 3D view to move it, or type a position.</p>
              <label htmlFor="designRotation">ROTATION: {placement.rotation}°</label><input id="designRotation" type="range" min="-180" max="180" step="1" value={placement.rotation} onChange={e=>setPlacement(old=>({...old,rotation:Number(e.target.value)}))}/>
              <div className="focusFields">
                <FeetField label="EAST (ft)" value={placement.east} onChange={east=>setPlacement(old=>({...old,east}))}/>
                <FeetField label="NORTH (ft)" value={placement.north} onChange={north=>setPlacement(old=>({...old,north}))}/>
                <FeetField label="RAISE / LOWER (ft)" step={.5} value={placement.elevation} onChange={elevation=>setPlacement(old=>({...old,elevation}))}/>
                <label>FILE UNITS<select value={importOptions.units} onChange={e=>setImportOptions(old=>({...old,units:e.target.value}))}>{Object.keys(MODEL_UNITS).map(u=><option key={u} value={u}>{u}</option>)}</select></label>
                <button type="button" className="secondary" onClick={()=>setPlacement(old=>({...old,...siteCenter()}))}>{siteClosed?'Center on site':'Center'}</button>
                <button type="button" className="secondary" onClick={()=>setImportedFile(null)}>Remove model</button>
              </div>
              <label className="layer"><input type="checkbox" checked={importOptions.zUp} onChange={()=>setImportOptions(old=>({...old,zUp:!old.zUp}))}/><span>Model is lying on its side (Z is up)</span></label>
            </>}
          </>}
        </section>}
        {model && sideTab==='analysis' && <section className="siteAnalysisPanel">
          <h3>Site analysis</h3>
          <p>Preview layers are approximate. Run the installed EnergyPlus and Radiance engines for measured weather-file and ray-traced results.</p>
          <div className="layerList">{Object.entries(analysisLayers).map(([name,enabled])=><label className="layer" key={name}><input type="checkbox" checked={enabled} onChange={()=>toggleAnalysis(name)}/><span>{name === 'solar' ? 'Solar radiation' : name === 'wind' ? 'Wind direction' : name === 'runoff' ? 'Watersheds and storm runoff' : 'Shadowing'}</span></label>)}</div>
          <label htmlFor="solarDay">DATE</label><input id="solarDay" type="date" className="dateInput" value={solarDay} onChange={e=>e.target.value&&setSolarDay(e.target.value)}/>
          <label htmlFor="solarHour">SOLAR TIME: {String(Math.floor(solarHour)).padStart(2,'0')}:{String(Math.round(solarHour%1*60)).padStart(2,'0')} <span className={`phaseTag ${phase.label.split(' ')[0].toLowerCase()}`}>{phase.label}</span></label>
          <div className="timeRow"><button type="button" className="playButton" aria-label={playing?'Pause the day':'Play the day'} onClick={()=>setPlaying(p=>!p)}>{playing?'❚❚':'▶'}</button><input id="solarHour" type="range" min="0" max="23.75" step=".25" value={solarHour} onChange={e=>{setPlaying(false);setSolarHour(Number(e.target.value));}}/></div>
          <div className="timePresets">{[['Sunrise',times?.sunrise],['Noon',12],['Sunset',times?.sunset],['Night',22]].map(([label,h])=>h!=null&&<button type="button" key={label} onClick={()=>{setPlaying(false);setSolarHour(Math.round(h*4)/4);}}>{label}{label.startsWith('Sun')?` ${Math.floor(h)}:${String(Math.round(h%1*60)).padStart(2,'0')}`:''}</button>)}</div>
          {analysisLayers.solar && <div className="solarLegend">
            <div className="modeSwitch">{[['hour','At this time'],['day','Whole day'],['year','Whole year']].map(([m,label])=><button type="button" key={m} className={solarMode===m?'on':''} aria-pressed={solarMode===m} onClick={()=>setSolarMode(m)}>{label}</button>)}</div>
            {solarClimate && <div className="modeSwitch">{[...(epw?[['epw','Your EPW']]:[]),...(nasa?[['typical',epw?'NASA typical':'Typical weather']]:[]),['clear','Clear sky']].map(([k,label])=><button type="button" key={k} className={sky===k?'on':''} aria-pressed={sky===k} onClick={()=>setSkyChoice(k)}>{label}</button>)}</div>}
            {epwSun?.error && <p className="dataNote" role="alert">{epwSun.error}</p>}
            {epw?.far && <p className="dataNote epwFar" role="alert">Your EPW is from {epw.station}, {miles(epw.distance_km*1000).toFixed(0)} miles from this site. Its weather may not be valid here. Use a closer station.</p>}
            {!climateReady ? <p className="dataNote" role="status">Loading satellite sun data…</p> : !solarMapData ? <p className="dataNote">The sun is below the horizon, so there is no solar radiation now. Choose Whole day or Whole year for totals.</p> : <>
            <div className="vizTitle">Solar radiation on the ground ({solarUnit(solarMode)})</div>
            <div className="gradient" style={{background:`linear-gradient(90deg,${SOLAR_RAMP.join(',')})`}}/>
            <div className="gradientScale"><span>0</span><span>{Math.round(solarBtu(solarMapData.scale/2,solarMode)).toLocaleString()}</span><span>{Math.round(solarBtu(solarMapData.scale,solarMode)).toLocaleString()}</span></div>
            <div className="solarStats"><span>Open, unshaded ground</span><b>{Math.round(solarBtu(solarMapData.open,solarMode)).toLocaleString()} {solarUnit(solarMode)}</b></div>
            <div className="solarStats"><span>Study area average</span><b>{Math.round(solarBtu(solarMapData.mean,solarMode)).toLocaleString()} {solarUnit(solarMode)}</b></div>
            <div className="solarStats"><span>Lost to shade</span><b>{Math.max(0,Math.round((1-solarMapData.mean/solarMapData.open)*100))}%</b></div>
            {solarMode==='day' && solarMapData.sunHours!==null && <div className="solarStats"><span>Sunrise to sunset</span><b>{solarMapData.sunHours.toFixed(1)} h</b></div>}
            </>}
            {climateReady && !nasa && sky!=='epw' && <><p className="dataNote" role="alert">Satellite sun data did not load, so this is a clear-sky formula without real weather.</p><button type="button" className="secondary" onClick={climate.onRetry}>Try again</button></>}
            {solarMapData && <p className="dataNote">{sky==='epw'?`Sunlight: your EPW, ${epw.station} (${epw.data}), ${miles(epw.distance_km*1000).toFixed(1)} miles away, averaged by hour for each month. `:nasa?`Sunlight: NASA satellite data, hourly averages ${nasa.years.join('–')}. `:''}Shaded by terrain, buildings and trees (bare in winter), in {ft(2*solarMapData.radius/solarMapData.n,0)} ft cells. Ground only, not roofs. Shade is less certain at the edge, where buildings outside the study area are missing.</p>}
            {solarMapData && <button type="button" className="reportLink" onClick={()=>setReport('sun')}>Open sun &amp; shade report →</button>}
          </div>}
          <label htmlFor="windDirection">WIND DIRECTION: {windDirection}°</label><input id="windDirection" type="range" min="0" max="359" step="1" value={windDirection} onChange={e=>setWindDirection(Number(e.target.value))}/>
          {model?.wind && <p className="dataNote">{model.wind.status === 'available' ? `Live wind: ${mph(model.wind.speed_kmh).toFixed(1)} mph at ${ft(model.wind.height_m,0)} ft · ${model.wind.observed_at || 'current'} · ${model.wind.source.split(';')[0]}` : model.wind.message}</p>}
          <div className="focusAnalysis">
            <h3>Focused analysis</h3>
            <label htmlFor="focusScope">TARGET</label>
            <select id="focusScope" value={focusScope} onChange={e=>setFocusScope(e.target.value)}><option value="all">Entire study area</option><option value="buildings">Selected buildings</option><option value="area">Custom area</option></select>
            {focusScope === 'buildings' && <div className="buildingChoices">{[...(siteModel?.buildings||[])].sort((a,b)=>(b.id===centerId)-(a.id===centerId)).slice(0,40).map(building=><label className="layer" key={building.id}><input type="checkbox" checked={focusBuildingIds.includes(building.id)} onChange={e=>setFocusBuildingIds(old=>e.target.checked?[...old,building.id]:old.filter(id=>id!==building.id))}/><span>{building.name || `Building ${building.id}`}</span></label>)}</div>}
            {focusScope === 'area' && <div className="focusFields"><button type="button" className="secondary drawButton" onClick={()=>{if(drawingSite)clearSiteBoundary();removePin();setSection(null);setDrawingArea(true);setDrawingPoints([]);setFocusedAnalysis(null)}}>{drawingArea ? 'Click points in the scene…' : 'Draw polygon area'}</button><button type="button" className="secondary" onClick={()=>setDrawingPoints(old=>old.slice(0,-1))} disabled={!drawingPoints.length}>Undo point</button><button type="button" className="secondary" onClick={()=>{setDrawingPoints([]);setDrawingArea(false)}} disabled={!drawingPoints.length}>Clear polygon</button><span className="dataNote">{drawingPoints.length >= 3 ? `${drawingPoints.length} points ready` : 'Click at least 3 points on the 3D ground plane.'}</span></div>}
            <button type="button" className="secondary" onClick={runFocusedAnalysis} disabled={loading || !model || (focusScope === 'area' && drawingPoints.length < 3)}>{loading ? 'Analyzing target…' : 'Analyze selected target'}</button>
            {focusedAnalysis && <div className="analysisCard"><h3>Focused result</h3><div><span>Average solar on the ground here</span><b>{focusedSolar===null?(analysisLayers.solar?'—':'Turn on Solar radiation'):`${Math.round(solarBtu(focusedSolar,solarMode)).toLocaleString()} ${solarUnit(solarMode)}`}</b></div><div><span>CFD</span><b>{focusedAnalysis.cfd.status}</b></div><p className="methodNote">{focusedAnalysis.cfd.message}</p></div>}
          </div>
          <button type="button" className="secondary" onClick={runValidatedAnalysis} disabled={loading || !model}>{loading ? 'Running engines…' : 'Run EnergyPlus + Radiance'}</button>
          <button type="button" className="secondary" onClick={downloadWeather} disabled={loading || !model}>{loading ? 'Downloading weather…' : 'Download nearest EPW'}</button>
          {weatherResult?.status === 'downloaded' && <p className="dataNote">EPW ready: {weatherResult.station} · {miles(weatherResult.distance_km*1000).toFixed(1)} mi away · {weatherResult.filename}</p>}
          {weatherResult?.status === 'manual_required' && <div className="analysisCard"><p className="methodNote">{weatherResult.message}</p><p className="dataNote">Use the site coordinates in EPWMap: {weatherResult.latitude.toFixed(5)}, {weatherResult.longitude.toFixed(5)}.</p><button type="button" className="secondary" onClick={openWeatherMap}>Open Ladybug EPWMap</button></div>}
          <div className="weatherUpload"><label htmlFor="epwFile">UPLOAD EPW FROM EPWMAP</label><input id="epwFile" type="file" accept=".epw,application/vnd.epw" onChange={e=>setEpwFile(e.target.files?.[0] || null)}/>{epwFile && weatherResult?.status !== 'uploaded' && <p className="dataNote">Selected: {epwFile.name}. Click “Use uploaded EPW” to send it to the backend.</p>}<button type="button" className="secondary" onClick={uploadWeather} disabled={loading || !epwFile}>{loading ? 'Uploading EPW…' : 'Use uploaded EPW'}</button>{weatherResult?.status === 'uploaded' && <div className="weatherSuccess" role="status"><strong>EPW ready</strong><span>{weatherResult.filename} uploaded successfully and ready for EnergyPlus and Radiance.</span></div>}</div>
          {analysisResult && <div className="analysisCard"><h3>{analysisResult.status === 'completed' ? 'Validated engine run' : 'Engine run needs attention'}</h3><div><span>EnergyPlus</span><b>{analysisResult.energyplus?.status || 'not run'}</b></div><div><span>Radiance</span><b>{analysisResult.radiance?.status || 'not run'}</b></div><p className="methodNote">{analysisResult.energyplus?.message || analysisResult.radiance?.message || 'Results were produced by the configured local engines.'}</p></div>}
        </section>}
        {(sideTab==='site'||!model) && <>
        <label htmlFor="height">UNKNOWN BUILDING HEIGHT: {ft(unknownHeight,0)} ft</label><input id="height" type="range" min="10" max="115" step="1" value={Math.round(feet(unknownHeight))} onChange={e=>setUnknownHeight(meters(e.target.value))}/>
        <button className="primary" type="submit" disabled={loading}>{loading?'Retrieving geodata…':model?'Regenerate 3D site →':'1. Generate 3D site →'}</button>
        {model && <button type="button" className="nextStep" onClick={()=>setSideTab('design')}>Next: building design →</button>}
        </>}
      </form> : <form onSubmit={generateImage}>
        <label htmlFor="reference">UPLOAD BUILDING PHOTO OR IMAGE</label>
        <input id="reference" type="file" accept="image/png,image/jpeg,image/webp" onChange={selectImage} className="referenceInput"/>
        {referenceImage && <div className="referencePreview"><img src={referenceImage} alt="Uploaded reference"/><small>{referenceName}</small></div>}
        <label htmlFor="method">RECONSTRUCTION MODE</label>
        <select id="method" value={imageMethod} onChange={e=>setImageMethod(e.target.value)}>
          <option value="relief">Quick image relief — no AI setup</option>
          <option value="ai">AI monocular depth — optional local model</option>
        </select>
        <label htmlFor="depthScale">DEPTH EXAGGERATION: {depthScale}</label><input id="depthScale" type="range" min="2" max="80" step="1" value={depthScale} onChange={e=>setDepthScale(Number(e.target.value))}/>
        <button className="primary" type="submit" disabled={loading}>{loading?'Converting image…':'Convert image to 3D →'}</button>
        <p className="methodNote">A single image produces an approximate textured 2.5D surface. It cannot reveal unseen façades, calibrated dimensions, or true building volume. The AI depth model needs an optional local installation and its first download.</p>
      </form>}
      {error && <div className="error" role="alert">{error}</div>}
      {sourceMode==='address' && model && sideTab==='site' && <section className="stats"><h3>Model summary</h3><div><span>Buildings</span><b>{model.metadata.building_count}</b></div><div><span>Road segments</span><b>{model.metadata.road_count}</b></div><div><span>Number of trees</span><b>{model.metadata.tree_status==='available' ? treesNow.toLocaleString()+(treesNow<model.metadata.tree_count?` (${(model.metadata.tree_count-treesNow).toLocaleString()} cleared)`:'') : model.metadata.tree_status}</b></div><div><span>Tree source</span><b>{{canopy_map:'canopy map + OSM',osm_only:'OSM only (canopy map unavailable)',disabled:'off'}[model.metadata.tree_source]||`USGS lidar ${model.metadata.lidar_year} + OSM`}</b></div>{model.metadata.measured_building_count>0 && <div><span>Measured heights</span><b>{model.metadata.measured_building_count} of {model.metadata.building_count} (USGS lidar {model.metadata.lidar_year})</b></div>}<div><span>Unknown heights</span><b>{unknownCount}</b></div><div><span>Projection</span><b>{model.location.projected_crs}</b></div><div><span>Terrain</span><b>{TERRAIN_LABELS[model.terrain.status]||model.terrain.status}</b></div>{elevation && <><div><span>Elevation</span><b>{ft(elevation.low)}–{ft(elevation.high)} ft</b></div><div><span>Height difference</span><b>{ft(elevation.relief)} ft</b></div></>}<p>{feetNote(model.terrain.resolution_note)}</p><button type="button" className="reportLink" onClick={()=>setReport('summary')}>Open site summary with charts →</button></section>}
      {sourceMode==='address' && model && sideTab==='analysis' && <section className="stats">{runoffResult && <div className="runoff">
        <h3>Storm runoff</h3>
        <button type="button" className="reportLink" onClick={()=>setReport('runoff')}>Open runoff report with diagrams →</button>
        <label htmlFor="storm">24-HOUR STORM</label>
        <select id="storm" value={storms&&storms[storm]?storm:'custom'} onChange={e=>setStorm(e.target.value)}>{storms && Object.entries(storms).filter(([y])=>Number(y)<=100).map(([y,mm])=><option key={y} value={y}>{y}-year storm ({rainIn(mm)} in)</option>)}<option value="custom">Custom rainfall</option></select>
        {!(storms&&storms[storm]) && <><label htmlFor="customRain">RAINFALL: {inches(customRain).toFixed(1)} in</label><input id="customRain" type="range" min="0.2" max="16" step="0.1" value={Number(inches(customRain).toFixed(1))} onChange={e=>setCustomRain(rainMm(e.target.value))}/></>}
        <label htmlFor="soil">SOIL DRAINAGE GROUP</label>
        <select id="soil" value={soilChoice} onChange={e=>setSoilChoice(e.target.value)}><option value="auto">{mappedSoil?`USDA soil map (${Object.entries(mappedSoil).filter(([,s])=>s>=.005).map(([g,s])=>`${g} ${Math.round(s*100)}%`).join(', ')})`:'Assumed: C (no soil data)'}</option><option value="A">A – drains fast (sand)</option><option value="B">B – moderate</option><option value="C">C – slow</option><option value="D">D – very slow (clay)</option></select>
        <div><span>Study area runoff</span><b>{ft3(runoffResult.study.volume_m3)} ft³</b></div>
        <RunoffCharts result={runoffResult} rain={rainDepth} showMap={analysisLayers.runoff} onToggleMap={()=>toggleAnalysis('runoff')} hasFlow={!!flow} showDepth={!watershedView||waterMode==='depth'}
          watershed={!showRunoff?null:watershed.loading?<p>Tracing watersheds…</p>:watershed.error?<><p>{watershed.error}</p><button type="button" className="secondary" onClick={watershed.onRetry}>Try again</button></>:watershedView?<WatershedPanel mode={waterMode} onMode={setRunoffMode} study={watersheds} site={siteWater} siteClosed={siteClosed} siteVolume={runoffResult.siteAfter?.volume_m3??0} official={watershed.data.official} year={watershed.data.year}/>:null}/>
        {runoffResult.siteBefore && <>
          <h3>Project site: before → after</h3>
          <div><span>Trees</span><b>{siteContents.trees.length} → {siteContents.trees.length-(clearSite.trees?siteContents.trees.length:0)}</b></div>
          <div><span>Paved and roofed</span><b>{Math.round(runoffResult.siteBefore.paved_m2/runoffResult.siteBefore.area_m2*100)}% → {Math.round(runoffResult.siteAfter.paved_m2/runoffResult.siteAfter.area_m2*100)}%</b></div>
          <div><span>Runoff</span><b>{ft3(runoffResult.siteBefore.volume_m3)} → {ft3(runoffResult.siteAfter.volume_m3)} ft³</b></div>
          <div><span>Change</span><b>{(d=>`${d>0?'+':''}${ft3(d)} ft³`)(runoffResult.siteAfter.volume_m3-runoffResult.siteBefore.volume_m3)}</b></div>
        </>}
        <p>USDA Curve Number estimate of total storm volume; not peak flow or a drainage design.{!model.hydrology?.impervious && ' Paved area counts only mapped buildings and roads here, so runoff may be underestimated.'}</p>
      </div>}{model.metadata.osm_note && <p className="warning">{model.metadata.osm_note}</p>}</section>}
      <div className="asideBottom">
        {sourceMode==='address' ? <>
          <button disabled={!model || viewMode !== 'massing'} onClick={exportGLB}>Export site + attached façade (.glb)</button>
          <button disabled={!model || viewMode !== 'massing'} onClick={exportJSON}>Export geometry + metadata (.json)</button>
          <p>© OpenStreetMap contributors (ODbL). Terrain: USGS lidar or AWS Terrain Tiles. Watersheds: USGS, Prince George's County. Trees: Meta / WRI Canopy Height Map and OSM. Runoff: NOAA Atlas 14, USDA SSURGO, NLCD. Transportation: US DOT National Transportation Atlas Database.</p>
        </> : <>
          <button disabled={!imageResult || viewMode !== 'image'} onClick={exportImageGLB}>Export image relief (.glb)</button>
          {imageResult && <p>{imageResult.method_label}. Relative depth only; not to architectural scale.</p>}
        </>}
        <p>No Google Maps account is required. Use only photographs you own or have permission to process. Uploaded images are processed by your local backend, not Google.</p>
      </div>
    </aside>
    <main className="main">
      <header><div><strong>3D Site Explorer</strong><span>{model ? model.location.address : 'Address or image · 3D'}</span></div><span className="live">{viewMode==='image'?(imageResult?'● IMAGE MESH READY':'○ IMAGE MODE'):(model?'● REAL GEODATA':'○ READY TO GENERATE')}</span></header>
        <button type="button" className={viewMode==='massing'?'active':''} onClick={()=>{setViewMode('massing');setSourceMode('address');}}>Urban context + façade</button>
      <div className="viewer">
        {viewMode==='massing' ? <Scene explore={{nav,pinMode,pin,radius,map:showMap,home,onPick:placePin}} phase={phase} solarMapData={solarMapData} solarDate={solarDate} runoffViz={{map:runoffGrid,acc:flow,rain:rainDepth}} contours={contours} siteTopo={siteTopoView} watershed={watershedView} routes={routes&&(routeLayers.walks||routeLayers.cars)?{routes,layers:routeLayers}:null} design={{massing:massingOutlines.length?{outlines:massingOutlines,floors:massing.floors,floorHeight:massing.floorHeight}:null,imported:designMode==='import'&&importedDesign?{object:importedDesign.object,placement,onMove:p=>setPlacement(old=>({...old,...p}))}:null}} site={{points:sitePoints,drawing:drawingSite,closed:siteClosed,onAddPoint:addSitePoint,onFinish:finishSite}} model={siteModel} layers={layers} analysisLayers={analysisLayers} solarHour={solarHour} windDirection={windDirection} unknownHeight={unknownHeight} section={section&&{...section,onPick:moveSection}} selected={selected} onSelect={b=>{setSelected(b);setGisSelected(null);setRoadSelected(null);}} onSelectRoad={s=>{setRoadSelected(s);setSelected(null);setGisSelected(null);}} access={layers.accessibility?access.data:null} lamps={lamps} transport={{data:transport.data,layers:transportLayers,onSelect:s=>{setGisSelected(s);setSelected(null);setRoadSelected(null);}}} sceneRef={sceneRef} facade={facadeResult ? {buildingId:facadeBuildingId,result:facadeResult,reliefMeters:facadeRelief}:null} panelRef={panelRef} focusedAnalysis={focusedAnalysis} drawingArea={drawingArea} drawingPoints={drawingPoints} onAddAreaPoint={point=>setDrawingPoints(old=>[...old,point])}/> : <ImageScene result={imageResult} depthScale={depthScale} meshRef={imageMeshRef}/>}
        {viewMode === 'massing' && !model && !pinMode && !pin && nav==='orbit' && <div className="prompt"><span>◈</span><h2>Your site, in three dimensions.</h2><p>Enter an address, or drop a pin on the map, to generate real-data urban context.</p></div>}
        {viewMode === 'image' && !imageResult && <div className="prompt"><span>◈</span><h2>Photo to interactive 3D.</h2><p>Upload your own building photograph, then select quick relief or AI depth estimation.</p></div>}
        {viewMode === 'massing' && roadSelected && <RoadCard selection={roadSelected} onClose={()=>setRoadSelected(null)}/>}
        {viewMode === 'massing' && gisSelected && gisSelected.kind==='access' && <AccessCard selection={gisSelected} onClose={()=>setGisSelected(null)}/>}
        {viewMode === 'massing' && gisSelected && gisSelected.kind!=='access' && <TransportCard selection={gisSelected} onClose={()=>setGisSelected(null)}/>}
        {viewMode === 'massing' && selected && <div className="selection"><button className="close" onClick={()=>setSelected(null)}>×</button><b>{selected.name||`OSM building ${selected.id}`}</b><div>Height: {selected.height_m===null?`${ft(unknownHeight,0)} ft (visual assumption)`:`${ft(selected.height_m)} ft`}</div>{selected.parts?.length>1 && <div>Roof levels: {[...new Set(selected.parts.map(p=>ft(p.top_m,0)))].join(', ')} ft</div>}{selected.height_top_m-selected.height_m>1.5 && <div>Highest part: {ft(selected.height_top_m)} ft</div>}<small>Source: {selected.height_source.startsWith('usgs_lidar')?`USGS lidar scan, ${selected.height_source.slice(-4)} (typical roof height)`:selected.height_source.replaceAll('_',' ')}</small>
          {selected.id===centerId ? <p className="centerNote">✓ Center of this site</p> : selected.lat!=null && <>
            <button type="button" className="primary" disabled={loading} onClick={()=>centerOnBuilding(selected)}>{loading?'Retrieving geodata…':'Center site on this building'}</button>
            <small>Rebuilds the site with a {radiusFt(radius)} ft radius around it.{(sitePoints.length>0||designMode!=='none')&&' Your site boundary will be removed.'}</small></>}</div>}
        {viewMode === 'massing' && <ExploreTools nav={nav} onNav={setNav} pinMode={pinMode} onPinMode={togglePinMode} map={showMap} onMap={()=>setShowMap(v=>!v)} onHome={()=>setHome(n=>n+1)} hasSite={!!model} onSection={model?toggleSection:null} sectionOn={!!section}/>}
        {viewMode === 'massing' && model && section && <div className="sectionGuide" role="status"><button className="close" aria-label="Close" onClick={()=>setSection(null)}>×</button>
          <b>Big sections</b><span>Click the 3D model where the two cuts should cross. A runs west to east, B runs south to north.</span>
          <label htmlFor="sectionSize">Length of each section: <strong>{ft(section.half*2,0)} ft</strong></label>
          <input id="sectionSize" type="range" min="60" max={Math.floor(sectionLimit)} step="5" value={section.half} onChange={e=>{const half=Number(e.target.value);setSection(old=>keepInside(old.at,half));}}/>
          <button type="button" className="reportLink" onClick={openSections}>Open big sections ↗</button>
          <small>This does not change your site boundary.</small>
          {error && <span role="alert">{error}</span>}</div>}
        {viewMode === 'massing' && pin && <PinCard pin={pin} radius={radius} onRadius={setRadius} loading={loading} onGenerate={()=>generate(null,{lat:pin.lat,lon:pin.lon})} onRemove={removePin}/>}
        {viewMode === 'massing' && lamps && layers.roads && phase.night>.3 && <div className="lampLegend"><b>Night lamps</b>
          <span><i style={{background:LAMP_COLORS.mapped.pool}}/>Mapped position ({lamps.mapped.length.toLocaleString()})</span>
          <span><i style={{background:LAMP_COLORS.estimated.pool}}/>Estimated ({lamps.estimated.length.toLocaleString()})</span>
          <small>{lampData.error||lampData.data?.status==='unavailable'?'Mapped lamps could not be loaded, so all are estimated.':'Estimated: no lamp data here, evenly spaced. Paths mapped as unlit have none.'} Lit windows are decorative.</small>
          {(lampData.error||lampData.data?.status==='unavailable') && <button type="button" onClick={lampData.onRetry}>Try again</button>}</div>}
        {viewMode === 'massing' && showMap && <a className="mapCredit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>}
        <div className="hint">{viewMode==='massing'&&nav==='pan'?'DRAG TO PAN · SCROLL TO ZOOM · RIGHT-DRAG TO ORBIT':'DRAG TO ORBIT · SCROLL TO ZOOM · RIGHT-DRAG TO PAN'} {viewMode==='massing'?pinMode?'· CLICK TO PLACE THE PIN':section?'· CLICK WHERE THE SECTIONS SHOULD CROSS':drawingSite?'· CLICK TO ADD SITE CORNERS':'· CLICK A BUILDING OR ROAD':'· DEPTH IS APPROXIMATE'}</div>
      </div>
    </main>
  </div>;
}

async function postJson(path, body) {
  const response=await fetch(apiUrl(path),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await readApiResponse(response);
  if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:`HTTP ${response.status}`);
  return data;
}

// A drawn site opens in its own tab as ?site=<id>.
const studyId=new URLSearchParams(window.location.search).get('site');
createRoot(document.getElementById('root')).render(studyId?<SiteStudy id={studyId} post={postJson} parts={{Building,SunLight,SkyDome,ProjectSite,Label:ContourLabel,terrainHeight,dayPhase,sunVector}}/>:<App/>);
