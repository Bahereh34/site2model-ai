// Works out the sun maps next to the page, one date after the other, so that the page stays responsive.
import { solarMap } from './solar.js';

self.onmessage = ({data: {input, dates}}) => {
  try { self.postMessage({maps: dates.map(date => solarMap({...input, date}))}); } catch (e) { self.postMessage({error: String(e?.message || e)}); }
};
