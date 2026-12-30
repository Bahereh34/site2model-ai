// Cuts a line to the box; returns the pieces, moved by -center.
export function clip(points, [w, s, e, n], [cx, cy]) {
  const pieces = []; let piece = null;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i-1], dx = points[i][0]-x, dy = points[i][1]-y; let t0 = 0, t1 = 1;
    for (const [p, q] of [[-dx, x-w], [dx, e-x], [-dy, y-s], [dy, n-y]]) { if (!p) { if (q < 0) t0 = 2; } else if (p < 0) t0 = Math.max(t0, q/p); else t1 = Math.min(t1, q/p); }
    if (t0 >= t1) { piece = null; continue; }
    const at = t => [x+dx*t-cx, y+dy*t-cy];
    if (piece && t0 === 0) piece.push(at(t1)); else pieces.push(piece = [at(t0), at(t1)]);
    if (t1 < 1) piece = null;
  }
  return pieces;
}
