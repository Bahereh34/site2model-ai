// Latitude/longitude <-> the site's local meters. Must match the backend: WGS84 / UTM,
// zone chosen from the site center. Series good to well under a centimeter inside a zone.
const A = 6378137, F = 1/298.257223563, K0 = .9996, E2 = F*(2-F), EP2 = E2/(1-E2), RAD = Math.PI/180;

const arc = p => A*((1-E2/4-3*E2**2/64-5*E2**3/256)*p - (3*E2/8+3*E2**2/32+45*E2**3/1024)*Math.sin(2*p) + (15*E2**2/256+45*E2**3/1024)*Math.sin(4*p) - 35*E2**3/3072*Math.sin(6*p));

function toUtm(lat, lon, lon0) {
  const p = lat*RAD, s = Math.sin(p), c = Math.cos(p), t = Math.tan(p)**2, e = EP2*c*c, a = (lon-lon0)*RAD*c, n = A/Math.sqrt(1-E2*s*s);
  return [K0*n*(a+(1-t+e)*a**3/6+(5-18*t+t*t+72*e-58*EP2)*a**5/120),
    K0*(arc(p)+n*Math.tan(p)*(a*a/2+(5-t+9*e+4*e*e)*a**4/24+(61-58*t+t*t+600*e-330*EP2)*a**6/720))];
}

function fromUtm(x, y, lon0) {
  const m = y/K0, mu = m/(A*(1-E2/4-3*E2**2/64-5*E2**3/256)), e1 = (1-Math.sqrt(1-E2))/(1+Math.sqrt(1-E2));
  const p = mu+(3*e1/2-27*e1**3/32)*Math.sin(2*mu)+(21*e1**2/16-55*e1**4/32)*Math.sin(4*mu)+151*e1**3/96*Math.sin(6*mu)+1097*e1**4/512*Math.sin(8*mu);
  const s = Math.sin(p), c = Math.cos(p), t = Math.tan(p)**2, e = EP2*c*c, n = A/Math.sqrt(1-E2*s*s), r = A*(1-E2)/(1-E2*s*s)**1.5, d = x/(n*K0);
  return [(p-n*Math.tan(p)/r*(d*d/2-(5+3*t+10*e-4*e*e-9*EP2)*d**4/24+(61+90*t+298*e+45*t*t-252*EP2-3*e*e)*d**6/720))/RAD,
    lon0+(d-(1+2*t+e)*d**3/6+(5-2*e+28*t-3*e*e+8*EP2+24*t*t)*d**5/120)/c/RAD];
}

export function localProjection(lat, lon) {
  const lon0 = Math.floor((lon+180)/6)*6-177, [x0,y0] = toUtm(lat, lon, lon0);
  return {
    toLocal: (la, lo) => { const [x,y] = toUtm(la, lo, lon0); return [x-x0, y-y0]; },
    toLatLon: (east, north) => fromUtm(x0+east, y0+north, lon0),
  };
}

// Web map tiles: fractional tile column and row, and back.
export const tileAt = (lat, lon, z) => [(lon+180)/360*2**z, (1-Math.asinh(Math.tan(lat*RAD))/Math.PI)/2*2**z];
export const tileCorner = (x, y, z) => [Math.atan(Math.sinh(Math.PI*(1-2*y/2**z)))/RAD, x/2**z*360-180];
