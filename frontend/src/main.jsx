import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { solarMap, solarPosition, sunTimes } from './solar.js';
import { flowAccumulation, landCover, pointInPolygon, runoff, runoffMap, unmappedPaving } from './runoff.js';
import { ReportPage } from './report.jsx';
import './style.css';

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

const CONTOUR_INTERVALS=[.5,1,2,5,10,20,50,100];
const TERRAIN_LABELS={terrain_tiles:'detailed (~10 m)',srtm90m:'coarse (90 m)',flat_fallback:'unavailable (flat)',disabled:'off'};

function elevationRange(terrain) {
  if (!terrain || terrain.datum_min_m==null) return null;
  let relief=0;
  for (const h of terrain.elevations_m) if (h>relief) relief=h;
  return {low:terrain.datum_min_m, high:terrain.datum_min_m+relief, relief};
}

// Contours are cut from the same triangles that draw the terrain, so they lie
// exactly on it. Levels are real elevations; every fifth one is an index contour.
function buildContours(terrain, interval) {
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
      if (k%5) { minor.push(...ends[0],...ends[1]); continue; }
      index.push(...ends);
      const [x,y,z]=ends[0];
      if (labels.length<40 && Math.max(Math.abs(x),Math.abs(z))<r*.92 && labels.every(l=>Math.hypot(l.position[0]-x,l.position[2]-z)>r*.3)) labels.push({position:[x,y+4,z],text:`${Number(level.toFixed(1))} m`});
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
    const canvas=document.createElement('canvas');canvas.width=192;canvas.height=64;
    const c=canvas.getContext('2d');c.font='700 40px system-ui,sans-serif';c.textAlign='center';c.textBaseline='middle';
    c.lineWidth=10;c.strokeStyle='#ffffff';c.strokeText(text,96,32);c.fillStyle=color;c.fillText(text,96,32);
    const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;return t;
  },[text,color]);
  useEffect(()=>()=>texture.dispose(),[texture]);
  return <sprite position={position} scale={[size,size/3,1]} renderOrder={9}><spriteMaterial map={texture} depthTest={false} transparent/></sprite>;
}

// On-screen emphasis only: thick index contours and elevation labels.
function ContourEmphasis({ contours, radius }) {
  return <group>
    {contours.index.length>0 && <Line points={contours.index} segments color="#5c3d1e" lineWidth={2}/>}
    {contours.labels.map((l,i)=><ContourLabel key={i} {...l} size={radius*.085}/>)}
  </group>;
}

// Colored analysis cells that follow the ground instead of cutting through it.
function DrapedCells({ cells, width, depth, terrain, opacity, lift }) {
  const geometry=useMemo(()=>{
    const positions=[], colors=[], nx=Math.max(1,Math.ceil(width/10)), ny=Math.max(1,Math.ceil(depth/10));
    for (const cell of cells) {
      const color=solarColor(cell.value);
      const at=(i,j)=>{const e=cell.east+(i/nx-.5)*width, n=cell.north+(j/ny-.5)*depth;return [e,terrainHeight(terrain,e,n)+lift,-n];};
      for (let i=0;i<nx;i++) for (let j=0;j<ny;j++) {
        const a=at(i,j),b=at(i+1,j),c=at(i,j+1),d=at(i+1,j+1);
        positions.push(...a,...b,...c,...c,...b,...d);
        for (let k=0;k<6;k++) colors.push(color.r,color.g,color.b);
      }
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    return g;
  },[cells,width,depth,terrain,lift]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return <mesh geometry={geometry}><meshBasicMaterial vertexColors transparent opacity={opacity} depthWrite={false} side={THREE.DoubleSide}/></mesh>;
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
    const g = new THREE.ExtrudeGeometry(shape, { depth: ground + height - lowest, bevelEnabled: false, steps: 1, curveSegments: 1 });
    g.rotateX(-Math.PI/2);
    g.translate(0, lowest, 0);
    return g;
  }, [building, terrain, heightFallback]);
  if (!geometry) return null;
  return <mesh geometry={geometry} onClick={(e)=>{e.stopPropagation();if(!onDrawPoint)onSelect(building);else if(e.delta<=4)onDrawPoint([e.point.x,-e.point.z]);}} castShadow receiveShadow>
    <meshStandardMaterial color={selected ? '#ec9b54' : building.height_m === null ? '#e5ddce' : '#f5f4ee'} roughness={0.92} onBeforeCompile={addWindows} customProgramCacheKey={windowCacheKey}/>
  </mesh>;
}

function Roads({ roads, terrain, night = 0 }) {
  // Extra points between road nodes keep long segments on the ground.
  const paths = useMemo(()=>roads.map(road=>road.path.flatMap(([x,north],i)=>{
    const [px,pn]=road.path[i-1]??[x,north], steps=Math.max(1,Math.ceil(Math.hypot(x-px,north-pn)/10));
    return Array.from({length:i?steps:1},(_,s)=>{const t=i?(s+1)/steps:1, e=px+(x-px)*t, n=pn+(north-pn)*t;return [e,terrainHeight(terrain,e,n)+0.65,-n];});
  })),[roads,terrain]);
  return <group>{roads.map((road,roadIndex) => {
    const positions = paths[roadIndex];
    if (positions.length < 2) return null;
    const pedestrian = ['footway','path','pedestrian','steps','cycleway','bridleway'].includes(road.type);
    const major = ['motorway','trunk','primary','secondary'].includes(road.type);
    const quality = ['excellent','good','intermediate'].includes(road.smoothness) || ['asphalt','concrete','paving_stones'].includes(road.surface);
    const color = pedestrian ? (quality ? '#d79c55' : '#b77b5b') : major ? '#465b68' : quality ? '#718894' : '#9b8f83';
    const width = pedestrian ? 1.7 : major ? 4.2 : 2.8;
    const shade = c => night ? '#'+new THREE.Color(c).lerp(new THREE.Color('#1d2533'), night*.72).getHexString() : c;
    return <group key={road.id}><Line points={positions} color={shade(color)} lineWidth={width} dashed={pedestrian && !quality} dashSize={3} gapSize={2} />
      {!pedestrian && road.sidewalk !== 'no' && <Line points={positions} color={shade('#d4c7a7')} lineWidth={0.8} transparent opacity={.8} />}
    </group>;
  })}</group>;
}

