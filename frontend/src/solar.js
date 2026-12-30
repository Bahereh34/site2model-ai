// Solar radiation on the ground, W/m2 or kWh/m2: beam, sky and ground-reflected light,
// shaded by terrain, buildings and trees. Sky brightness comes from ten years of hourly
// NASA satellite data (backend /api/solar-climate); without it, from a clear-sky formula.
// Hours are solar time: the sun is due south (or north) at 12.

import { pointInPolygon } from './runoff.js';

const RAD = Math.PI/180;
const ALBEDO = .2; // grass, soil and paving on average

function sunGeometry(latitude, hour, date, longitude = -90) {
  const days = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())/86400000 - 10957.5 + (hour - longitude/15)/24; // since J2000
  const g = (357.528 + .9856003*days)*RAD, l = (280.46 + .9856474*days + 1.915*Math.sin(g) + .02*Math.sin(2*g))*RAD;
  return {declination: Math.asin(Math.sin(23.439*RAD)*Math.sin(l)), distance: 1.00014 - .01671*Math.cos(g) - .00014*Math.cos(2*g)};
}

export function solarPosition(latitude, hour, date = new Date(), longitude) {
  const {declination} = sunGeometry(latitude, hour, date, longitude), lat = latitude*RAD, hourAngle = (hour - 12)*15*RAD;
  const altitude = Math.asin(Math.sin(lat)*Math.sin(declination) + Math.cos(lat)*Math.cos(declination)*Math.cos(hourAngle));
  const azimuth = Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle)*Math.sin(lat) - Math.tan(declination)*Math.cos(lat)) + Math.PI;
  return { altitude, azimuth };
}

// Solar-time sunrise and sunset (hours) with the usual allowance for the sun's size and
// refraction, or null during polar day and night.
export function sunTimes(latitude, date = new Date(), longitude) {
  const at = noon => {
    const {declination} = sunGeometry(latitude, noon, date, longitude), lat = latitude*RAD;
    const x = (Math.sin(-.833*RAD) - Math.sin(lat)*Math.sin(declination))/(Math.cos(lat)*Math.cos(declination));
    return x <= -1 || x >= 1 ? null : Math.acos(x)/RAD/15;
  };
  const am = at(6), pm = at(18);
  return am === null || pm === null ? null : {sunrise: 12 - am, sunset: 12 + pm};
}

// Beam (normal to the sun) and diffuse (horizontal) light at a moment, W/m2.
function skyLight(climate, sky, date, hour, altitude, distance) {
  if (altitude <= 0) return null;
  const space = 1361/distance**2, up = Math.sin(altitude), shares = climate?.[sky];
  let beam, diffuse;
  if (shares) {
    // Between the middles of months and between whole hours.
    const length = new Date(date.getFullYear(), date.getMonth()+1, 0).getDate(), m = date.getMonth() + (date.getDate()-.5)/length - .5;
    const m0 = Math.floor(m), h0 = Math.floor(hour), a = m-m0, b = hour-h0, mod = (v, n) => ((v%n)+n)%n;
    const read = t => (1-a)*((1-b)*t[mod(m0,12)][mod(h0,24)] + b*t[mod(m0,12)][mod(h0+1,24)]) + a*((1-b)*t[mod(m0+1,12)][mod(h0,24)] + b*t[mod(m0+1,12)][mod(h0+1,24)]);
    beam = space*read(shares.beam); diffuse = space*up*read(shares.diffuse);
  } else { // Meinel clear sky
    beam = space*.7**((1/(up + .50572*(altitude/RAD + 6.07995)**-1.6364))**.678); diffuse = .1*beam*up + 20*up;
  }
  // Hay-Davies: the bright sky around the sun is shaded like the sun itself.
  const ring = altitude > 5*RAD ? beam/space : 0;
  return {beam: beam + diffuse*ring/up, dome: diffuse*(1-ring), total: beam*up + diffuse};
}

// Share of light lost per meter of tree crown. An 8 m crown passes about 6% in leaf and
// 49% when bare, near the 1-5% and 40-52% measured by Konarska et al. (2014).
const LEAFY = .35, BARE = .09;
const inLeaf = (latitude, date) => {
  if (Math.abs(latitude) < 25) return true;
  const day = (date.getMonth() + (latitude < 0 ? 6 : 0))%12*31 + date.getDate();
  return day >= 3*31+15 && day <= 10*31+5; // Apr 15 - Nov 5, or half a year later in the south
};

