// Storm runoff with the USDA NRCS Curve Number method (TR-55).
// Runoff is computed per land cover and soil group, then area-weighted.

// Curve numbers for soil groups A-D, average moisture conditions (TR-55 table 2-2).
const CN_PAVED = 98;
const CN_LAWN = {A:39, B:61, C:74, D:80};  // open space, good condition
const CN_TREES = {A:32, B:58, C:72, D:79}; // woods-grass combination, good condition

const ROAD_WIDTHS = {motorway:14, trunk:12, primary:12, secondary:10, tertiary:8, residential:7, unclassified:7, living_street:6, service:5, pedestrian:4, cycleway:2.5, footway:2, steps:2, path:1.5, track:3};
export const UNPAVED = new Set(['unpaved','grass','dirt','earth','ground','gravel','fine_gravel','sand','mud','woodchips','grass_paver']);

const BUILDING=1, ROAD=2, TREE=4, CLEARED=8;

export function pointInPolygon([x,y], polygon) {
  let inside=false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const [x1,y1]=polygon[i],[x2,y2]=polygon[j];
    if ((y1>y)!==(y2>y) && x<(x2-x1)*(y-y1)/(y2-y1)+x1) inside=!inside;
  }
  return inside;
}

function roadWidth(road) {
  if (UNPAVED.has(road.surface)) return 0;
  const type=road.type.replace(/_link$/,''), lanes=Number(road.lanes);
  if (!(type in ROAD_WIDTHS) || road.tunnel) return 0; // corridors, elevators, construction ...
  // Same widths as the 3D view: curb to curb plus attached sidewalks.
  if (road.width_m) return road.width_m+Object.values(road.sidewalks||{}).reduce((sum,s)=>sum+(s.status==='attached'?s.width_m:0),0);
  return lanes>0 && lanes<=12 && ROAD_WIDTHS[type]>=5 ? lanes*3.3 : ROAD_WIDTHS[type];
}

// Marks what covers each cell of a grid: buildings, roads, tree crowns.
function rasterize({minX,minY,cell,nx,ny}, {buildings,roads,trees,cleared=[]}) {
  const grid=new Uint8Array(nx*ny);
  const cells=(x0,x1,y0,y1,visit)=>{
    const c0=Math.max(0,Math.ceil((x0-minX)/cell-.5)), c1=Math.min(nx-1,Math.floor((x1-minX)/cell-.5));
    const r0=Math.max(0,Math.ceil((y0-minY)/cell-.5)), r1=Math.min(ny-1,Math.floor((y1-minY)/cell-.5));
    for (let r=r0;r<=r1;r++) for (let c=c0;c<=c1;c++) visit(r*nx+c, minX+(c+.5)*cell, minY+(r+.5)*cell);
  };
  // Scanline fill: same cells as testing each cell center with pointInPolygon, much faster.
  const polygon=(outline,bit)=>{
    const ys=outline.map(p=>p[1]);
    const r0=Math.max(0,Math.ceil((Math.min(...ys)-minY)/cell-.5)), r1=Math.min(ny-1,Math.floor((Math.max(...ys)-minY)/cell-.5));
    for (let r=r0;r<=r1;r++) {
      const y=minY+(r+.5)*cell, crossings=[];
      for (let i=0,j=outline.length-1;i<outline.length;j=i++) {
        const [x1,y1]=outline[i],[x2,y2]=outline[j];
        if ((y1>y)!==(y2>y)) crossings.push((x2-x1)*(y-y1)/(y2-y1)+x1);
      }
      crossings.sort((a,b)=>a-b);
      for (let k=0;k+1<crossings.length;k+=2) {
        const c0=Math.max(0,Math.ceil((crossings[k]-minX)/cell-.5)), c1=Math.min(nx,Math.ceil((crossings[k+1]-minX)/cell-.5));
        for (let c=c0;c<c1;c++) grid[r*nx+c]|=bit;
      }
    }
  };
  for (const b of buildings) polygon(b.outline,BUILDING);
  for (const b of cleared) polygon(b.outline,CLEARED);
  for (const road of roads) {
    const half=roadWidth(road)/2;
    if (!half) continue;
    for (let k=1;k<road.path.length;k++) {
      const [ax,ay]=road.path[k-1], [bx,by]=road.path[k], dx=bx-ax, dy=by-ay, len2=dx*dx+dy*dy;
      cells(Math.min(ax,bx)-half,Math.max(ax,bx)+half,Math.min(ay,by)-half,Math.max(ay,by)+half,(i,x,y)=>{
        const t=len2?Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/len2)):0;
        if ((x-ax-t*dx)**2+(y-ay-t*dy)**2<=half*half) grid[i]|=ROAD;
      });
    }
  }
  for (const tree of trees) {
    const [tx,ty]=tree.position, r=tree.crown_diameter_m/2;
    cells(tx-r,tx+r,ty-r,ty+r,(i,x,y)=>{if((x-tx)**2+(y-ty)**2<=r*r)grid[i]|=TREE;});
  }
  return grid;
}