// Trees are merged into two ordinary meshes (not GPU instances) so that they stay
// fast to draw and still export to GLB files readable by Rhino, Blender, etc.
function Trees({ trees, terrain }) {
  const geometry = useMemo(() => {
    if (!trees?.length) return null;
    const trunks=[], crowns=[];
    const detail=trees.length>4000?0:1; // simpler crowns keep wooded sites responsive
    for (const tree of trees) {
      const [east,north]=tree.position, h=tree.height_m, r=tree.crown_diameter_m/2;
      const ground=terrainHeight(terrain,east,north);
      const conifer=tree.leaf_type==='needleleaved';
      const trunkHeight=h*(conifer?.2:.45), crownHeight=h*(conifer?.85:.7);
      const trunk=new THREE.CylinderGeometry(h*.018,h*.028,trunkHeight,5,1,true);
      trunk.translate(east,ground+trunkHeight/2,-north); trunks.push(trunk);
      const crown=conifer ? new THREE.ConeGeometry(r,crownHeight,7).toNonIndexed() : new THREE.IcosahedronGeometry(1,detail);
      if(!conifer) crown.scale(r,crownHeight/2,r);
      crown.translate(east,ground+h-crownHeight/2,-north); crowns.push(crown);
    }
    const merged={trunks:mergeGeometries(trunks),crowns:mergeGeometries(crowns)};
    [...trunks,...crowns].forEach(g=>g.dispose());
    return merged;
  }, [trees, terrain]);
  useEffect(()=>()=>{geometry?.trunks.dispose();geometry?.crowns.dispose();},[geometry]);
  if (!geometry) return null;
  return <group name="Trees">
    <mesh name="Tree trunks" geometry={geometry.trunks} castShadow><meshStandardMaterial color="#7a5c43" roughness={1}/></mesh>
    <mesh name="Tree crowns" geometry={geometry.crowns} castShadow receiveShadow><meshStandardMaterial color="#5f8f58" roughness={1} flatShading/></mesh>
  </group>;
}

function solarColor(value) {
  const color = new THREE.Color();
  color.setHSL(0.68 - Math.max(0, Math.min(1, value)) * 0.68, 0.85, 0.52);
  return color;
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
      const sun = solarPosition(model.location.lat, h, date);
      if (sun.altitude > 0) points.push(sunVector(sun).multiplyScalar(radius).toArray());
    }
    const horizon = Array.from({length:129}, (_, i) => { const a=i/128*Math.PI*2; return [Math.sin(a)*radius, 0, -Math.cos(a)*radius]; });
    const current = solarPosition(model.location.lat, hour, date);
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
  const sun = model?.location ? solarPosition(model.location.lat, hour, date) : null;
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
  const altitude=solarPosition(model.location.lat,hour,date).altitude*180/Math.PI;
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

// Street lamps every ~30 m along drivable roads (closer on paths), with warm pools of light.
function StreetLights({ roads, terrain, night }) {
  const lamps=useMemo(()=>{
    const result=[];
    for(const road of roads||[]){
      const pedestrian=['footway','path','pedestrian','steps','cycleway','bridleway'].includes(road.type);
      if(['track','construction','proposed','corridor','elevator'].includes(road.type))continue;
      const spacing=pedestrian?26:32, offset=pedestrian?1.5:5;
      let carry=spacing/2, side=1;
      for(let k=1;k<road.path.length;k++){
        const [ax,ay]=road.path[k-1],[bx,by]=road.path[k], len=Math.hypot(bx-ax,by-ay);
        if(!len)continue;
        const nx=-(by-ay)/len, ny=(bx-ax)/len;
        for(let d=carry;d<len;d+=spacing){
          const e=ax+(bx-ax)*d/len+nx*offset*side, n=ay+(by-ay)*d/len+ny*offset*side;
          result.push({e,n,g:terrainHeight(terrain,e,n),pedestrian});side=-side;
        }
        carry=(carry-len)%spacing; if(carry<0)carry+=spacing;
      }
    }
    return result;
  },[roads,terrain]);
  const textures=useMemo(()=>({head:glowTexture(),pool:glowTexture('rgba(255,255,255,.9)')}),[]);
  const heads=useMemo(()=>{
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(lamps.flatMap(l=>[l.e,l.g+(l.pedestrian?4:7.5),-l.n]),3));
    return g;
  },[lamps]);
  const pools=useRef();
  useEffect(()=>{
    const m=pools.current; if(!m)return;
    const o=new THREE.Object3D();
    lamps.forEach((l,i)=>{o.position.set(l.e,l.g+.45,-l.n);o.rotation.set(-Math.PI/2,0,0);o.scale.setScalar(l.pedestrian?.65:1);o.updateMatrix();m.setMatrixAt(i,o.matrix);});
    m.instanceMatrix.needsUpdate=true;m.computeBoundingSphere();
  },[lamps]);
  useEffect(()=>()=>{heads.dispose();textures.head.dispose();textures.pool.dispose();},[heads,textures]);
  if(!lamps.length)return null;
  return <group visible={night>.02} name="Street lights">
    <instancedMesh ref={pools} args={[null,null,lamps.length]} frustumCulled={false} renderOrder={3}>
      <circleGeometry args={[11,24]}/>
      <meshBasicMaterial map={textures.pool} color="#ffb060" transparent opacity={.5*night} blending={THREE.AdditiveBlending} depthWrite={false} polygonOffset polygonOffsetFactor={-3} polygonOffsetUnits={-3}/>
    </instancedMesh>
    <points geometry={heads} renderOrder={4}>
      <pointsMaterial map={textures.head} color="#ffd29a" size={7} sizeAttenuation transparent opacity={night} blending={THREE.AdditiveBlending} depthWrite={false}/>
    </points>
  </group>;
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