// Builds an n x n grid over [-radius, radius]: ground height, slope normal, and the
// obstacles (bottom, top, kind) standing on each cell.
const BUILDING = 1, TREE = 2, EVERGREEN = 3;
function buildGrid({terrain, buildings, trees, unknownHeight, radius, n, within}) {
  const cell = 2*radius/n, size = n*n;
  const ground = new Float32Array(size), bottom = new Float32Array(size).fill(Infinity), top = new Float32Array(size).fill(-Infinity), kind = new Uint8Array(size);
  const height = (e, nn) => {
    if (!terrain || terrain.status === 'disabled') return 0;
    const {n:tn, radius_m:r, elevations_m:h} = terrain;
    const x = Math.max(0, Math.min(tn-1, (e+r)/(2*r)*(tn-1))), y = Math.max(0, Math.min(tn-1, (nn+r)/(2*r)*(tn-1)));
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(tn-1, x0+1), y1 = Math.min(tn-1, y0+1), a = x-x0, b = y-y0;
    return (1-a)*(1-b)*h[y0*tn+x0] + a*(1-b)*h[y0*tn+x1] + (1-a)*b*h[y1*tn+x0] + a*b*h[y1*tn+x1];
  };
  const center = i => [-radius + ((i%n)+.5)*cell, -radius + (Math.floor(i/n)+.5)*cell];
  for (let i=0; i<size; i++) { const [e, nn] = center(i); ground[i] = height(e, nn); }
  const box = (x0, x1, y0, y1, visit) => {
    const c0 = Math.max(0, Math.floor((x0+radius)/cell)), c1 = Math.min(n-1, Math.floor((x1+radius)/cell));
    const r0 = Math.max(0, Math.floor((y0+radius)/cell)), r1 = Math.min(n-1, Math.floor((y1+radius)/cell));
    for (let r=r0; r<=r1; r++) for (let c=c0; c<=c1; c++) visit(r*n+c, -radius+(c+.5)*cell, -radius+(r+.5)*cell);
  };
  for (const b of buildings) {
    if (!b.outline || b.outline.length < 3) continue;
    const xs = b.outline.map(p=>p[0]), ys = b.outline.map(p=>p[1]), mean = v => v.reduce((s,x)=>s+x,0)/v.length;
    const base = height(mean(xs), mean(ys)), roof = base + (b.height_m ?? unknownHeight); // as in the 3D model
    if (b.parts?.length) {
      for (const part of b.parts) {
        const px = part.outline.map(p=>p[0]), py = part.outline.map(p=>p[1]);
        box(Math.min(...px), Math.max(...px), Math.min(...py), Math.max(...py), (i, x, y) => {
          if (!pointInPolygon([x, y], part.outline) || part.holes.some(hole => pointInPolygon([x, y], hole))) return;
          bottom[i] = -Infinity; top[i] = Math.max(top[i], base + part.top_m); kind[i] = BUILDING;
        });
      }
      continue;
    }
    box(Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys), (i, x, y) => {
      if (!pointInPolygon([x, y], b.outline)) return;
      bottom[i] = -Infinity; top[i] = Math.max(top[i], roof); kind[i] = BUILDING;
    });
  }
  for (const t of trees) {
    const [tx, ty] = t.position, r = t.crown_diameter_m/2, h = t.height_m;
    const conifer = t.leaf_type === 'needleleaved', crownHeight = h*(conifer ? .85 : .7), g = height(tx, ty);
    box(tx-r, tx+r, ty-r, ty+r, (i, x, y) => {
      if (kind[i] === BUILDING || (x-tx)**2 + (y-ty)**2 > r*r) return;
      bottom[i] = Math.min(bottom[i], g + h - crownHeight); top[i] = Math.max(top[i], g + h); kind[i] = conifer ? EVERGREEN : TREE;
    });
  }
  // Ground normals from the height grid (x = east, y = north, z = up).
  const normal = new Float32Array(size*3);
  for (let r=0; r<n; r++) for (let c=0; c<n; c++) {
    const i = r*n+c;
    const dzdx = (ground[r*n+Math.min(n-1,c+1)] - ground[r*n+Math.max(0,c-1)]) / (cell*(Math.min(n-1,c+1)-Math.max(0,c-1)));
    const dzdy = (ground[Math.min(n-1,r+1)*n+c] - ground[Math.max(0,r-1)*n+c]) / (cell*(Math.min(n-1,r+1)-Math.max(0,r-1)));
    const len = Math.hypot(dzdx, dzdy, 1);
    normal[i*3] = -dzdx/len; normal[i*3+1] = -dzdy/len; normal[i*3+2] = 1/len;
  }
  let maxTop = -Infinity;
  for (let i=0; i<size; i++) maxTop = Math.max(maxTop, top[i], ground[i]);
  const cells = []; // open ground inside the study circle, or only inside the box `within`
  for (let i=0; i<size; i++) { const [x, y] = center(i); if ((within ? x >= within[0] && y >= within[1] && x <= within[2] && y <= within[3] : x*x+y*y <= radius*radius) && kind[i] !== BUILDING) cells.push(i); }
  return {n, radius, cell, ground, bottom, top, kind, normal, maxTop, cells, height, views:{}};
}

// The geometry stays the same while the time changes, so the last few grids are kept.
const grids = [];
function gridFor(input) {
  const keys = ['terrain','buildings','trees','unknownHeight','radius','n','within'];
  let grid = grids.find(g => keys.every(k => g.input[k] === input[k]));
  if (!grid) { grid = {input, ...buildGrid(input)}; grids.unshift(grid); grids.length = Math.min(grids.length, 3); }
  return grid;
}

