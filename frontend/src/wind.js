// Wind around the buildings and trees of a site: a small 3D airflow simulation (lattice Boltzmann, D3Q19).
// The grid is turned so that the wind always blows along +x. All results are relative to the open wind at 10 m.
import { pointInPolygon } from './runoff.js';

export const ROUGHNESS = .3; // m, open ground between scattered buildings and trees
const KAPPA = .4, FAST = .12; // FAST: highest inflow speed in grid units, small enough to stay incompressible
export const openWind = z => Math.log(Math.max(0, z)/ROUGHNESS+1)/Math.log(10/ROUGHNESS+1); // open wind at z, as a share of the wind at 10 m
export const WALKING = 2; // m, height of the ground map
export const WIND_LEVELS = [WALKING, 14, 28]; // m, heights of the flow lines
const partsOf = (b, fallback) => b.parts?.length ? b.parts : [{outline: b.outline, holes: [], base_m: 0, top_m: b.height_m ?? fallback}];

// `radius`: size of the round area to study. `from`: compass direction the wind comes from. Positions are [east, north] m from the middle of the site.
export function windDomain({ buildings, trees, radius: reach, from, leaves = 1, unknownHeight, cells = 400000 }) {
  const a = from*Math.PI/180, along = [-Math.sin(a), -Math.cos(a)], turn = ([e, n]) => [e*along[0]+n*along[1], -e*along[1]+n*along[0]];
  const near = b => b.outline?.length > 2 && b.outline.some(p => turn(p).every(v => Math.abs(v) < reach+80));
  const solids = buildings.filter(near).flatMap(b => partsOf(b, unknownHeight).map(p => ({outline: p.outline.map(turn), holes: (p.holes || []).map(h => h.map(turn)), base: p.base_m || 0, top: p.top_m})));
  const tallest = Math.max(12, ...solids.map(s => s.top)), height = Math.max(50, tallest*2.3), front = Math.max(60, tallest*2), side = Math.max(40, tallest*1.3);
  const sizes = dx => [Math.ceil((2*reach+front+side)/dx), Math.ceil((2*reach+2*side)/dx), Math.ceil(height/dx)+2];
  let dx = 2; while (sizes(dx).reduce((s, v) => s*v) > cells) dx += .1;
  return {solids, trees: trees.map(t => ({at: turn(t.position), r: t.crown_diameter_m/2, h: t.height_m, leaves: t.leaf_type === 'needleleaved' ? 1 : leaves})), along, dx, size: sizes(dx), x0: -reach-front, y0: -reach-side, front, side};
}

