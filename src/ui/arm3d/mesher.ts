// Small solid modeller for the 3D arm: turned parts, plates with holes and boxes, all with chamfered edges, collected into
// one triangle list per material. Chamfers matter: they are what makes a machined edge catch the light. Every face
// has its own normals (smooth around a turning axis and along a fine outline, sharp across a real edge).
import { ShapeUtils, Vector2 } from 'three';
import type { V3 } from '../viz/view3d';
import type { P2 } from './plan';

/**
 * Triangles of one material. `t` is a number per vertex: how much of an edge it is (1 on a chamfer, less on a side wall, 0 on a
 * flat face), which outlines the covers when they are see-through; on a tube the position along it (its bending colour).
 */
export interface Buf { pos: number[]; nor: number[]; idx: number[]; t: number[] }

/** Placement of a part: origin and three right-handed unit axes. */
export interface Place { o: V3; x: V3; y: V3; z: V3 }

const TAU = Math.PI * 2;
const WALL = 0.35;
const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
/** The same place looking the other way along z. */
export const flipped = (p: Place): Place => ({ o: p.o, x: p.x, y: neg(p.y), z: neg(p.z) });
/** Two outline edges that meet at less than this angle are drawn as one smooth surface. */
const SMOOTH = Math.cos((32 * Math.PI) / 180);

export class Mesher {
  readonly bufs = new Map<string, Buf>();
  private p: Place = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

  /** Build parts in another placement (given in body axes), then go back. */
  at(p: Place, fn: () => void): void {
    const keep = this.p;
    this.p = p;
    fn();
    this.p = keep;
  }
  /** The current placement moved by (x, y, z) along its own axes. */
  moved(x: number, y: number, z: number): Place {
    const { o, x: a, y: b, z: c } = this.p;
    return { ...this.p, o: [o[0] + a[0] * x + b[0] * y + c[0] * z, o[1] + a[1] * x + b[1] * y + c[1] * z, o[2] + a[2] * x + b[2] * y + c[2] * z] };
  }

  /** Build on the far side of the current placement: the same x, z runs the other way. */
  back(fn: () => void): void {
    this.at(flipped(this.p), fn);
  }

  private buf(mat: string): Buf {
    let b = this.bufs.get(mat);
    if (!b) this.bufs.set(mat, (b = { pos: [], nor: [], idx: [], t: [] }));
    return b;
  }
  private v(b: Buf, x: number, y: number, z: number, nx: number, ny: number, nz: number, t = 0): number {
    const { o, x: a, y: e, z: c } = this.p;
    b.pos.push(o[0] + a[0] * x + e[0] * y + c[0] * z, o[1] + a[1] * x + e[1] * y + c[1] * z, o[2] + a[2] * x + e[2] * y + c[2] * z);
    b.nor.push(a[0] * nx + e[0] * ny + c[0] * nz, a[1] * nx + e[1] * ny + c[1] * nz, a[2] * nx + e[2] * ny + c[2] * nz);
    b.t.push(t);
    return b.t.length - 1;
  }

  /**
   * A turned part about the local z axis. The profile runs through (radius, z) with the material on its left, so a
   * plain bar is (0, z0) (r, z0) (r, z1) (0, z1). `t` gives a value per profile point (see Buf).
   */
  turned(mat: string, profile: readonly (readonly [number, number])[], seg = 40, t?: readonly number[]): void {
    const b = this.buf(mat);
    for (let k = 0; k + 1 < profile.length; k++) {
      const [r0, z0] = profile[k];
      const [r1, z1] = profile[k + 1];
      const l = Math.hypot(r1 - r0, z1 - z0);
      if (l < 1e-9 || (r0 <= 0 && r1 <= 0)) continue;
      const nr = (z1 - z0) / l;
      const nz = -(r1 - r0) / l;
      const edge = Math.abs(nz) > 0.99 ? 0 : Math.abs(nr) > 0.99 ? WALL : 1;
      const base = b.t.length;
      for (let i = 0; i <= seg; i++) {
        const c = Math.cos((TAU * i) / seg);
        const s = Math.sin((TAU * i) / seg);
        this.v(b, r0 * c, r0 * s, z0, nr * c, nr * s, nz, t?.[k] ?? edge);
        this.v(b, r1 * c, r1 * s, z1, nr * c, nr * s, nz, t?.[k + 1] ?? edge);
      }
      for (let i = 0; i < seg; i++) {
        const a = base + 2 * i;
        if (r0 > 0) b.idx.push(a, a + 2, a + 3);
        if (r1 > 0) b.idx.push(a, a + 3, a + 1);
      }
    }
  }