// Share of light from one direction reaching the ground of cell i (0 = blocked, 1 = open).
function transmission(grid, i, azimuth, altitude, leafy) {
  const {n, cell, radius, ground, bottom, top, kind, maxTop, height} = grid;
  const slope = Math.tan(altitude), step = Math.min(.8, .8/slope); // in cells; at most .8 cell up or along
  const de = Math.sin(azimuth)*step, dn = Math.cos(azimuth)*step, rise = slope*step*cell, length = step*cell/Math.cos(altitude);
  const loss = Math.exp(-(leafy ? LEAFY : BARE)*length), evergreen = Math.exp(-LEAFY*length);
  let x = (i%n)+.5, y = Math.floor(i/n)+.5, z = ground[i] + .2, t = 1;
  while (z <= maxTop) {
    x += de; y += dn; z += rise;
    if (x < 0 || y < 0 || x >= n || y >= n) break;
    const j = Math.floor(y)*n + Math.floor(x);
    if (z < ground[j] && z + .1 < height(x*cell-radius, y*cell-radius)) return 0; // terrain blocks
    if (z < top[j] && z > bottom[j]) {
      if (kind[j] === BUILDING) return 0;
      t *= kind[j] === EVERGREEN ? evergreen : loss;
      if (t < .01) return 0;
    }
  }
  return t;
}

// Share of the sky dome each cell sees, from 36 directions that carry equal light to flat ground.
function skyViews(grid, leafy) {
  const key = leafy ? 'leafy' : 'bare';
  if (!grid.views[key]) {
    const rays = [];
    for (let ring=0; ring<3; ring++) for (let k=0; k<12; k++) rays.push([(k+ring/3)*30*RAD, Math.acos(Math.sqrt((ring+.5)/3))]);
    const view = grid.views[key] = new Float32Array(grid.n*grid.n);
    for (const i of grid.cells) { let sum = 0; for (const [az, alt] of rays) sum += transmission(grid, i, az, alt, leafy); view[i] = sum/rays.length; }
  }
  return grid.views[key];
}

// mode 'hour': W/m2 at the given solar hour. 'day': kWh/m2 over the day. 'year': kWh/m2 over the year.
// sky 'typical': average weather for the time of year. 'clear': no clouds.
export function solarMap({terrain, buildings, trees, unknownHeight, radius, latitude, longitude, hour, date, mode, climate = null, sky = 'typical', n = 250, within}) {
  const grid = gridFor({terrain, buildings, trees, unknownHeight, radius, n, within}), {normal, cells} = grid;
  const values = new Float32Array(n*n).fill(NaN);
  for (const i of cells) values[i] = 0;
  let scale = 0, sunlit = 0;
  const add = (when, h, weight) => {
    const sun = solarPosition(latitude, h, when, longitude), light = skyLight(climate, sky, when, h, sun.altitude, sunGeometry(latitude, h, when, longitude).distance);
    if (!light) return;
    const leafy = inLeaf(latitude, when), view = skyViews(grid, leafy);
    const sx = Math.sin(sun.azimuth)*Math.cos(sun.altitude), sy = Math.cos(sun.azimuth)*Math.cos(sun.altitude), sz = Math.sin(sun.altitude);
    for (const i of cells) {
      const up = normal[i*3+2], cos = normal[i*3]*sx + normal[i*3+1]*sy + up*sz;
      const share = cos > 0 ? transmission(grid, i, sun.azimuth, sun.altitude, leafy) : 0;
      if (share > .5) sunlit++;
      values[i] += weight*(light.beam*Math.max(0, cos)*share + light.dome*view[i]*(1+up)/2 + ALBEDO*light.total*(1-up)/2);
    }
    scale += weight*light.total; // open flat ground
  };
  if (mode === 'hour') add(date, hour, 1);
  else if (mode === 'day') for (let h=.25; h<24; h+=.5) add(date, h, .5/1000);
  else for (let m=0; m<12; m++) { const days = new Date(date.getFullYear(), m+1, 0).getDate(); for (let h=.5; h<24; h++) add(new Date(date.getFullYear(), m, 15, 12), h, days/1000); }
  let sum = 0, max = 0;
  for (const i of cells) { sum += values[i]; max = Math.max(max, values[i]); }
  const times = sunTimes(latitude, date, longitude);
  return {n, radius, values, mean: cells.length ? sum/cells.length : 0, max, open: scale, scale: Math.max(scale, 1e-6), sunHours: times ? times.sunset-times.sunrise : null, sunlitShare: mode === 'hour' && cells.length ? sunlit/cells.length : null};
}

// Average over part of a map: a rectangle or a polygon in local meters. Null when it holds no open ground.
export function averageWithin(map, bounds, polygon) {
  const cell = 2*map.radius/map.n; let sum = 0, count = 0;
  for (let i=0; i<map.values.length; i++) {
    const x = -map.radius+((i%map.n)+.5)*cell, y = -map.radius+(Math.floor(i/map.n)+.5)*cell;
    if (Number.isNaN(map.values[i]) || x < bounds.min_east || x > bounds.max_east || y < bounds.min_north || y > bounds.max_north || (polygon?.length > 2 && !pointInPolygon([x, y], polygon))) continue;
    sum += map.values[i]; count++;
  }
  return count ? sum/count : null;
}