export function windGrid(domain, scale = 1) {
  const dx = domain.dx*scale, [nx, ny, nz] = [Math.ceil(domain.size[0]/scale), Math.ceil(domain.size[1]/scale), Math.ceil((domain.size[2]-2)/scale)+2], {x0, y0} = domain, N = nx*ny*nz;
  // Layer 0 lies below the ground; layer k has its middle at (k-.5)*dx above it.
  const solid = new Uint8Array(N), drag = new Float32Array(N), roof = new Float32Array(nx*ny), base = new Uint8Array(nx*ny), edge = 3;
  for (const s of domain.solids) {
    const xs = s.outline.map(p => p[0]), ys = s.outline.map(p => p[1]), k0 = Math.round(s.base/dx)+1, k1 = Math.min(nz-3, Math.max(k0, Math.round(s.top/dx)));
    for (let j = Math.max(edge, Math.floor((Math.min(...ys)-y0)/dx)); j < Math.min(ny-edge, (Math.max(...ys)-y0)/dx); j++) for (let i = Math.max(edge, Math.floor((Math.min(...xs)-x0)/dx)); i < Math.min(nx-edge, (Math.max(...xs)-x0)/dx); i++) {
      const p = [x0+(i+.5)*dx, y0+(j+.5)*dx];
      if (!pointInPolygon(p, s.outline) || s.holes.some(h => pointInPolygon(p, h))) continue;
      for (let k = k0; k <= k1; k++) solid[(k*ny+j)*nx+i] = 1;
      roof[j*nx+i] = Math.max(roof[j*nx+i], k1); if (k0 === 1) base[j*nx+i] = 1;
    }
  }
  // Leaves slow the air: drag coefficient .2 times about 1 m² of leaf per m³ of crown.
  for (const t of domain.trees) {
    const low = t.h*.3, i0 = (t.at[0]-t.r-x0)/dx, i1 = (t.at[0]+t.r-x0)/dx, j0 = (t.at[1]-t.r-y0)/dx, j1 = (t.at[1]+t.r-y0)/dx;
    for (let j = Math.max(1, Math.floor(j0)); j <= Math.min(ny-2, j1); j++) for (let i = Math.max(1, Math.floor(i0)); i <= Math.min(nx-2, i1); i++) {
      const cover = Math.max(0, Math.min(i+1, i1)-Math.max(i, i0))*Math.max(0, Math.min(j+1, j1)-Math.max(j, j0))*.785;
      for (let k = 1; k < nz-2 && (k-1)*dx < t.h; k++) { const part = Math.max(0, Math.min(k*dx, t.h)-Math.max((k-1)*dx, low))/dx, q = (k*ny+j)*nx+i; drag[q] = Math.min(.25*dx, drag[q]+.2*dx*cover*part*t.leaves); }
    }
  }
  const rough = (KAPPA/Math.log(dx/2/ROUGHNESS+1))**2; for (let i = 0; i < nx*ny; i++) drag[nx*ny+i] += rough;
  return {nx, ny, nz, dx, x0, y0, solid, drag, roof, base};
}

const CX = [0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0], CY = [0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1], CZ = [0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1];
const WT = CX.map((_, q) => q === 0 ? 1/3 : q < 7 ? 1/18 : 1/36), BACK = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17], FLIP = CX.map((_, q) => CX.findIndex((_, p) => CX[p] === CX[q] && CY[p] === CY[q] && CZ[p] === -CZ[q]));