  /** A round bar from z0 to z1 with chamfered ends. */
  bar(mat: string, r: number, z0: number, z1: number, c = 0.4, seg = 24): void {
    const k = Math.max(0, Math.min(c, r * 0.45, Math.abs(z1 - z0) * 0.45));
    this.turned(mat, [[0, z0], [r - k, z0], [r, z0 + k], [r, z1 - k], [r - k, z1], [0, z1]], seg);
  }

  /** A flat ring (washer) from z0 to z1 with chamfered edges. */
  ring(mat: string, ri: number, ro: number, z0: number, z1: number, c = 0.5, seg = 72): void {
    const k = Math.max(0, Math.min(c, (ro - ri) * 0.4, (z1 - z0) * 0.4));
    this.turned(mat, [[ri + k, z0], [ro - k, z0], [ro, z0 + k], [ro, z1 - k], [ro - k, z1], [ri + k, z1], [ri, z1 - k], [ri, z0 + k], [ri + k, z0]], seg);
  }

  /**
   * A plate: an outline with holes, from z0 to z1, its edges chamfered by c. Points in local x, y; the outline and the
   * holes may run either way round.
   */
  plate(mat: string, outline: readonly P2[], holes: readonly (readonly P2[])[], z0: number, z1: number, c = 0.5): void {
    const b = this.buf(mat);
    const k = Math.max(0, Math.min(c, (z1 - z0) * 0.4));
    const outer = wound(outline, true);
    const inner = holes.map((h) => wound(h, false));
    const all = [outer, ...inner];
    // corners of the flat faces: the outline drawn in by the chamfer
    const small = all.map((loop) => (k > 0 ? shrunk(loop, k) : loop.map((q) => ({ x: q.x, y: q.y }))));
    // two flat faces
    const flat = small.flat();
    const tris = ShapeUtils.triangulateShape(small[0].map((q) => new Vector2(q.x, q.y)), small.slice(1).map((h) => h.map((q) => new Vector2(q.x, q.y))));
    for (const [z, nz] of [[z1, 1], [z0, -1]] as const) {
      const base = b.t.length;
      for (const q of flat) this.v(b, q.x, q.y, z, 0, 0, nz);
      for (const [i, j, l] of tris) {
        if (nz > 0) b.idx.push(base + i, base + j, base + l);
        else b.idx.push(base + i, base + l, base + j);
      }
    }
    // walls and chamfers
    all.forEach((loop, h) => {
      const m = loop.length;
      const nrm = loop.map((q, i) => {
        const r = loop[(i + 1) % m];
        const l = Math.hypot(r.x - q.x, r.y - q.y) || 1;
        return [(r.y - q.y) / l, -(r.x - q.x) / l] as const;
      });
      const at = (i: number, edge: number): readonly [number, number] => {
        // normal at corner i for the edge that starts at `edge`: shared with the neighbour when the outline runs on smoothly
        const e = nrm[edge];
        const f = nrm[edge === i ? (i - 1 + m) % m : i];
        if (e[0] * f[0] + e[1] * f[1] < SMOOTH) return e;
        const l = Math.hypot(e[0] + f[0], e[1] + f[1]) || 1;
        return [(e[0] + f[0]) / l, (e[1] + f[1]) / l];
      };
      const s = Math.SQRT1_2;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const p = loop[i];
        const q = loop[j];
        const n0 = at(i, i);
        const n1 = at(j, i);
        const quad = (za: number, zb: number, pa: P2, qa: P2, pb: P2, qb: P2, sn: number, sz: number) => {
          const e = sz === 0 ? WALL : 1;
          const a = this.v(b, pa.x, pa.y, za, n0[0] * sn, n0[1] * sn, sz, e);
          this.v(b, qa.x, qa.y, za, n1[0] * sn, n1[1] * sn, sz, e);
          this.v(b, qb.x, qb.y, zb, n1[0] * sn, n1[1] * sn, sz, e);
          this.v(b, pb.x, pb.y, zb, n0[0] * sn, n0[1] * sn, sz, e);
          b.idx.push(a, a + 1, a + 2, a, a + 2, a + 3);
        };
        quad(z0 + k, z1 - k, p, q, p, q, 1, 0);
        if (k > 0) {
          quad(z1 - k, z1, p, q, small[h][i], small[h][j], s, s);
          quad(z0, z0 + k, small[h][i], small[h][j], p, q, s, -s);
        }
      }
    });
  }

  /** A box about (cx, cy) from z0 to z1 with corners rounded by r and edges chamfered by c. */
  box(mat: string, cx: number, cy: number, sx: number, sy: number, z0: number, z1: number, r = 1.5, c = 0.5): void {
    if (!(sx > 0) || !(sy > 0) || !(z1 > z0)) return;
    this.plate(mat, roundRect(cx, cy, sx, sy, r), [], z0, z1, Math.min(c, sx * 0.3, sy * 0.3));
  }

  /** A cap screw standing on z with its head toward +z: shank radius r. */
  screw(mat: string, r: number, z: number, seg = 16): void {
    const h = r * 1.7;
    const R = r * 1.8;
    const c = r * 0.18;
    const s = r * 0.9;
    this.turned(mat, [[R, z], [R, z + h - c], [R - c, z + h], [s, z + h], [s, z + h * 0.45], [0, z + h * 0.45]], seg);
  }

  /** A hex nut on z toward +z for a bolt of radius r, with the bolt end showing. */
  nut(mat: string, r: number, z: number): void {
    const h = r * 1.5;
    this.plate(mat, polygon(0, 0, r * 2.05, 6), [], z, z + h, r * 0.18);
    this.bar(mat, r, z + h, z + h + r * 0.7, r * 0.2, 12);
  }
}