// The national map says how much of each 30 m block is paved. Subtracting mapped
// roofs and roads leaves pavement that OSM does not show, such as parking lots.
export function unmappedPaving(model) {
  const paved=model.hydrology?.impervious, radius=model.location.radius_m;
  if (!paved) return null;
  const per=10, n=paved.n*per, cell=2*radius/n;
  const grid=rasterize({minX:-radius,minY:-radius,cell,nx:n,ny:n},{buildings:model.buildings,roads:model.roads,trees:[]});
  const mapped=new Float64Array(paved.n**2);
  for (let i=0;i<grid.length;i++) if (grid[i]) mapped[Math.floor(Math.floor(i/n)/per)*paved.n+Math.floor((i%n)/per)]++;
  return {n:paved.n, radius, fraction:Array.from(mapped,(count,i)=>{
    const open=per*per-count;
    return open ? Math.max(0,Math.min(1,(paved.percent[i]/100*per*per-count)/open)) : 0;
  })};
}

// Areas (m2) of paved, tree-covered and open ground inside the study circle or a polygon.
export function landCover(cover, unmapped, {radius,polygon,area}) {
  const xs=polygon?polygon.map(p=>p[0]):[-radius,radius], ys=polygon?polygon.map(p=>p[1]):[-radius,radius];
  const minX=Math.min(...xs), minY=Math.min(...ys), width=Math.max(...xs)-minX, height=Math.max(...ys)-minY;
  const cell=Math.max(width,height)/400, nx=Math.ceil(width/cell), ny=Math.ceil(height/cell);
  const grid=rasterize({minX,minY,cell,nx,ny},cover);
  let total=0, paved=0, trees=0, open=0;
  for (let i=0;i<grid.length;i++) {
    const x=minX+((i%nx)+.5)*cell, y=minY+(Math.floor(i/nx)+.5)*cell;
    if (polygon ? !pointInPolygon([x,y],polygon) : x*x+y*y>radius*radius) continue;
    total++;
    const bits=grid[i];
    let hard=0;
    if (bits&(BUILDING|ROAD)) hard=1;
    else if (unmapped && !(bits&CLEARED)) { // a cleared building becomes open ground
      const c=Math.floor((x+unmapped.radius)/(2*unmapped.radius)*unmapped.n), r=Math.floor((y+unmapped.radius)/(2*unmapped.radius)*unmapped.n);
      if (c>=0 && r>=0 && c<unmapped.n && r<unmapped.n) hard=unmapped.fraction[r*unmapped.n+c];
    }
    paved+=hard;
    if (bits&TREE) trees+=1-hard; else open+=1-hard;
  }
  const scale=total?area/total:0;
  return {area_m2:area, paved_m2:paved*scale, tree_ground_m2:trees*scale, open_ground_m2:open*scale};
}

export function runoffDepth(rain, curveNumber) {
  const storage=25400/curveNumber-254, loss=.2*storage;
  return rain<=loss ? 0 : (rain-loss)**2/(rain+.8*storage);
}