export function windSolver(grid, start) {
  const {nx, ny, nz, dx, solid, drag} = grid, layer = nx*ny, N = layer*nz, unit = FAST/openWind((nz-1.5)*dx);
  const inflow = Array.from({length: nz}, (_, k) => unit*openWind((k-.5)*dx));
  // Mixing by the turbulence that is already in open wind; eddies made by the buildings add to it.
  const friction = KAPPA*unit/Math.log(10/ROUGHNESS+1), mixing = Array.from({length: nz}, (_, k) => .5+3*Math.max(.001, KAPPA*friction*Math.max(.5, Math.min(k-.5, 15/dx))));
  let f = new Float32Array(19*N), g = new Float32Array(19*N);
  const even = (out, i, ux, uy, uz) => { const uu = 1.5*(ux*ux+uy*uy+uz*uz); for (let q = 0; q < 19; q++) { const c = 3*(CX[q]*ux+CY[q]*uy+CZ[q]*uz); out[q*N+i] = WT[q]*(c+.5*c*c-uu); } }; // stored without the weight at rest, which keeps more digits
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = (k*ny+j)*nx+i; if (solid[c]) continue;
    if (start) { const s = start(i, j, k); even(f, c, s[0]*unit, s[1]*unit, s[2]*unit); } else even(f, c, inflow[k], 0, 0);
  }
  g.set(f);
  const mean = [0, 1, 2, 3].map(() => new Float32Array(N)); let samples = 0;
  const from = CX.map((_, q) => q*N-(CX[q]+nx*CY[q]+layer*CZ[q])), [o0, o1, o2, o3, o4, o5, o6, o7, o8, o9, o10, o11, o12, o13, o14, o15, o16, o17, o18] = from;
  function step(keep) {
    const [mx, my, mz, ms] = mean;
    for (let k = 1; k < nz-1; k++) {
      const tau0 = mixing[k];
      for (let j = 1; j < ny-1; j++) for (let i = 1, c = (k*ny+j)*nx+1; i < nx-1; i++, c++) {
        if (solid[c]) { for (let q = 0; q < 19; q++) g[BACK[q]*N+c] = f[from[q]+c]; continue; }
        const f0 = f[o0+c], f1 = f[o1+c], f2 = f[o2+c], f3 = f[o3+c], f4 = f[o4+c], f5 = f[o5+c], f6 = f[o6+c], f7 = f[o7+c], f8 = f[o8+c], f9 = f[o9+c], f10 = f[o10+c], f11 = f[o11+c], f12 = f[o12+c], f13 = f[o13+c], f14 = f[o14+c], f15 = f[o15+c], f16 = f[o16+c], f17 = f[o17+c], f18 = f[o18+c];
        const xy = f7+f8, xw = f9+f10, xz = f11+f12, xv = f13+f14, yz = f15+f16, yv = f17+f18;
        const d = f0+f1+f2+f3+f4+f5+f6+xy+xw+xz+xv+yz+yv, rho = 1+d;
        let ux = (f1-f2+f7-f8+f9-f10+f11-f12+f13-f14)/rho, uy = (f3-f4+f7-f8-f9+f10+f15-f16+f17-f18)/rho, uz = (f5-f6+f11-f12-f13+f14+f15-f16-f17+f18)/rho;
        // The part of the momentum flux that is out of balance: it carries friction and mixing.
        const pxx = f1+f2+xy+xw+xz+xv-d/3-rho*ux*ux, pyy = f3+f4+xy+xw+yz+yv-d/3-rho*uy*uy, pzz = f5+f6+xz+xv+yz+yv-d/3-rho*uz*uz, pxy = xy-xw-rho*ux*uy, pxz = xz-xv-rho*ux*uz, pyz = yz-yv-rho*uy*uz;
        const tau = .5*(tau0+Math.sqrt(tau0*tau0+.52*Math.sqrt(2*(pxx*pxx+pyy*pyy+pzz*pzz+2*(pxy*pxy+pxz*pxz+pyz*pyz))))), keepPart = 1-1/tau;
        if (keep) { mx[c] += ux; my[c] += uy; mz[c] += uz; ms[c] += Math.sqrt(ux*ux+uy*uy+uz*uz); }
        const slow = drag[c]; if (slow) { const s = 1/(1+slow*Math.sqrt(ux*ux+uy*uy+uz*uz)); ux *= s; uy *= s; uz *= s; }
        // New state: balanced part plus the kept share of the rest.
        const xx = rho*ux*ux+keepPart*pxx, yy = rho*uy*uy+keepPart*pyy, zz = rho*uz*uz+keepPart*pzz, qxy = 9*(rho*ux*uy+keepPart*pxy), qxz = 9*(rho*ux*uz+keepPart*pxz), qyz = 9*(rho*uy*uz+keepPart*pyz), b = d-1.5*(xx+yy+zz), jx = 3*rho*ux, jy = 3*rho*uy, jz = 3*rho*uz, a1 = 1/18, a2 = 1/36, ex = 4.5*xx, ey = 4.5*yy, ez = 4.5*zz;
        g[c] = b/3;
        g[N+c] = a1*(b+ex+jx); g[2*N+c] = a1*(b+ex-jx); g[3*N+c] = a1*(b+ey+jy); g[4*N+c] = a1*(b+ey-jy); g[5*N+c] = a1*(b+ez+jz); g[6*N+c] = a1*(b+ez-jz);
        let e = b+ex+ey; g[7*N+c] = a2*(e+qxy+jx+jy); g[8*N+c] = a2*(e+qxy-jx-jy); g[9*N+c] = a2*(e-qxy+jx-jy); g[10*N+c] = a2*(e-qxy-jx+jy);
        e = b+ex+ez; g[11*N+c] = a2*(e+qxz+jx+jz); g[12*N+c] = a2*(e+qxz-jx-jz); g[13*N+c] = a2*(e-qxz+jx-jz); g[14*N+c] = a2*(e-qxz-jx+jz);
        e = b+ey+ez; g[15*N+c] = a2*(e+qyz+jy+jz); g[16*N+c] = a2*(e+qyz-jy-jz); g[17*N+c] = a2*(e-qyz+jy-jz); g[18*N+c] = a2*(e-qyz-jy+jz);
      }
    }
    // Ground: air slides along it (its friction is in `drag`). Outlet: air leaves freely. Other edges stay open wind.
    for (let j = 1; j < ny-1; j++) for (let i = 1; i < nx-1; i++) { const c = j*nx+i; for (let q = 0; q < 19; q++) if (CZ[q] < 0) g[FLIP[q]*N+c] = f[from[q]+c]; }
    for (let q = 0; q < 19; q++) for (let k = 0; k < nz-1; k++) for (let j = 1; j < ny-1; j++) { const c = q*N+(k*ny+j)*nx+nx-1; g[c] = g[c-1]; }
    [f, g] = [g, f]; if (keep) samples++;
  }
  const result = () => { const s = 1/(Math.max(1, samples)*unit); return {...grid, u: mean[0].map(v => v*s), v: mean[1].map(v => v*s), w: mean[2].map(v => v*s), speed: mean[3].map(v => v*s)}; };
  const clear = () => { mean.forEach(m => m.fill(0)); samples = 0; };
  return {step, result, clear, unit, passage: Math.round(nx/(unit*1.05))};
}

