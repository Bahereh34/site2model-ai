// Where the night lamps stand: mapped lamps from OpenStreetMap at their real positions,
// and estimated ones only along roads and paths that have no lamp data.
import { isPath } from './roads.jsx';

const NEAR = 40; // m: a mapped lamp this close means the lighting here has been mapped

function nearestRoad(roads, [x, y]) {
  let best = Infinity, found = null;
  for (const road of roads) for (let k=1; k<road.path.length; k++) {
    const [ax,ay] = road.path[k-1], dx = road.path[k][0]-ax, dy = road.path[k][1]-ay, l = dx*dx+dy*dy;
    const t = l ? Math.max(0, Math.min(1, ((x-ax)*dx+(y-ay)*dy)/l)) : 0, d = Math.hypot(x-ax-t*dx, y-ay-t*dy) - (road.width_m || 2)/2;
    if (d < best) { best = d; found = road; }
  }
  return found;
}

export function placeLamps(roads = [], mapped = []) {
  const real = mapped.map(({position:[e,n], height_m}) => {
    const road = nearestRoad(roads, [e,n]), pedestrian = !road || isPath(road);
    return {e, n, pedestrian, height: height_m || (pedestrian ? 4 : 7.5)};
  });
  const estimated = [];
  for (const road of roads) {
    const pedestrian = isPath(road);
    if (['no','disused'].includes(road.lit) || road.tunnel || road.footway==='crossing' || ['track','construction','proposed','corridor','elevator'].includes(road.type)) continue;
    const spacing = pedestrian ? 26 : 32, offset = (road.width_m||(pedestrian?2:8))/2+.8; // just behind the curb
    let carry = spacing/2, side = 1;
    for (let k=1; k<road.path.length; k++) {
      const [ax,ay] = road.path[k-1], [bx,by] = road.path[k], len = Math.hypot(bx-ax,by-ay);
      if (!len) continue;
      const nx = -(by-ay)/len, ny = (bx-ax)/len;
      for (let d=carry; d<len; d+=spacing) {
        const e = ax+(bx-ax)*d/len+nx*offset*side, n = ay+(by-ay)*d/len+ny*offset*side;
        if (!real.some(l => Math.hypot(l.e-e, l.n-n) < NEAR)) estimated.push({e, n, pedestrian, height: pedestrian ? 4 : 7.5});
        side = -side;
      }
      carry = (carry-len)%spacing; if (carry<0) carry += spacing;
    }
  }
  return {mapped: real, estimated};
}