function FocusedSolarHeatmap({ result, visible, terrain }) {
  const cells = useMemo(()=>(result?.solar?.cells||[]).map(c=>({east:c.east_m,north:c.north_m,value:Math.min(1,c.solar_w_m2/1000)})),[result]);
  if (!visible || !result?.solar?.cells?.length) return null;
  const bounds = result.bounds_m;
  const count = result.grid_size;
  const cellW = (bounds.max_east - bounds.min_east) / count;
  const cellD = (bounds.max_north - bounds.min_north) / count;
  return <DrapedCells cells={cells} width={cellW} depth={cellD} terrain={terrain} opacity={.62} lift={.5}/>;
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
      const c=rampColor(max?d/max:0,ramp);
      data.set([c.r*255,c.g*255,c.b*255,alpha],i*4);
    }
    const t=new THREE.DataTexture(data,map.n,map.n,THREE.RGBAFormat);
    t.colorSpace=THREE.SRGBColorSpace;t.magFilter=THREE.NearestFilter;t.needsUpdate=true;
    return t;
  },[map,max,ramp,alpha]);
  useEffect(()=>()=>{geometry?.dispose();texture?.dispose();},[geometry,texture]);
  if(!geometry||!texture)return null;
  return <mesh geometry={geometry} renderOrder={2}><meshBasicMaterial map={texture} transparent depthWrite={false} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2}/></mesh>;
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
    const top=sinks.sort((a,b)=>flow[b]-flow[a]).slice(0,3).map(i=>{const [e,nn]=at(i);return {position:[e,acc.h[i]+radius*.04,-nn],text:`${Math.round(flow[i]).toLocaleString()} m³`};});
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
function RunoffCharts({ result, rain, showMap, onToggleMap, hasFlow }) {
  const study=result.study, pct=v=>Math.round(v*100);
  const cover=[['Paved and roofed',study.paved_m2,'#5c6b70'],['Ground under trees',study.tree_ground_m2,'#008a17'],['Open ground',study.open_ground_m2,'#f2a600']];
  const site=result.siteBefore&&[['Before',result.siteBefore.volume_m3],['After',result.siteAfter.volume_m3]];
  const siteMax=site?Math.max(...site.map(s=>s[1]),1):1;
  return <div className="runoffViz">
    <div className="vizTitle">Rain vs runoff (study area)</div>
    <div className="hbar" title={`Rain: ${rain} mm`}><span>Rain</span><i><em style={{width:'100%',background:'#84b9f3'}}/></i><b>{rain} mm</b></div>
    <div className="hbar" title={`Runoff: ${study.depth_mm.toFixed(0)} mm (${pct(study.share_of_rain)}% of rain)`}><span>Runoff</span><i><em style={{width:`${study.share_of_rain*100}%`,background:'#1757ac'}}/></i><b>{study.depth_mm.toFixed(0)} mm</b></div>
    <div className="vizTitle">Ground cover</div>
    <div className="stack">{cover.map(([name,v,color])=>v>0&&<em key={name} title={`${name}: ${pct(v/study.area_m2)}%`} style={{flexGrow:v,background:color}}/>)}</div>
    <div className="vizLegend">{cover.map(([name,v,color])=><span key={name}><i style={{background:color}}/>{name} {pct(v/study.area_m2)}%</span>)}</div>
    {site && <>
      <div className="vizTitle">Project site runoff</div>
      {site.map(([name,v])=><div className="hbar" key={name} title={`${name}: ${Math.round(v).toLocaleString()} m³`}><span>{name}</span><i><em style={{width:`${v/siteMax*100}%`,background:name==='Before'?'#84b9f3':'#1757ac'}}/></i><b>{Math.round(v).toLocaleString()} m³</b></div>)}
    </>}
    <label className="layer vizToggle"><input type="checkbox" checked={showMap} onChange={onToggleMap}/><span>Show runoff on the 3D map</span></label>
    {showMap && <>
      <div className="vizTitle">Runoff depth on the map</div>
      <div className="gradient" style={{background:`linear-gradient(90deg,${RUNOFF_RAMP.join(',')})`}}/>
      <div className="gradientScale"><span>0 mm</span><span>{Math.round(rain/2)} mm</span><span>{rain} mm</span></div>
      {hasFlow ? <div className="vizLegend"><span><i className="line"/>Flow paths: thicker = more water</span><span><i className="dot"/>Low points, with the volume that drains to them</span></div>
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

function Scene({ model, layers, analysisLayers, runoffViz, solarMapData, solarDate, solarHour, phase, windDirection, unknownHeight, onSelect, selected, sceneRef, facade, panelRef, focusedAnalysis, drawingArea, drawingPoints, onAddAreaPoint, site, design, contours }) {
  const radius = model?.location.radius_m || 500;
  const actualWindDirection = model?.wind?.direction_deg ?? windDirection;
  const night = model ? phase.night : 0;
  NIGHT_UNIFORM.value = night;
  const sunDirection = useMemo(()=>model?.location ? sunVector(solarPosition(model.location.lat, solarHour, solarDate)) : new THREE.Vector3(0,1,0),[model,solarHour,solarDate]);
  const fogColor = '#'+skyColors(phase).horizon.getHexString();
  return <Canvas shadows camera={{ position: [radius*0.98, radius*0.95, radius*1.22], fov: 50, near: 0.1, far: 15000 }} onPointerMissed={()=>onSelect(null)}>
    <color attach="background" args={['#dbe6e9']}/>
    {model && <>
      <SkyDome phase={phase} sunDirection={sunDirection}/>
      <fog attach="fog" args={[fogColor, radius*1.5, 1e6]} color={fogColor} near={radius*(1.4+3*(1-night))} far={night>.05 ? radius*(4+30*(1-night)) : 1e6}/>
      {layers.roads && <StreetLights roads={model.roads} terrain={model.terrain} night={night}/>}
      {night > .3 && <NightBloom strength={.9*night}/>}
    </>}
    <SunLight model={model} hour={solarHour} date={solarDate} phase={phase} shadows={!!model && analysisLayers.shadows}/>
    <group ref={sceneRef}>
      {model && <>
        <Terrain data={model.terrain} visible={layers.terrain}/>
        {contours && <Contours contours={contours}/>}
        {analysisLayers.solar && <SolarHeatmap map={solarMapData} terrain={model.terrain}/>}
        <FocusedSolarHeatmap terrain={model.terrain} result={focusedAnalysis} visible={analysisLayers.solar}/>
        <AreaDrawingSurface terrain={model.terrain} drawing={drawingArea} points={drawingPoints} onAddPoint={onAddAreaPoint}/>
        <SunPath model={model} visible={analysisLayers.solar} hour={solarHour} date={solarDate}/>
        {analysisLayers.runoff && runoffViz?.map && <RunoffMap map={runoffViz.map} terrain={model.terrain} rain={runoffViz.rain}/>}
        {analysisLayers.runoff && <FlowPaths acc={runoffViz?.acc} radius={radius}/>}
        <WindArrows terrain={model.terrain} radius={radius} visible={analysisLayers.wind} direction={actualWindDirection}/>
        {layers.roads && <Roads roads={model.roads} terrain={model.terrain} night={night}/>}
        {layers.trees && <Trees trees={model.trees} terrain={model.terrain}/>}
        {layers.buildings && model.buildings.filter(b=>!b.proposed).map((b)=><Building key={b.id} building={b} terrain={model.terrain} heightFallback={unknownHeight} selected={selected?.id===b.id} onSelect={onSelect} onDrawPoint={site.drawing?site.onAddPoint:null}/>)}
        {design.massing && <Massing {...design.massing} terrain={model.terrain}/>}
        {design.imported && <ImportedDesign {...design.imported} terrain={model.terrain} locked={site.drawing||drawingArea}/>}
        {site.closed && <SiteBoundaryMesh points={site.points} terrain={model.terrain}/>}
        {layers.buildings && facade?.buildingId && model.buildings.filter(b=>String(b.id)===String(facade.buildingId)).map(b=><AnchoredFacade key={'facade-'+b.id} building={b} result={facade.result} terrain={model.terrain} fallbackHeight={unknownHeight} reliefMeters={facade.reliefMeters} panelRef={panelRef}/>)}
      </>}
    </group>
    {model && contours && <ContourEmphasis contours={contours} radius={radius}/>}
    {model && <ProjectSite {...site} terrain={model.terrain}/>}
    {!model && <Grid args={[1000,1000]} cellSize={50} sectionSize={100} sectionColor="#a0aeb5" cellColor="#ced6d9" fadeDistance={1800} infiniteGrid/>}
    <OrbitControls makeDefault target={[0,0,0]} minDistance={20} maxDistance={6000} maxPolarAngle={Math.PI/2-0.02}/>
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
  const [layers,setLayers]=useState({buildings:true,roads:true,terrain:true,topography:true,trees:true});
  const [analysisLayers,setAnalysisLayers]=useState({solar:true,wind:true,shadows:true,runoff:false});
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
  const [contourChoice,setContourChoice]=useState('auto');
  const elevation=useMemo(()=>elevationRange(model?.terrain),[model]);
  // Offer only intervals that give a readable number of lines on this site.
  const contourOptions=CONTOUR_INTERVALS.filter(i=>elevation&&elevation.relief/i<=120);
  const autoInterval=contourOptions.find(i=>elevation.relief/i<=25)??100;
  const contourInterval=contourOptions.includes(Number(contourChoice))?Number(contourChoice):autoInterval;
  const contours=useMemo(()=>layers.topography&&elevation?buildContours(model.terrain,contourInterval):null,[layers.topography,elevation,model,contourInterval]);
  const [sitePoints,setSitePoints]=useState([]);
  const [drawingSite,setDrawingSite]=useState(false);
  const [clearSite,setClearSite]=useState({buildings:true,trees:true});
  const panelRef=useRef();
  const siteClosed=!drawingSite && sitePoints.length>=3;
  const siteMetrics=useMemo(()=>polygonMetrics(sitePoints),[sitePoints]);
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
  const [massing,setMassing]=useState({setback:6,floors:4,floorHeight:3.5});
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
  const [customRain,setCustomRain]=useState(100);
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
  const runoffGrid=useMemo(()=>showRunoff&&coverAfter?runoffMap(coverAfter,unmapped,soilShares,rainDepth,model.location.radius_m):null,[showRunoff,coverAfter,unmapped,soilShares,rainDepth,model]);
  const flow=useMemo(()=>{const a=runoffGrid&&flowAccumulation(model.terrain,runoffGrid);return a&&{...a,h:model.terrain.elevations_m};},[runoffGrid,model]);
  const treesNow=siteModel?.trees?.length??0;
  // Results computed for a different set of buildings would be misleading.
  useEffect(()=>{setAnalysisResult(null);setFocusedAnalysis(null);setFocusBuildingIds([]);},[siteModel]);

  const [unknownHeight,setUnknownHeight]=useState(10);
  const phase=useMemo(()=>dayPhase(model,solarHour,solarDate),[model,solarHour,solarDate]);
  const sunUp=phase.altitude>0;
  const mapHour=solarMode==='hour'?solarHour:0; // the whole-day map does not depend on the hour
  const solarMapData=useMemo(()=>analysisLayers.solar&&siteModel&&sourceMode==='address'&&(solarMode==='day'||sunUp)?solarMap({terrain:siteModel.terrain,buildings:siteModel.buildings,trees:layers.trees?(siteModel.trees||[]):[],unknownHeight,radius:siteModel.location.radius_m,latitude:siteModel.location.lat,hour:mapHour,date:solarDate,mode:solarMode}):null,[analysisLayers.solar,siteModel,sourceMode,layers.trees,unknownHeight,mapHour,sunUp,solarDate,solarMode]);
  const [playing,setPlaying]=useState(false);
  useEffect(()=>{if(!playing)return;const id=setInterval(()=>setSolarHour(h=>(h+.25)%24),140);return()=>clearInterval(id);},[playing]);
  const times=model?.location?sunTimes(model.location.lat,solarDate):null;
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
  function startSite(){setSitePoints([]);setDrawingSite(true);setDrawingArea(false);setSelected(null);setError('');}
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
  async function generate(event) {
    event.preventDefault(); setLoading(true);setError('');setSelected(null);setFacadeBuildingId(null);setFacadeResult(null);
    try {
      const response=await fetch(apiUrl('/api/generate'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({address,radius_m:radius, ...layers})});
      const data=await readApiResponse(response);
      if(!response.ok) throw new Error(typeof data.detail==='string'?data.detail:`HTTP ${response.status}`);
      // Keep the boundary when the same place is regenerated; it is relative to the site center.
      if(data.location.lat!==model?.location.lat||data.location.lon!==model?.location.lon){clearSiteBoundary();setPlacement(old=>({...old,east:0,north:0}));}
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
      const response = await fetch(apiUrl('/api/simulate'), {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model:siteModel, weather_file:weatherResult?.filename || null, run_energyplus:true, run_radiance:true, solar_hour:solarHour})});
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
      const response = await fetch(apiUrl('/api/analyze-focused'), {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model:siteModel, scope:focusScope, building_ids:focusBuildingIds, center_east_m:Number(focusEast), center_north_m:Number(focusNorth), width_m:Number(focusWidth), depth_m:Number(focusDepth), polygon:drawingPoints, grid_size:focusScope === 'all' ? 18 : 28, solar_hour:solarHour})});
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
      const data=await exporter.parseAsync(sceneRef.current,{binary:true,onlyVisible:true});
      const url=URL.createObjectURL(new Blob([data],{type:'model/gltf-binary'}));
      const a=document.createElement('a');a.href=url;a.download='site2model-umd.glb';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch (e) {setError('GLB export failed: '+e.message);}
  }
  function exportJSON() {
    if (!model) return;
    const blob=new Blob([JSON.stringify({...model,viewer_unknown_building_height_m:unknownHeight,contour_interval_m:contours?contourInterval:null,storm_runoff:runoffResult?{method:'USDA NRCS Curve Number (TR-55), area-weighted runoff; event volume only',rainfall_24h_mm:rainDepth,return_period_years:storms&&storms[storm]?Number(storm):null,soil_group_shares:soilShares,study_area:runoffResult.study,project_site_before:runoffResult.siteBefore,project_site_after:runoffResult.siteAfter}:null,project_site: siteClosed ? {outline:sitePoints,area_m2:Number(siteMetrics.area.toFixed(1)),perimeter_m:Number(siteMetrics.perimeter.toFixed(1)),cleared_building_ids:clearSite.buildings?siteContents.buildings.map(b=>b.id):[],cleared_tree_ids:clearSite.trees?siteContents.trees.map(t=>t.id):[],notes:'Outline is [east, north] in meters from the local origin, drawn by the user; not a legal parcel boundary'} : null,proposed_design: designMode==='massing'&&massingOutlines.length ? {type:'massing',outlines:massingOutlines,setback_m:massing.setback,floors:massing.floors,floor_height_m:massing.floorHeight,height_m:Number((massing.floors*massing.floorHeight).toFixed(2)),footprint_area_m2:Number(footprintArea.toFixed(1)),total_floor_area_m2:Number((footprintArea*massing.floors).toFixed(1))} : designMode==='import'&&importedDesign ? {type:'imported_model',filename:importedFile.name,units:importOptions.units,z_up:importOptions.zUp,east_m:placement.east,north_m:placement.north,rotation_deg_counterclockwise:placement.rotation,elevation_offset_m:placement.elevation,height_m:Number(importedDesign.size.y.toFixed(2)),analysis_outline:proposedBuildings[0]?.outline||null,notes:'Analyses use the outer outline extruded to full height, not the detailed mesh'} : null,attached_facade: facadeResult ? {building_id:facadeBuildingId,photo_filename:photoFiles[activePhoto]?.name||null,method:facadeResult.method_label,visual_relief_strength:facadeRelief,geometrically_calibrated:false,notes:'Unregistered photograph; longest OSM footprint edge; visual 2.5D approximation only'} : null},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob); const a=document.createElement('a');a.href=url;a.download='site2model-geodata.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const unknownCount=model?.buildings.filter(b=>b.height_m===null).length ?? 0;
  return <div className="app">
    {report && model && groundCover && <ReportPage initialTab={report} onClose={()=>setReport(null)} model={model} siteModel={siteModel} groundCover={groundCover} soilShares={soilShares} mappedSoil={mappedSoil} storms={storms} stormKey={storm} rainDepth={rainDepth} coverAfter={coverAfter} unmapped={unmapped} sitePoints={sitePoints} siteClosed={siteClosed} siteMetrics={siteMetrics} unknownHeight={unknownHeight} includeTrees={layers.trees} solarDate={solarDate} solarHour={solarHour} elevation={elevation}
      design={designMode==='massing'&&massingOutlines.length?{value:`${massing.floors} floors · ${(massing.floors*massing.floorHeight).toFixed(1)} m`,note:`FAR ${(footprintArea*massing.floors/siteMetrics.area).toFixed(2)} · ${Math.round(footprintArea*massing.floors).toLocaleString()} m² floor area`}:designMode==='import'&&importedDesign?{value:importedFile.name,note:`${importedDesign.size.x.toFixed(0)} × ${importedDesign.size.z.toFixed(0)} × ${importedDesign.size.y.toFixed(0)} m`}:null}/>}
    <aside className="sidebar">
      <div className="brand"><span className="brandIcon">▧</span><div><strong>Site2Model <em>AI</em></strong><small>ARCHITECTURAL CONTEXT GENERATOR</small></div></div>
      {sourceMode==='address' && <nav className="sideTabs" role="tablist">{[['site','1','Site'],['design','2','Design'],['analysis','3','Analysis']].map(([k,n,label])=><button key={k} type="button" role="tab" aria-selected={sideTab===k} className={sideTab===k?'on':''} disabled={k!=='site'&&!model} title={k!=='site'&&!model?'Generate a 3D site first':''} onClick={()=>setSideTab(k)}><i>{n}</i>{label}</button>)}</nav>}
      {sourceMode==='address' ? <form onSubmit={generate}>{(sideTab==='site'||!model) && <>
        <label htmlFor="address">SITE ADDRESS</label><input id="address" value={address} onChange={e=>setAddress(e.target.value)} placeholder="Address or landmark" required/>
        <label htmlFor="radius">STUDY RADIUS</label><select id="radius" value={radius} onChange={e=>setRadius(Number(e.target.value))}><option value={250}>250 meters</option><option value={500}>500 meters</option><option value={1000}>1,000 meters</option></select>
        <label>MODEL LAYERS</label><div className="layerList">{Object.entries(layers).map(([name,enabled])=><label className="layer" key={name}><input type="checkbox" checked={enabled} onChange={()=>toggle(name)}/><span>{name[0].toUpperCase()+name.slice(1)}</span></label>)}</div>
        {model && layers.topography && (elevation ? <><label htmlFor="contourInterval">CONTOUR INTERVAL</label><select id="contourInterval" value={contourOptions.includes(Number(contourChoice))?contourChoice:'auto'} onChange={e=>setContourChoice(e.target.value)}><option value="auto">Automatic ({autoInterval} m)</option>{contourOptions.map(i=><option key={i} value={i}>{i} m</option>)}</select></> : <p className="dataNote">No elevation data for this model. Keep Topography checked and generate the site again.</p>)}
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
            <div className="analysisCard"><div><span>Site area</span><b>{Math.round(siteMetrics.area).toLocaleString()} m²</b></div><div><span>Perimeter</span><b>{Math.round(siteMetrics.perimeter).toLocaleString()} m</b></div></div>
            <div className="layerList">{['buildings','trees'].map(name=><label className="layer" key={name}><input type="checkbox" checked={clearSite[name]} onChange={()=>setClearSite(old=>({...old,[name]:!old[name]}))}/><span>Clear existing {name} ({siteContents[name].length})</span></label>)}</div>
          </>}
        </section>}
        </>}
        {model && sideTab==='design' && <section className="siteAnalysisPanel designPanel">
          <h3>Building design</h3>
          <select aria-label="Building design type" value={designMode} onChange={e=>setDesignMode(e.target.value)}><option value="none">No design</option><option value="massing">Simple massing</option><option value="import">Upload my own model (.glb)</option></select>
          {designMode==='massing' && (!siteClosed ? <p className="dataNote">Draw a site boundary above to create the massing.</p> : <>
            <label htmlFor="setback">SETBACK: {massing.setback} m</label><input id="setback" type="range" min="0" max="50" step="0.5" value={massing.setback} onChange={e=>setMassing(old=>({...old,setback:Number(e.target.value)}))}/>
            <label htmlFor="floors">NUMBER OF FLOORS: {massing.floors}</label><input id="floors" type="range" min="1" max="60" step="1" value={massing.floors} onChange={e=>setMassing(old=>({...old,floors:Number(e.target.value)}))}/>
            <label htmlFor="floorHeight">FLOOR HEIGHT: {massing.floorHeight} m</label><input id="floorHeight" type="range" min="2.5" max="6" step="0.1" value={massing.floorHeight} onChange={e=>setMassing(old=>({...old,floorHeight:Number(e.target.value)}))}/>
            {massingOutlines.length ? <div className="analysisCard"><div><span>Total floor area</span><b>{Math.round(footprintArea*massing.floors).toLocaleString()} m²</b></div><div><span>Footprint</span><b>{Math.round(footprintArea).toLocaleString()} m²</b></div><div><span>Building height</span><b>{(massing.floors*massing.floorHeight).toFixed(1)} m</b></div><div><span>Site coverage</span><b>{(footprintArea/siteMetrics.area*100).toFixed(0)}%</b></div><div><span>Floor area ratio (FAR)</span><b>{(footprintArea*massing.floors/siteMetrics.area).toFixed(2)}</b></div></div> : <p className="dataNote">This setback leaves no room for a building. Reduce it.</p>}
          </>)}
          {designMode==='import' && <>
            <div className="weatherUpload"><label htmlFor="designFile">GLB FROM RHINO OR BLENDER</label><input id="designFile" type="file" accept=".glb,model/gltf-binary" onChange={importDesign}/></div>
            {importedDesign && <>
              <div className="analysisCard"><div><span>File</span><b>{importedFile.name}</b></div><div><span>Width × depth</span><b>{importedDesign.size.x.toFixed(1)} × {importedDesign.size.z.toFixed(1)} m</b></div><div><span>Height</span><b>{importedDesign.size.y.toFixed(1)} m</b></div></div>
              {(Math.max(importedDesign.size.x,importedDesign.size.z)>1000||Math.max(importedDesign.size.x,importedDesign.size.y,importedDesign.size.z)<2) && <p className="dataNote">This size looks unusual for a building. Check the file units below.</p>}
              <p className="dataNote">Drag the model in the 3D view to move it, or type a position.</p>
              <label htmlFor="designRotation">ROTATION: {placement.rotation}°</label><input id="designRotation" type="range" min="-180" max="180" step="1" value={placement.rotation} onChange={e=>setPlacement(old=>({...old,rotation:Number(e.target.value)}))}/>
              <div className="focusFields">
                <NumberField label="EAST (m)" value={placement.east} onChange={east=>setPlacement(old=>({...old,east}))}/>
                <NumberField label="NORTH (m)" value={placement.north} onChange={north=>setPlacement(old=>({...old,north}))}/>
                <NumberField label="RAISE / LOWER (m)" step={.1} value={placement.elevation} onChange={elevation=>setPlacement(old=>({...old,elevation}))}/>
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
          <div className="layerList">{Object.entries(analysisLayers).map(([name,enabled])=><label className="layer" key={name}><input type="checkbox" checked={enabled} onChange={()=>toggleAnalysis(name)}/><span>{name === 'solar' ? 'Solar radiation' : name === 'wind' ? 'Wind direction' : name === 'runoff' ? 'Storm runoff' : 'Shadowing'}</span></label>)}</div>
          <label htmlFor="solarDay">DATE</label><input id="solarDay" type="date" className="dateInput" value={solarDay} onChange={e=>e.target.value&&setSolarDay(e.target.value)}/>
          <label htmlFor="solarHour">SOLAR TIME: {String(Math.floor(solarHour)).padStart(2,'0')}:{String(Math.round(solarHour%1*60)).padStart(2,'0')} <span className={`phaseTag ${phase.label.split(' ')[0].toLowerCase()}`}>{phase.label}</span></label>
          <div className="timeRow"><button type="button" className="playButton" aria-label={playing?'Pause the day':'Play the day'} onClick={()=>setPlaying(p=>!p)}>{playing?'❚❚':'▶'}</button><input id="solarHour" type="range" min="0" max="23.75" step=".25" value={solarHour} onChange={e=>{setPlaying(false);setSolarHour(Number(e.target.value));}}/></div>
          <div className="timePresets">{[['Sunrise',times?.sunrise],['Noon',12],['Sunset',times?.sunset],['Night',22]].map(([label,h])=>h!=null&&<button type="button" key={label} onClick={()=>{setPlaying(false);setSolarHour(Math.round(h*4)/4);}}>{label}{label.startsWith('Sun')?` ${Math.floor(h)}:${String(Math.round(h%1*60)).padStart(2,'0')}`:''}</button>)}</div>
          {analysisLayers.solar && solarMode==='hour' && !sunUp && <div className="solarLegend nightNote"><div className="modeSwitch">{[['hour','At this time'],['day','Whole day']].map(([m,label])=><button type="button" key={m} className={solarMode===m?'on':''} onClick={()=>setSolarMode(m)}>{label}</button>)}</div><p className="dataNote">The sun is below the horizon, so there is no solar radiation now. Choose Whole day to see the daily total.</p></div>}
          {analysisLayers.solar && solarMapData && <div className="solarLegend">
            <div className="modeSwitch">{[['hour','At this time'],['day','Whole day']].map(([m,label])=><button type="button" key={m} className={solarMode===m?'on':''} onClick={()=>setSolarMode(m)}>{label}</button>)}</div>
            <div className="vizTitle">Solar radiation on the ground ({solarMapData.unit})</div>
            <div className="gradient" style={{background:`linear-gradient(90deg,${SOLAR_RAMP.join(',')})`}}/>
            <div className="gradientScale"><span>0</span><span>{(solarMapData.scale/2).toFixed(solarMode==='day'?1:0)}</span><span>{solarMapData.scale.toFixed(solarMode==='day'?1:0)}</span></div>
            <div className="solarStats"><span>Study area average</span><b>{solarMapData.mean.toFixed(solarMode==='day'?2:0)} {solarMapData.unit}</b></div>
            {solarMode==='day' && <div className="solarStats"><span>Hours of sun</span><b>{solarMapData.sunHours.toFixed(1)} h</b></div>}
            <p className="dataNote">Clear-sky estimate on the ground, shaded by terrain, buildings and trees. Roofs are not shown. Dark red = full sun.</p>
            <button type="button" className="reportLink" onClick={()=>setReport('sun')}>Open sun &amp; shade report →</button>
          </div>}
          <label htmlFor="windDirection">WIND DIRECTION: {windDirection}°</label><input id="windDirection" type="range" min="0" max="359" step="1" value={windDirection} onChange={e=>setWindDirection(Number(e.target.value))}/>
          {model?.wind && <p className="dataNote">{model.wind.status === 'available' ? `Live wind: ${model.wind.speed_kmh} km/h at 10 m · ${model.wind.observed_at || 'current'} · ${model.wind.source}` : model.wind.message}</p>}
          <div className="focusAnalysis">
            <h3>Focused analysis</h3>
            <label htmlFor="focusScope">TARGET</label>
            <select id="focusScope" value={focusScope} onChange={e=>setFocusScope(e.target.value)}><option value="all">Entire study area</option><option value="buildings">Selected buildings</option><option value="area">Custom area</option></select>
            {focusScope === 'buildings' && <div className="buildingChoices">{siteModel?.buildings?.slice(0,40).map(building=><label className="layer" key={building.id}><input type="checkbox" checked={focusBuildingIds.includes(building.id)} onChange={e=>setFocusBuildingIds(old=>e.target.checked?[...old,building.id]:old.filter(id=>id!==building.id))}/><span>{building.name || `Building ${building.id}`}</span></label>)}</div>}
            {focusScope === 'area' && <div className="focusFields"><button type="button" className="secondary drawButton" onClick={()=>{if(drawingSite)clearSiteBoundary();setDrawingArea(true);setDrawingPoints([]);setFocusedAnalysis(null)}}>{drawingArea ? 'Click points in the scene…' : 'Draw polygon area'}</button><button type="button" className="secondary" onClick={()=>setDrawingPoints(old=>old.slice(0,-1))} disabled={!drawingPoints.length}>Undo point</button><button type="button" className="secondary" onClick={()=>{setDrawingPoints([]);setDrawingArea(false)}} disabled={!drawingPoints.length}>Clear polygon</button><span className="dataNote">{drawingPoints.length >= 3 ? `${drawingPoints.length} points ready` : 'Click at least 3 points on the 3D ground plane.'}</span></div>}
            <button type="button" className="secondary" onClick={runFocusedAnalysis} disabled={loading || !model || (focusScope === 'area' && drawingPoints.length < 3)}>{loading ? 'Analyzing target…' : 'Analyze selected target'}</button>
            {focusedAnalysis && <div className="analysisCard"><h3>Focused result</h3><div><span>Solar grid</span><b>{focusedAnalysis.grid_size} × {focusedAnalysis.grid_size}</b></div><div><span>Solar method</span><b>screening</b></div><div><span>CFD</span><b>{focusedAnalysis.cfd.status}</b></div><p className="methodNote">{focusedAnalysis.cfd.message}</p></div>}
          </div>
          <div className="analysisLegend"><span>Low solar</span><i></i><span>High solar</span></div>
          <button type="button" className="secondary" onClick={runValidatedAnalysis} disabled={loading || !model}>{loading ? 'Running engines…' : 'Run EnergyPlus + Radiance'}</button>
          <button type="button" className="secondary" onClick={downloadWeather} disabled={loading || !model}>{loading ? 'Downloading weather…' : 'Download nearest Ladybug EPW'}</button>
          {weatherResult?.status === 'downloaded' && <p className="dataNote">EPW ready: {weatherResult.station} · {weatherResult.distance_km} km away · {weatherResult.filename}</p>}
          {weatherResult?.status === 'manual_required' && <div className="analysisCard"><p className="methodNote">{weatherResult.message}</p><p className="dataNote">Use the site coordinates in EPWMap: {weatherResult.latitude.toFixed(5)}, {weatherResult.longitude.toFixed(5)}.</p><button type="button" className="secondary" onClick={openWeatherMap}>Open Ladybug EPWMap</button></div>}
          <div className="weatherUpload"><label htmlFor="epwFile">UPLOAD EPW FROM EPWMAP</label><input id="epwFile" type="file" accept=".epw,application/vnd.epw" onChange={e=>setEpwFile(e.target.files?.[0] || null)}/>{epwFile && weatherResult?.status !== 'uploaded' && <p className="dataNote">Selected: {epwFile.name}. Click “Use uploaded EPW” to send it to the backend.</p>}<button type="button" className="secondary" onClick={uploadWeather} disabled={loading || !epwFile}>{loading ? 'Uploading EPW…' : 'Use uploaded EPW'}</button>{weatherResult?.status === 'uploaded' && <div className="weatherSuccess" role="status"><strong>EPW ready</strong><span>{weatherResult.filename} uploaded successfully and ready for EnergyPlus and Radiance.</span></div>}</div>
          {analysisResult && <div className="analysisCard"><h3>{analysisResult.status === 'completed' ? 'Validated engine run' : 'Engine run needs attention'}</h3><div><span>EnergyPlus</span><b>{analysisResult.energyplus?.status || 'not run'}</b></div><div><span>Radiance</span><b>{analysisResult.radiance?.status || 'not run'}</b></div><p className="methodNote">{analysisResult.energyplus?.message || analysisResult.radiance?.message || 'Results were produced by the configured local engines.'}</p></div>}
        </section>}
        {(sideTab==='site'||!model) && <>
        <label htmlFor="height">UNKNOWN BUILDING HEIGHT: {unknownHeight} m</label><input id="height" type="range" min="3" max="35" step="1" value={unknownHeight} onChange={e=>setUnknownHeight(Number(e.target.value))}/>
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
      {sourceMode==='address' && model && sideTab==='site' && <section className="stats"><h3>Model summary</h3><div><span>Buildings</span><b>{model.metadata.building_count}</b></div><div><span>Road segments</span><b>{model.metadata.road_count}</b></div><div><span>Number of trees</span><b>{model.metadata.tree_status==='available' ? treesNow.toLocaleString()+(treesNow<model.metadata.tree_count?` (${(model.metadata.tree_count-treesNow).toLocaleString()} cleared)`:'') : model.metadata.tree_status}</b></div><div><span>Tree source</span><b>{{canopy_map:'canopy map + OSM',osm_only:'OSM only',disabled:'off'}[model.metadata.tree_source]}</b></div><div><span>Unknown heights</span><b>{unknownCount}</b></div><div><span>Projection</span><b>{model.location.projected_crs}</b></div><div><span>Terrain</span><b>{TERRAIN_LABELS[model.terrain.status]||model.terrain.status}</b></div>{elevation && <><div><span>Elevation</span><b>{elevation.low.toFixed(1)}–{elevation.high.toFixed(1)} m</b></div><div><span>Height difference</span><b>{elevation.relief.toFixed(1)} m</b></div></>}<p>{model.terrain.resolution_note}</p><button type="button" className="reportLink" onClick={()=>setReport('summary')}>Open site summary with charts →</button></section>}
      {sourceMode==='address' && model && sideTab==='analysis' && <section className="stats">{runoffResult && <div className="runoff">
        <h3>Storm runoff</h3>
        <button type="button" className="reportLink" onClick={()=>setReport('runoff')}>Open runoff report with diagrams →</button>
        <label htmlFor="storm">24-HOUR STORM</label>
        <select id="storm" value={storms&&storms[storm]?storm:'custom'} onChange={e=>setStorm(e.target.value)}>{storms && Object.entries(storms).filter(([y])=>Number(y)<=100).map(([y,mm])=><option key={y} value={y}>{y}-year storm ({mm} mm)</option>)}<option value="custom">Custom rainfall</option></select>
        {!(storms&&storms[storm]) && <><label htmlFor="customRain">RAINFALL: {customRain} mm</label><input id="customRain" type="range" min="5" max="400" step="5" value={customRain} onChange={e=>setCustomRain(Number(e.target.value))}/></>}
        <label htmlFor="soil">SOIL DRAINAGE GROUP</label>
        <select id="soil" value={soilChoice} onChange={e=>setSoilChoice(e.target.value)}><option value="auto">{mappedSoil?`USDA soil map (${Object.entries(mappedSoil).filter(([,s])=>s>=.005).map(([g,s])=>`${g} ${Math.round(s*100)}%`).join(', ')})`:'Assumed: C (no soil data)'}</option><option value="A">A – drains fast (sand)</option><option value="B">B – moderate</option><option value="C">C – slow</option><option value="D">D – very slow (clay)</option></select>
        <div><span>Study area runoff</span><b>{Math.round(runoffResult.study.volume_m3).toLocaleString()} m³</b></div>
        <RunoffCharts result={runoffResult} rain={rainDepth} showMap={analysisLayers.runoff} onToggleMap={()=>toggleAnalysis('runoff')} hasFlow={!!flow}/>
        {runoffResult.siteBefore && <>
          <h3>Project site: before → after</h3>
          <div><span>Trees</span><b>{siteContents.trees.length} → {siteContents.trees.length-(clearSite.trees?siteContents.trees.length:0)}</b></div>
          <div><span>Paved and roofed</span><b>{Math.round(runoffResult.siteBefore.paved_m2/runoffResult.siteBefore.area_m2*100)}% → {Math.round(runoffResult.siteAfter.paved_m2/runoffResult.siteAfter.area_m2*100)}%</b></div>
          <div><span>Runoff</span><b>{Math.round(runoffResult.siteBefore.volume_m3).toLocaleString()} → {Math.round(runoffResult.siteAfter.volume_m3).toLocaleString()} m³</b></div>
          <div><span>Change</span><b>{(d=>`${d>0?'+':''}${d.toLocaleString()} m³`)(Math.round(runoffResult.siteAfter.volume_m3-runoffResult.siteBefore.volume_m3))}</b></div>
        </>}
        <p>USDA Curve Number estimate of total storm volume; not peak flow or a drainage design.{!model.hydrology?.impervious && ' Paved area counts only mapped buildings and roads here, so runoff may be underestimated.'}</p>
      </div>}{model.metadata.osm_note && <p className="warning">{model.metadata.osm_note}</p>}</section>}
      <div className="asideBottom">
        {sourceMode==='address' ? <>
          <button disabled={!model || viewMode !== 'massing'} onClick={exportGLB}>Export site + attached façade (.glb)</button>
          <button disabled={!model || viewMode !== 'massing'} onClick={exportJSON}>Export geometry + metadata (.json)</button>
          <p>© OpenStreetMap contributors (ODbL). Terrain: AWS Terrain Tiles (USGS 3DEP, SRTM and others). Trees: Meta / WRI Canopy Height Map and OSM. Runoff: NOAA Atlas 14, USDA SSURGO, NLCD.</p>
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
        {viewMode==='massing' ? <Scene phase={phase} solarMapData={solarMapData} solarDate={solarDate} runoffViz={{map:runoffGrid,acc:flow,rain:rainDepth}} contours={contours} design={{massing:massingOutlines.length?{outlines:massingOutlines,floors:massing.floors,floorHeight:massing.floorHeight}:null,imported:designMode==='import'&&importedDesign?{object:importedDesign.object,placement,onMove:p=>setPlacement(old=>({...old,...p}))}:null}} site={{points:sitePoints,drawing:drawingSite,closed:siteClosed,onAddPoint:addSitePoint,onFinish:finishSite}} model={siteModel} layers={layers} analysisLayers={analysisLayers} solarHour={solarHour} windDirection={windDirection} unknownHeight={unknownHeight} selected={selected} onSelect={setSelected} sceneRef={sceneRef} facade={facadeResult ? {buildingId:facadeBuildingId,result:facadeResult,reliefMeters:facadeRelief}:null} panelRef={panelRef} focusedAnalysis={focusedAnalysis} drawingArea={drawingArea} drawingPoints={drawingPoints} onAddAreaPoint={point=>setDrawingPoints(old=>[...old,point])}/> : <ImageScene result={imageResult} depthScale={depthScale} meshRef={imageMeshRef}/>}
        {viewMode === 'massing' && !model && <div className="prompt"><span>◈</span><h2>Your site, in three dimensions.</h2><p>Enter an address to generate real-data urban context.</p></div>}
        {viewMode === 'image' && !imageResult && <div className="prompt"><span>◈</span><h2>Photo to interactive 3D.</h2><p>Upload your own building photograph, then select quick relief or AI depth estimation.</p></div>}
        {viewMode === 'massing' && selected && <div className="selection"><button className="close" onClick={()=>setSelected(null)}>×</button><b>{selected.name||`OSM building ${selected.id}`}</b><div>Height: {selected.height_m===null?`${unknownHeight} m (visual assumption)`:`${selected.height_m.toFixed(1)} m`}</div><small>Source: {selected.height_source.replaceAll('_',' ')}</small></div>}
        <div className="hint">DRAG TO ORBIT · SCROLL TO ZOOM · RIGHT-DRAG TO PAN {viewMode==='massing'?drawingSite?'· CLICK TO ADD SITE CORNERS':'· CLICK A BUILDING':'· DEPTH IS APPROXIMATE'}</div>
      </div>
    </main>
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);