// A quick coarse run first, which is also the start of the fine one. report(share done, result or null).
export function simulateWind(input, report = () => {}, sample = 4) {
  const domain = windDomain(input), rough = windSolver(windGrid(domain, 2)), first = Math.round(rough.passage*2.2);
  const fineGrid = windGrid(domain), cost = first/16, run = (solver, steps, keepFrom, done) => { for (let i = 0; i < steps; i++) { solver.step(i >= keepFrom && i%sample === 0); if (i%20 === 0) report(done(i), null); } };
  const fineSteps = Math.round(rough.passage*2*.75), total = cost+fineSteps;
  run(rough, first, first*.55, i => i/16/total);
  const coarse = rough.result(); report(cost/total, coarse);
  const at = windSampler(coarse), fine = windSolver(fineGrid, (i, j, k) => at((i+.5)*fineGrid.dx+fineGrid.x0, (j+.5)*fineGrid.dx+fineGrid.y0, (k-.5)*fineGrid.dx));
  run(fine, fineSteps, fineSteps*.45, i => (cost+i)/total);
  const result = fine.result(); report(1, result); return {domain, coarse, result};
}

// Reads [u, v, w, speed] anywhere in the turned grid; z is the height above ground.
export function windSampler(field) {
  const {nx, ny, nz, dx, x0, y0, u, v, w, speed} = field, all = [u, v, w, speed], limit = (a, n) => Math.max(1, Math.min(n-2.001, a));
  return (x, y, z) => {
    const a = limit((x-x0)/dx-.5, nx), b = limit((y-y0)/dx-.5, ny), c = limit(z/dx+.5, nz), i = Math.floor(a), j = Math.floor(b), k = Math.floor(c), p = a-i, q = b-j, r = c-k, o = (k*ny+j)*nx+i, L = nx*ny;
    const low = z < dx/2 ? openWind(z)/openWind(dx/2) : 1; // below the middle of the first layer the open-wind profile continues
    return all.map(m => low*((1-r)*((1-q)*((1-p)*m[o]+p*m[o+1])+q*((1-p)*m[o+nx]+p*m[o+nx+1]))+r*((1-q)*((1-p)*m[o+L]+p*m[o+L+1])+q*((1-p)*m[o+L+nx]+p*m[o+L+nx+1]))));
  };
}