export function runoff(cover, soilShares, rain) {
  let volume=cover.paved_m2*runoffDepth(rain,CN_PAVED);
  for (const [group,share] of Object.entries(soilShares)) volume+=share*(cover.tree_ground_m2*runoffDepth(rain,CN_TREES[group])+cover.open_ground_m2*runoffDepth(rain,CN_LAWN[group]));
  volume/=1000;
  return {volume_m3:volume, depth_mm:cover.area_m2?volume/cover.area_m2*1000:0, share_of_rain:cover.area_m2&&rain?volume/(cover.area_m2*rain/1000):0};
}

// Runoff depth (mm) for each cell of an n x n grid over the square [-radius, radius].
// Uses the same land cover and curve numbers as runoff(); cells outside the study
// circle are NaN.
export function runoffMap(cover, unmapped, soilShares, rain, radius, n=256) {
  const cell=2*radius/n, grid=rasterize({minX:-radius,minY:-radius,cell,nx:n,ny:n},cover);
  const paved=runoffDepth(rain,CN_PAVED);
  let tree=0, lawn=0;
  for (const [group,share] of Object.entries(soilShares)) { tree+=share*runoffDepth(rain,CN_TREES[group]); lawn+=share*runoffDepth(rain,CN_LAWN[group]); }
  const depth=new Float32Array(n*n);
  for (let i=0;i<grid.length;i++) {
    const x=-radius+((i%n)+.5)*cell, y=-radius+(Math.floor(i/n)+.5)*cell;
    if (x*x+y*y>radius*radius) { depth[i]=NaN; continue; }
    const bits=grid[i];
    let hard=0;
    if (bits&(BUILDING|ROAD)) hard=1;
    else if (unmapped && !(bits&CLEARED)) {
      const c=Math.floor((x+unmapped.radius)/(2*unmapped.radius)*unmapped.n), r=Math.floor((y+unmapped.radius)/(2*unmapped.radius)*unmapped.n);
      if (c>=0 && r>=0 && c<unmapped.n && r<unmapped.n) hard=unmapped.fraction[r*unmapped.n+c];
    }
    depth[i]=hard*paved+(1-hard)*(bits&TREE?tree:lawn);
  }
  return {n, radius, depth};
}

// Follows water downhill on the terrain grid (steepest of 8 neighbours) and adds up
// the runoff volume (m3) that passes through each terrain cell.
export function flowAccumulation(terrain, map) {
  if (!terrain || !terrain.elevations_m || terrain.status==='disabled' || terrain.status==='flat_fallback') return null;
  const {n, radius_m:r, elevations_m:h}=terrain, step=2*r/(n-1), area=step*step;
  const sample=(east,north)=>{
    const c=Math.floor((east+map.radius)/(2*map.radius)*map.n), w=Math.floor((north+map.radius)/(2*map.radius)*map.n);
    if (c<0||w<0||c>=map.n||w>=map.n) return 0;
    const d=map.depth[w*map.n+c]; return Number.isNaN(d)?0:d;
  };
  const flow=new Float64Array(n*n), down=new Int32Array(n*n).fill(-1);
  for (let row=0;row<n;row++) for (let col=0;col<n;col++) {
    const i=row*n+col;
    flow[i]=sample(-r+col*step,-r+row*step)/1000*area;
    let best=0;
    for (let dr=-1;dr<=1;dr++) for (let dc=-1;dc<=1;dc++) {
      if (!dr&&!dc) continue;
      const rr=row+dr, cc=col+dc;
      if (rr<0||cc<0||rr>=n||cc>=n) continue;
      const slope=(h[i]-h[rr*n+cc])/Math.hypot(dr,dc);
      if (slope>best) { best=slope; down[i]=rr*n+cc; }
    }
  }
  const order=Array.from({length:n*n},(_,i)=>i).sort((a,b)=>h[b]-h[a]);
  for (const i of order) if (down[i]>=0) flow[down[i]]+=flow[i];
  return {n, radius:r, step, flow, down};
}