// ---------------------------------------------------------------------------
// Outlines
// ---------------------------------------------------------------------------

export const circle = (cx: number, cy: number, r: number, n = 24): P2[] =>
  Array.from({ length: n }, (_, k) => ({ x: cx + r * Math.cos((TAU * k) / n), y: cy + r * Math.sin((TAU * k) / n) }));
export const polygon = circle;

/** Points of an arc, end points included, angles in radians. */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 12): P2[] {
  return Array.from({ length: n + 1 }, (_, k) => {
    const a = a0 + ((a1 - a0) * k) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

export function roundRect(cx: number, cy: number, sx: number, sy: number, r: number, n = 5): P2[] {
  const k = Math.max(0.01, Math.min(r, sx / 2 - 0.01, sy / 2 - 0.01));
  const X = sx / 2 - k;
  const Y = sy / 2 - k;
  const q = Math.PI / 2;
  return [
    ...arc(cx + X, cy + Y, k, 0, q, n), ...arc(cx - X, cy + Y, k, q, 2 * q, n),
    ...arc(cx - X, cy - Y, k, 2 * q, 3 * q, n), ...arc(cx + X, cy - Y, k, 3 * q, 4 * q, n),
  ];
}

/** A polygon with every corner rounded by its own radius (0 = sharp). Corners as [x, y, radius]. */
export function rounded(corners: readonly (readonly [number, number, number])[], n = 5): P2[] {
  const m = corners.length;
  const out: P2[] = [];
  corners.forEach(([x, y, r], i) => {
    const [px, py] = corners[(i - 1 + m) % m];
    const [qx, qy] = corners[(i + 1) % m];
    const la = Math.hypot(px - x, py - y);
    const lb = Math.hypot(qx - x, qy - y);
    if (r <= 0 || la < 1e-6 || lb < 1e-6) { out.push({ x, y }); return; }
    const ax = (px - x) / la, ay = (py - y) / la, bx = (qx - x) / lb, by = (qy - y) / lb;
    const half = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by))) / 2;
    if (half < 0.05 || half > Math.PI / 2 - 0.02) { out.push({ x, y }); return; }
    const t = Math.min(r / Math.tan(half), la * 0.48, lb * 0.48);
    // a quadratic curve through the two tangent points: close enough to an arc at this size
    for (let k = 0; k <= n; k++) {
      const u = k / n;
      const w = 1 - u;
      out.push({
        x: w * w * (x + ax * t) + 2 * w * u * x + u * u * (x + bx * t),
        y: w * w * (y + ay * t) + 2 * w * u * y + u * u * (y + by * t),
      });
    }
  });
  return out;
}