// Speed at walking height on open ground, and just above the roofs, at [east, north]; null where there is none.
export function windSurfaces(field, along) {
  const {nx, ny, dx, x0, y0, solid, speed, roof, base} = field, down = openWind(WALKING)/openWind(dx/2);
  const read = (has, value) => (e, n) => {
    const a = (e*along[0]+n*along[1]-x0)/dx-.5, b = (-e*along[1]+n*along[0]-y0)/dx-.5, i0 = Math.floor(a), j0 = Math.floor(b);
    for (const wide of [0, 1]) {
      let sum = 0, all = 0;
      for (let j = j0-wide; j <= j0+1+wide; j++) for (let i = i0-wide; i <= i0+1+wide; i++) {
        if (i < 1 || j < 1 || i > nx-2 || j > ny-2) continue;
        const c = j*nx+i; if (!has(c)) continue;
        const s = wide ? 1/(.1+(i-a)**2+(j-b)**2) : (1-Math.abs(i-a))*(1-Math.abs(j-b)); sum += s*value(c); all += s;
      }
      if (all > .02) return sum/all;
    }
    return null;
  };
  return {ground: read(c => !base[c] && !solid[nx*ny+c], c => speed[nx*ny+c]*down), roof: read(c => roof[c] > 0, c => speed[(roof[c]+1)*nx*ny+c])};
}

// Evenly spaced flow lines at one height above the ground, inside the circle, as lists of [east, north, speed as a share of the open wind at that height].
export function windPaths(field, along, radius, z, gap) {
  const at = windSampler(field), {dx, nx, ny, x0, y0, solid} = field, open = openWind(z), layer = (Math.floor(z/dx)+1)*ny, lines = [], buckets = new Map(), cell = v => Math.floor(v/gap);
  const inside = (x, y) => x*x+y*y < radius*radius && !solid[(layer+Math.floor((y-y0)/dx))*nx+Math.floor((x-x0)/dx)];
  const near = (x, y, limit, id = -1, now = 0) => {
    for (let j = cell(y)-1; j <= cell(y)+1; j++) for (let i = cell(x)-1; i <= cell(x)+1; i++) for (const p of buckets.get(`${i},${j}`) || []) {
      const d = (p[0]-x)**2+(p[1]-y)**2; if (p[2] !== id ? d < limit*limit : Math.abs(p[3]-now) > 30 && d < limit*limit*.2) return true;
    }
    return false;
  };
  const trace = (sx, sy, way, id) => {
    const list = []; let x = sx, y = sy;
    for (let i = 0; i < 900; i++) {
      if (!inside(x, y) || near(x, y, gap*.45, id, way*i)) break;
      const v = at(x, y, z), size = Math.hypot(v[0], v[1]); if (size < .015) break;
      list.push([x, y, v[3]/open]); const key = `${cell(x)},${cell(y)}`; if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push([x, y, id, way*i]);
      const h = way*dx*.3/size, m = at(x+v[0]*h, y+v[1]*h, z), k = way*dx*.6/Math.max(.015, Math.hypot(m[0], m[1])); x += m[0]*k; y += m[1]*k;
    }
    return list;
  };
  // Starts row by row from the windward side, so that lines are as long as possible.
  for (let x = -radius+gap/2; x < radius; x += gap/2) for (let y = -radius; y < radius; y += gap/2) {
    if (!inside(x, y) || near(x, y, gap)) continue;
    const id = lines.length, line = [...trace(x, y, 1, id)], back = trace(x, y, -1, id).slice(1); lines.push([...back.reverse(), ...line]);
  }
  return lines.filter(l => l.length > 7).map(l => l.filter((_, i) => i%2 === 0 || i === l.length-1).map(([x, y, s]) => [x*along[0]-y*along[1], x*along[1]+y*along[0], s]));
}
