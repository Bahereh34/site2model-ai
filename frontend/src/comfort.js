// Wind comfort: how the wind from all 16 directions together feels at walking height, over ten years of hours.
// Lawson criteria (LDDC version): the class is set by the average speed that is exceeded 5% of the time.
export const COMFORT = [
  [2.5, '#2b6cb0', 'Sitting for a long time', 'outdoor dining, reading'],
  [4, '#7cc4d8', 'Sitting for a short time', 'benches, plazas'],
  [6, '#f6e08a', 'Standing', 'entrances, bus stops'],
  [8, '#f0953f', 'Walking', 'paths, sidewalks'],
  [Infinity, '#b3202c', 'Uncomfortable', 'too windy for most uses'],
];
export const comfortClass = v => COMFORT.findIndex(([limit]) => v <= limit);
export const BIN = .5; // m/s, width of the speed steps in the wind records

// Share of all hours with open wind above each speed step, for one direction.
export function tails(hours) { const t = new Float64Array(hours.length+1); for (let i = hours.length-1; i >= 0; i--) t[i] = t[i+1]+hours[i]; return t; }

// grounds[s][i]: speed at place i for wind from direction s, as a share of the open wind. rose[s].hours: share of all hours per speed step.
export function exceededSpeeds(grounds, rose, share = .05) {
  const all = rose.map(s => tails(s.hours)), weight = all.map(t => t[0]), result = new Float32Array(grounds[0].length).fill(NaN);
  for (let i = 0; i < result.length; i++) {
    let known = 0; for (let s = 0; s < 16; s++) if (!Number.isNaN(grounds[s][i])) known += weight[s];
    if (known < .75) continue; // inside a building
    let low = 0, high = 40;
    for (let step = 0; step < 14; step++) {
      const v = (low+high)/2; let sum = 0;
      for (let s = 0; s < 16; s++) { const g = grounds[s][i]; if (Number.isNaN(g) || g <= 0) continue; const u = v/g/BIN, k = Math.floor(u), t = all[s]; if (k < t.length-1) sum += t[k]+(t[k+1]-t[k])*(u-k); }
      if (sum/known > share) low = v; else high = v;
    }
    result[i] = (low+high)/2;
  }
  return result;
}

// The square grid on which the ground speeds of every direction are kept.
export const comfortGrid = half => Math.min(221, Math.ceil(half)+1);
export function gridReader(values, half) {
  const n = Math.round(Math.sqrt(values.length));
  return (e, y) => {
    const a = (e+half)/(2*half)*(n-1), b = (y+half)/(2*half)*(n-1), c = Math.max(0, Math.min(n-2, Math.floor(a))), r = Math.max(0, Math.min(n-2, Math.floor(b))); let sum = 0, all = 0;
    for (const [i, j] of [[c, r], [c+1, r], [c, r+1], [c+1, r+1]]) { const v = values[j*n+i], w = Math.max(0, 1-Math.abs(a-i))*Math.max(0, 1-Math.abs(b-j)); if (w && !Number.isNaN(v)) { sum += v*w; all += w; } }
    return all > .01 ? sum/all : null;
  };
}