const area = (p: readonly P2[]): number => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a.x * b.y - b.x * a.y; }, 0) / 2;

/** The loop without repeated points, counter-clockwise or clockwise as asked. */
function wound(p: readonly P2[], ccw: boolean): P2[] {
  const q = p.filter((a, i) => { const b = p[(i + 1) % p.length]; return Math.hypot(a.x - b.x, a.y - b.y) > 1e-7; });
  return area(q) > 0 === ccw ? q : q.reverse();
}

/** Every point moved into the material by c (a counter-clockwise loop shrinks, a clockwise hole grows). */
function shrunk(p: readonly P2[], c: number): P2[] {
  const m = p.length;
  const out = p.map((q, i) => {
    const a = p[(i - 1 + m) % m];
    const b = p[(i + 1) % m];
    const la = Math.hypot(q.x - a.x, q.y - a.y) || 1;
    const lb = Math.hypot(b.x - q.x, b.y - q.y) || 1;
    // left-hand normals of the two edges (the material is on the left)
    const nx = -(q.y - a.y) / la - (b.y - q.y) / lb;
    const ny = (q.x - a.x) / la + (b.x - q.x) / lb;
    const l2 = nx * nx + ny * ny;
    if (l2 < 1e-9) return { x: q.x, y: q.y };
    const k = Math.min(2 / l2, 1); // keeps the chamfer width on both edges, limited at sharp corners
    return { x: q.x + nx * c * k, y: q.y + ny * c * k };
  });
  // A corner rounded less than the chamfer is wide would turn inside out: there the two edges beside it simply meet.
  const lost = p.map((a, i) => {
    const b = p[(i + 1) % m], c1 = out[i], c2 = out[(i + 1) % m];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    return dx * (c2.x - c1.x) + dy * (c2.y - c1.y) < 0.12 * (dx * dx + dy * dy);
  });
  const start = lost.indexOf(false);
  for (let i = start; start >= 0 && i < start + m; i++) {
    if (lost[i % m] || !lost[(i + 1) % m]) continue;
    let j = i + 1;
    while (lost[j % m]) j++; // edges i + 1 .. j - 1 are lost; edge j is the next good one
    const a = p[i % m], a1 = p[(i + 1) % m], b = p[j % m], b1 = p[(j + 1) % m], o = out[i % m], q = out[(j + 1) % m];
    const [ux, uy, vx, vy] = [a1.x - a.x, a1.y - a.y, b1.x - b.x, b1.y - b.y];
    const det = ux * vy - uy * vx;
    let meet = { x: (out[(i + 1) % m].x + out[j % m].x) / 2, y: (out[(i + 1) % m].y + out[j % m].y) / 2 };
    if (Math.abs(det) > 0.02 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) {
      const t = ((q.x - o.x) * vy - (q.y - o.y) * vx) / det;
      meet = { x: o.x + ux * t, y: o.y + uy * t };
    }
    for (let k = i + 1; k <= j; k++) out[k % m] = meet;
    i = j - 1;
  }
  return out;
}
