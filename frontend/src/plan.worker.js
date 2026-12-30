// Works out the site plan next to the page: a large site takes some seconds, and the page must stay responsive.
import { planModel } from './plan.js';

self.onmessage = ({data}) => {
  try { self.postMessage({plan: planModel(data)}); } catch (e) { self.postMessage({error: String(e?.message || e)}); }
};
