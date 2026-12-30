// Exploring beyond the generated site: a live street map around it, draped on real
// elevation, and a pin that can be dropped anywhere to start a new site.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { localProjection, tileAt, tileCorner } from './geo.js';
import { feet, meters, radiusFt } from './units.js';

const MAP_URL = import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const HEIGHT_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'; // same source as the site terrain
const HEIGHT_ZOOM = 15, CELLS = 16;
const url = (template, z, x, y) => template.replace('{z}',z).replace('{x}',x).replace('{y}',y);

const heightTiles = new Map(); // key -> {promise, data}
function heightTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!heightTiles.has(key)) {
    const entry = {data:null};
    entry.promise = new Promise((resolve, reject) => { const image = new Image(); image.crossOrigin = 'anonymous'; image.onload = () => resolve(image); image.onerror = reject; image.src = url(HEIGHT_URL, z, x, y); }).then(image => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const c = canvas.getContext('2d', {willReadFrequently:true}); c.drawImage(image, 0, 0);
      const rgba = c.getImageData(0, 0, 256, 256).data;
      return entry.data = Float32Array.from({length:65536}, (_,i) => rgba[i*4]*256+rgba[i*4+1]+rgba[i*4+2]/256-32768);
    }).catch(() => { heightTiles.delete(key); return null; });
    heightTiles.set(key, entry);
    if (heightTiles.size > 200) heightTiles.delete(heightTiles.keys().next().value);
  }
  return heightTiles.get(key);
}
const sample = (data, u, v) => data[Math.min(255, Math.floor(v*256))*256 + Math.min(255, Math.floor(u*256))];

