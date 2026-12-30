// Geometry, API payloads and glTF stay in SI units. Convert at the UI boundary.
export const FEET_PER_METER = 1 / 0.3048;
export const feet = m => Number(m) * FEET_PER_METER;
export const meters = ft => Number(ft) / FEET_PER_METER;
export const squareFeet = m2 => Number(m2) * FEET_PER_METER ** 2;
export const cubicFeet = m3 => Number(m3) * FEET_PER_METER ** 3;
// Rain and runoff depths: mm to inches, and slider inches back to mm.
export const inches = mm => Number(mm) / 25.4;
export const rainMm = inch => Number((Number(inch) * 25.4).toFixed(3));
export const mph = kmh => Number(kmh) / 1.609344;
export const miles = m => Number(m) / 1609.344;
export const acres = m2 => Number(m2) / 4046.8564224;
// Solar: W/m² to Btu/h·ft² (hour mode), kWh/m² to Btu/ft² (day mode) or to kBtu/ft² (year mode).
export const solarBtu = (value, mode) => Number(value) * .3169983 * (mode === 'day' ? 1000 : 1);
export const solarUnit = mode => mode === 'year' ? 'kBtu/ft²' : mode === 'day' ? 'Btu/ft²' : 'Btu/h·ft²';
const format = (n, digits) => Number(n).toLocaleString(undefined, {maximumFractionDigits: digits});
export const ft = (m, digits=1) => format(feet(m), digits);
// Study radii are whole meters in the API; show them to the nearest 10 ft.
export const radiusFt = m => format(Math.round(feet(m)/10)*10, 0);
export const ft2 = (m2, digits=0) => format(squareFeet(m2), digits);
export const ft3 = (m3, digits=0) => format(cubicFeet(m3), digits);
export const rainIn = mm => inches(mm).toFixed(2);
export const feetNote = note => String(note || '').replace(/(\d+(?:\.\d+)?)\s*m\b/g, (_, n) => `${ft(n)} ft`);
