// Runs the wind simulation next to the page, so that the page stays responsive.
// With `grid` it returns only the speeds at walking height on a square grid, for the comfort map.
import { simulateWind, windSurfaces } from './wind.js';

self.onmessage = ({data}) => {
  try {
    const {domain, result} = simulateWind(data, (share, field) => { if (!data.grid) self.postMessage({share, field}); else if (share < 1) self.postMessage({share}); });
    if (!data.grid) return;
    const {grid: n, radius: half} = data, {ground} = windSurfaces(result, domain.along), speeds = new Float32Array(n*n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) speeds[r*n+c] = ground(-half+2*half*c/(n-1), -half+2*half*r/(n-1)) ?? NaN;
    self.postMessage({share: 1, speeds}, [speeds.buffer]);
  } catch (e) { self.postMessage({error: String(e?.message || e)}); }
};