function MapTile({ z, x, y, projection, datum, drop, clip, tint, onClick }) {
  const [tile, setTile] = useState(null);
  useEffect(() => {
    let live = true, made;
    const up = 2**Math.max(0, z-HEIGHT_ZOOM), hx = Math.floor(x/up), hy = Math.floor(y/up);
    const picture = new THREE.TextureLoader().setCrossOrigin('anonymous').loadAsync(url(MAP_URL, z, x, y));
    const heights = datum == null ? null : heightTile(Math.min(z, HEIGHT_ZOOM), hx, hy).promise;
    Promise.all([picture, heights]).then(([map, data]) => {
      if (!live) { map.dispose(); return; }
      map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
      const positions = [], uv = [], index = [];
      for (let r=0; r<=CELLS; r++) for (let c=0; c<=CELLS; c++) {
        const [e,n] = projection.toLocal(...tileCorner(x+c/CELLS, y+r/CELLS, z));
        const h = data ? sample(data, (x+c/CELLS)/up-hx, (y+r/CELLS)/up-hy)-datum : 0;
        positions.push(e, h-drop, -n); uv.push(c/CELLS, 1-r/CELLS);
        if (r < CELLS && c < CELLS) { const a = r*(CELLS+1)+c, b = a+CELLS+1; index.push(a,b,a+1, a+1,b,b+1); }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geometry.setIndex(index);
      made = {map, geometry}; setTile(made);
    }).catch(() => {}); // a missing tile leaves the coarser map below it visible
    return () => { live = false; made?.map.dispose(); made?.geometry.dispose(); };
  }, [z, x, y, projection, datum, drop]);
  return tile && <mesh geometry={tile.geometry} onClick={onClick}><meshBasicMaterial map={tile.map} color={tint} side={THREE.DoubleSide} clippingPlanes={clip} clipIntersection/></mesh>;
}

// Streams tiles around the point the camera looks at. hole = half-width of the site square to leave open.
export function SurroundingMap({ center, datum, hole, night, onPick }) {
  const projection = useMemo(() => localProjection(center.lat, center.lon), [center.lat, center.lon]);
  const {gl, camera, controls} = useThree();
  const [tiles, setTiles] = useState([]);
  const state = useRef({key:'', frame:0});
  useEffect(() => { gl.localClippingEnabled = true; }, [gl]);
  useEffect(() => { state.current.key = ''; }, [projection]);
  // A point is cut away only when it is behind all four planes, i.e. inside the site square.
  const clip = useMemo(() => hole ? [[1,0],[-1,0],[0,1],[0,-1]].map(([x,z]) => new THREE.Plane(new THREE.Vector3(x,0,z), -hole)) : null, [hole]);
  useFrame(() => {
    if (!controls?.target) return;
    const target = controls.target, [lat, lon] = projection.toLatLon(target.x, -target.z);
    // Follow the ground outside the site so that hills do not swallow the camera.
    let ground = 0;
    if (datum != null && hole && Math.max(Math.abs(target.x), Math.abs(target.z)) > hole) {
      const [tx,ty] = tileAt(lat, lon, HEIGHT_ZOOM), data = heightTiles.get(`${HEIGHT_ZOOM}/${Math.floor(tx)}/${Math.floor(ty)}`)?.data;
      ground = data ? sample(data, tx%1, ty%1)-datum : target.y;
    }
    const rise = (ground-target.y)*.08;
    if (Math.abs(rise) > .01) { target.y += rise; camera.position.y += rise; }
    if (state.current.frame++ % 12) return;
    const pixel = camera.position.distanceTo(target)/500; // meters per map pixel worth loading
    const z = Math.max(12, Math.min(17, Math.floor(Math.log2(156543*Math.cos(lat*Math.PI/180)/pixel))));
    const around = (zoom, reach) => { const [x,y] = tileAt(lat, lon, zoom).map(Math.floor), list = []; for (let i=-reach; i<=reach; i++) for (let j=-reach; j<=reach; j++) list.push([zoom, x+i, y+j]); return list; };
    const key = [z, ...tileAt(lat, lon, z).map(Math.floor)].join();
    if (key === state.current.key) return;
    state.current.key = key;
    setTiles([...around(z-3, 2).map(t => [...t, 12]), ...around(z, 3).map(t => [...t, .5])]);
  });
  const tint = useMemo(() => new THREE.Color('#ffffff').lerp(new THREE.Color('#2a3346'), night*.85), [night]);
  const pick = onPick && (e => { e.stopPropagation(); if (e.delta <= 4) onPick(e.point); });
  return <group name="Surrounding map">{tiles.map(([z,x,y,drop]) => <MapTile key={`${z}/${x}/${y}`} z={z} x={x} y={y} projection={projection} datum={datum} drop={drop} clip={clip} tint={tint} onClick={pick}/>)}</group>;
}

export function PinMarker({ pin, radius }) {
  const group = useRef();
  const ring = useMemo(() => Array.from({length:97}, (_,i) => [Math.cos(i/48*Math.PI)*radius, 0, Math.sin(i/48*Math.PI)*radius]), [radius]);
  // The pin keeps about the same size on screen at any zoom.
  useFrame(({camera}) => { const g = group.current; if (g) g.scale.setScalar(Math.max(2, camera.position.distanceTo(g.parent.position)*.012)); });
  return <group position={[pin.point.x, pin.point.y, pin.point.z]}>
    <Line points={ring} color="#d9381e" lineWidth={3} depthTest={false} renderOrder={10}/>
    <group ref={group}>
      <mesh position={[0,1.6,0]} rotation={[Math.PI,0,0]} renderOrder={11}><coneGeometry args={[.75,3.2,20]}/><meshBasicMaterial color="#d9381e" depthTest={false} transparent/></mesh>
      <mesh position={[0,3.6,0]} renderOrder={11}><sphereGeometry args={[1.15,20,16]}/><meshBasicMaterial color="#d9381e" depthTest={false} transparent/></mesh>
      <mesh position={[0,3.6,0]} renderOrder={12}><sphereGeometry args={[.5,16,12]}/><meshBasicMaterial color="#ffffff" depthTest={false} transparent/></mesh>
    </group>
  </group>;
}

// Puts the camera back over the site, for a new site or on request.
export function CameraHome({ radius, trigger }) {
  const {camera, controls} = useThree();
  useEffect(() => {
    if (!controls?.target) return;
    controls.target.set(0,0,0); camera.position.set(radius*.98, radius*.95, radius*1.22); controls.update();
  }, [controls, camera, radius, trigger]);
  return null;
}

export function ExploreTools({ nav, onNav, pinMode, onPinMode, map, onMap, onHome, hasSite, onSection, sectionOn }) {
  return <div className="exploreTools" role="toolbar" aria-label="Explore the map">
    <button type="button" aria-pressed={nav==='orbit'} className={nav==='orbit'?'on':''} onClick={()=>onNav('orbit')}>⟳ Orbit</button>
    <button type="button" aria-pressed={nav==='pan'} className={nav==='pan'?'on':''} onClick={()=>onNav('pan')}>✥ Pan</button>
    <button type="button" aria-pressed={pinMode} className={pinMode?'on pin':'pin'} onClick={onPinMode}>⚑ {pinMode?'Click the map…':'Drop pin'}</button>
    <button type="button" onClick={onHome}>⌂ {hasSite?'Back to site':'Start view'}</button>
    {onSection && <button type="button" aria-pressed={sectionOn} className="sectionButton" onClick={onSection}>▤ Big sections</button>}
    <label><input type="checkbox" checked={map} onChange={onMap}/>Street map</label>
  </div>;
}

export function PinCard({ pin, radius, onRadius, onGenerate, onRemove, loading }) {
  return <div className="selection pinCard"><button className="close" aria-label="Remove pin" onClick={onRemove}>×</button><b>New site at this pin</b>
    <small>{pin.lat.toFixed(5)}, {pin.lon.toFixed(5)}</small>
    <label htmlFor="pinRadius">Radius: <strong>{radiusFt(radius)} ft</strong></label>
    <input id="pinRadius" type="range" min="350" max="3250" step="50" value={Math.round(feet(radius)/50)*50} onChange={e=>onRadius(Math.round(meters(e.target.value)))}/>
    <button type="button" className="primary" disabled={loading} onClick={onGenerate}>{loading?'Retrieving geodata…':'Generate site here →'}</button>
    <small>Click the map again to move the pin.</small></div>;
}
