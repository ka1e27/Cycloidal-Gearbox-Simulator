// Geometry of the 3D arm model, part by part, from its plan (plan.ts). Only shapes and material names here; colours, light
// and the camera are in scene.ts. A material name that ends in "*" marks a cover: a part in front of the discs that "See inside
// the gearboxes" makes see-through.
import type { V3 } from '../viz/view3d';
import { cross, dot, perpRef, scl } from '../viz/view3d';
import {
  ARM_PLATE, CRADLE, FLANGE, MOTOR_PLATE, SWING_GAP, gearAxes, holeStart,
  type ArmPlan, type GearLook, type JointPlan, type LinkPlan, type P2,
} from './plan';
import { Mesher, arc, circle, flipped, rounded, type Buf, type Place } from './mesher';

/** A disc of a gearbox: it moves on its own (see discPose), so it is not part of a body. */
export interface DiscPart { joint: number; k: number; place: Place; bufs: Map<string, Buf> }
export interface ArmParts {
  /** One per body, triangles by material name */
  bodies: Map<string, Buf>[];
  discs: DiscPart[];
}

const neg = (v: V3): V3 => scl(v, -1);
/** Placement with z along `z` and x along `x`. */
const place = (o: V3, x: V3, z: V3): Place => ({ o, x, y: cross(z, x), z });
const polar = (r: number, a: number): P2 => ({ x: r * Math.cos(a), y: r * Math.sin(a) });
const around = (n: number, r: number, fn: (q: P2, k: number) => void, a0 = 0) => {
  for (let k = 0; k < n; k++) fn(polar(r, a0 + (2 * Math.PI * k) / n), k);
};
/** Width of the coloured rim of each housing plate (the joint's load), mm: up to the bolt heads. */
const rimWidth = (j: JointPlan): number => {
  const g = j.gear;
  if (!g) return Math.min(3.4, j.R * 0.12);
  const inside = g.ring ? j.R * 0.94 : g.Rp + g.shank * 0.92;
  return Math.max(1, Math.min(3.4, j.R - inside - 0.4));
};

export function buildArm(plan: ArmPlan): ArmParts {
  const n = plan.joints.length;
  const mesh = Array.from({ length: n + 1 }, () => new Mesher());
  const discs: DiscPart[] = [];

  plan.joints.forEach((j, i) => {
    const body = mesh[i];
    const inner = i > 0 ? plan.links[i - 1] : null;
    const c: V3 = i === 0 ? scl(j.axis, j.shift) : scl(inner!.dir, inner!.length);
    const axes = gearAxes(j);
    const at: Place = { o: c, x: axes.x, y: axes.y, z: j.axis };
    // fixed side
    if (j.drive === 'servo' && j.kind === 'hinge') servoBody(body, j, place(c, j.inDir, j.axis), i === 0 ? plan : null);
    else body.at(at, () => housing(body, j));
    if (j.motor) motorOn(body, j, at, inner, i === 0);
    if (j.kind === 'hinge') {
      if (j.drive !== 'servo') cradle(body, j, c, inner, plan, i);
    } else if (inner && !j.motor) collarBehind(body, j, at, inner);
    // moving side
    const out = mesh[i + 1];
    const o: V3 = scl(j.axis, j.shift);
    const link = plan.links[i];
    if (j.drive === 'servo' && j.kind === 'hinge') servoArm(out, j, link, place(o, j.outDir, j.axis));
    else {
      out.at({ o, x: axes.x, y: axes.y, z: j.axis }, () => outputPlate(out, j));
      if (j.kind === 'hinge') sideArm(out, j, link, place(o, j.outDir, j.axis));
      else flange(out, j, link, { o, x: axes.x, y: axes.y, z: j.axis }, plan, i === 0);
    }
    tube(out, link);
    if (j.gear) for (let k = 0; k < j.gear.discs; k++) discs.push(disc(j.gear, i, k, at));
  });
  base(mesh[0], plan);
  gripper(mesh[n], plan);
  return { bodies: mesh.map((m) => m.bufs), discs };
}

// ---------------------------------------------------------------------------
// Gearbox
// ---------------------------------------------------------------------------

/** Free opening of the housing plates: room for the inner pins to go round, clear of the bolts. */
const openingOf = (g: GearLook): number => Math.max(g.Rw * 0.5, Math.min(g.Rw + g.rw + 1.2, g.Rp - g.shank / 2 - 1.5));

/** Housing plates with a coloured rim, the outer pins with their bolts, or the toothed ring. */
function housing(m: Mesher, j: JointPlan): void {
  const g = j.gear;
  const { R, half: h, plate: p } = j;
  const rim = rimWidth(j);
  if (!g) {
    // a servo in line, or a gearbox that cannot be computed: a closed drum
    m.ring('status', R - rim, R, h - p, h);
    m.ring('status', R - rim, R, -h, -h + p);
    m.bar('bracket', R - rim + 0.01, -h + 0.3, h - 0.3, 0.3, 72);
    m.ring('bracket', R * 0.5, R - 0.8, -h + p + 0.3, h - p - 0.3, 0.6);
    return;
  }
  const s = h - p;
  const hole = openingOf(g);
  for (const front of [true, false]) {
    const z = front ? s : -h;
    m.ring(front ? 'plate*' : 'plate', hole, R - rim, z, z + p, 0.35, 96);
    m.ring('status', R - rim, R, z, z + p, 0.5, 96);
  }
  const boltR = g.shank / 2;
  if (g.ring) {
    // teeth machined into the housing: a solid ring between two covers, held by six bolts
    m.plate(g.ringFinish === 'aluminium' ? 'plate' : g.ringFinish, circle(0, 0, R - 0.6, 128), [g.ring], -s, s, 0.25);
    const root = g.ring.reduce((x, q) => Math.max(x, Math.hypot(q.x, q.y)), 0);
    const r = Math.max(0.8, Math.min(1.5, (R - root) * 0.3));
    around(6, (root + R - rim) / 2, (q) => m.at(m.moved(q.x, q.y, 0), () => m.screw('bolt*', r, h)), Math.PI / 6);
    return;
  }
  const solid = g.outer === 'solid';
  const both = g.outer === 'standoff';
  around(g.Zp, g.Rp, (q) => {
    m.at(m.moved(q.x, q.y, 0), () => {
      m.bar(g.outer === 'boltBushing' ? 'bushing' : 'steel', g.rr, -s + 0.12, s - 0.12, 0.25, 20);
      if (solid) {
        m.bar('steel*', g.rr, h - 0.4, h + 0.35, 0.25, 18);
        m.bar('steel', g.rr, -h - 0.35, -h + 0.4, 0.25, 18);
      } else {
        m.screw('bolt*', boltR, h);
        m.back(() => (both ? m.screw('bolt', boltR, h) : m.nut('bolt', boltR, h)));
      }
    });
  });
}

/** Output plate with the inner pins and the tie ring at their far ends. */
function outputPlate(m: Mesher, j: JointPlan): void {
  const g = j.gear;
  const { r, z0, z1 } = j.out;
  m.ring('plate*', Math.min(4, r * 0.3), r, z0, z1, 0.5, 72);
  if (!g) return;
  const s = j.half - j.plate;
  around(g.Zw, g.Rw, (q) => m.at(m.moved(q.x, q.y, 0), () => m.bar('steel', g.rw, -s - Math.min(3, j.plate * 0.6), z0 + 0.1, 0.3, 24)));
  const ro = openingOf(g) - 0.7;
  const ri = Math.max(1, g.Rw - g.rw - 1.8);
  if (ro > ri + 1) m.ring('plate', ri, ro, -s - Math.min(3.4, j.plate * 0.8), -s - 0.3, 0.4, 72);
}

/** The cycloid disc with its bearing and cam. The place is the housing's; discPose moves the disc within it. */
function disc(g: GearLook, joint: number, k: number, at: Place): DiscPart {
  const m = new Mesher();
  const z0 = -g.span / 2 + g.gap + k * (g.L + g.gap);
  const z1 = z0 + g.L;
  const bore = g.Db / 2;
  const holes: P2[][] = bore > 0.5 ? [circle(0, 0, bore, 48)] : [];
  if (g.holes) for (let i = 0; i < g.Zw; i++) { const q = polar(g.Rw, holeStart(g, k) + (2 * Math.PI * i) / g.Zw); holes.push(circle(q.x, q.y, g.dh / 2, 32)); }
  m.plate(`disc-${g.discFinish}`, g.profile, holes, z0, z1, Math.min(0.35, g.e * 0.3));
  if (bore > 0.5) {
    // the bearing on its eccentric cam
    m.ring('steel', bore * 0.8, bore - 0.05, z0 + 0.4, z1 - 0.4, 0.3, 48);
    m.ring('bolt', bore * 0.66, bore * 0.8, z0 + 0.9, z1 - 0.9, 0.1, 48);
    m.ring('steel', bore * 0.5, bore * 0.66, z0 + 0.4, z1 - 0.4, 0.3, 48);
    m.bar('bracket', bore * 0.5, z0 + 0.2, z1 - 0.2, 0.3, 40);
  }
  return { joint, k, place: at, bufs: m.bufs };
}

// ---------------------------------------------------------------------------
// Motor, and the cage that holds an inline joint
// ---------------------------------------------------------------------------

function stepper(m: Mesher, size: number, length: number): void {
  const bell = Math.min(8, length * 0.24);
  m.box('bell', 0, 0, size, size, 0, bell, size * 0.09, 0.6);
  m.box('motor', 0, 0, size * 0.97, size * 0.97, bell, length - bell, size * 0.15, 0.2);
  m.box('bell', 0, 0, size, size, length - bell, length, size * 0.09, 0.8);
  const d = size * 0.366;
  for (const [x, y] of [[d, d], [-d, d], [-d, -d], [d, -d]] as const) m.at(m.moved(x, y, 0), () => m.screw('bolt', size * 0.035, length - 0.2, 12));
  m.bar('steel', size * 0.06, length - 0.5, length + size * 0.05, 0.3, 16);
  m.box('servo', 0, -size / 2 - size * 0.05, size * 0.38, size * 0.16, length - bell - size * 0.02, length - bell * 0.15, 1, 0.3);
}

function motorOn(m: Mesher, j: JointPlan, at: Place, inner: LinkPlan | null, isBase: boolean): void {
  const mot = j.motor!;
  const h = j.half;
  const g = j.gear;
  const rear = flipped(at);
  m.at(rear, () => {
    if (!isBase || j.kind === 'hinge') {
      const nuts = g && !g.ring ? g.Rp - g.shank * 1.05 - 0.6 : j.R - rimWidth(j);
      const fits = j.kind === 'hinge' && mot.size * 0.55 < nuts;
      if (fits) m.bar('plate', nuts, h, h + MOTOR_PLATE, 0.5, 64);
      else {
        // over the nuts, on spacers
        m.bar('plate', Math.max(j.R * 0.97, mot.size * 0.6), h + 2.6, h + MOTOR_PLATE, 0.4, 72);
        around(6, (g ? openingOf(g) : j.R * 0.7) - 0.5, (q) => m.at(m.moved(q.x, q.y, 0), () => m.bar('steel', 2, h, h + 2.7, 0.1, 14)));
      }
    }
    m.at(m.moved(0, 0, h + MOTOR_PLATE), () => stepper(m, mot.size, mot.length));
  });
  if (j.kind !== 'inline' || isBase || !inner) return;
  // the cage: four rods beside the motor carry the load past it to a flange on the tube
  const rod = Math.max(2.2, mot.size * 0.07);
  const rc = mot.size / 2 + rod + 1.4;
  const z0 = h + MOTOR_PLATE;
  const z1 = z0 + mot.length + 4;
  m.at(rear, () => {
    around(4, rc, (q) => m.at(m.moved(q.x, q.y, 0), () => {
      m.bar('steel', rod, z0 - 0.2, z1 + 0.2, 0.2, 20);
      m.screw('bolt', rod * 0.6, z1 + FLANGE, 14);
    }));
    m.bar('bracket', rc + rod + 2, z1, z1 + FLANGE, 0.8, 64);
    socket(m, inner.d, z1 + FLANGE - 0.2, Math.max(z1 + FLANGE + 3, inner.length - (inner.tube?.b ?? inner.b0 - 3)));
  });
}

/** A socket for a tube end along z: a collar with a clamping ring. */
function socket(m: Mesher, d: number, z0: number, z1: number): void {
  const r = d / 2 + 3.4;
  const l = z1 - z0;
  if (l <= 0.5) return;
  const k = Math.min(3.2, l * 0.3);
  m.turned('bracket', [
    [0, z0], [r, z0], [r, z1 - k - 1.2], [r - 0.9, z1 - k - 0.8], [r - 0.9, z1 - k - 0.2], [r + 0.5, z1 - k + 0.1], [r + 0.5, z1 - 0.6], [r - 0.2, z1], [d / 2 - 0.1, z1],
  ], 48);
}

/** The collar behind an inline servo (it has no motor cage). */
function collarBehind(m: Mesher, j: JointPlan, at: Place, inner: LinkPlan): void {
  m.at(flipped(at), () => {
    m.bar('bracket', j.R * 0.86, j.half, j.half + 2, 0.6, 56);
    socket(m, inner.d, j.half + 1.8, Math.max(j.half + 4, inner.length - (inner.tube?.b ?? inner.b0 - 3)));
  });
}

// ---------------------------------------------------------------------------
// Hinge joints: cradle and side arm
// ---------------------------------------------------------------------------

/** The cradle that hugs the housing from the side the link comes from: a socket for its tube, or a foot on what is below. */
function cradle(m: Mesher, j: JointPlan, c: V3, inner: LinkPlan | null, plan: ArmPlan, i: number): void {
  const x = neg(i === 0 ? [0, 0, 1] : j.inDir);
  const R = j.R + 0.15;
  const a = 0.88; // half angle it hugs, rad
  const thin = 2.6;
  const d = inner?.d ?? plan.links[0].d;
  const w = d / 2 + 5;
  const tip = polar(R + thin, a);
  const hug = arc(0, 0, R, a, -a, 28); // back along the housing, top to bottom
  const end = hug[0];
  const z = j.half - 0.4;
  const at = place(c, x, j.axis);
  const tubeEnd = inner?.tube ? inner.length - inner.tube.b : null;
  if (tubeEnd != null) {
    const xs = j.R + CRADLE + 2.5;
    m.at(at, () => m.plate('bracket', [...rounded([[end.x, -end.y, 0], [tip.x, -tip.y, 1], [xs, -w, 3], [xs, w, 3], [tip.x, tip.y, 1], [end.x, end.y, 0]]), ...hug], [], -z, z, 0.9));
    m.at(place(c, j.axis, x), () => socket(m, d, xs - 0.6, tubeEnd));
    return;
  }
  // straight down onto the turntable, the ground plate, or the parts of the joint before it
  const foot = i === 0 ? -plan.base.z - plan.base.plate : Math.max(j.R + CRADLE + 0.5, inner!.length - inner!.a0);
  const wide = Math.min(Math.max(w, j.R * 0.66), i > 0 && plan.joints[i - 1].kind === 'inline' ? plan.joints[i - 1].R * 0.94 : 1e9);
  const slim = Math.min(wide, w * 1.1);
  const tall = foot - j.R > j.R * 0.5;
  m.at(at, () => {
    m.plate('bracket', [
      ...rounded(tall
        ? [[end.x, -end.y, 0], [tip.x, -tip.y, 1], [j.R + CRADLE + 4, -slim, 8], [foot - 8, -slim, 6], [foot, -wide, 1], [foot, wide, 1], [foot - 8, slim, 6], [j.R + CRADLE + 4, slim, 8], [tip.x, tip.y, 1], [end.x, end.y, 0]]
        : [[end.x, -end.y, 0], [tip.x, -tip.y, 1], [foot, -wide, 1.2], [foot, wide, 1.2], [tip.x, tip.y, 1], [end.x, end.y, 0]]), ...hug,
    ], [], -z, z, 0.9);
    // the foot, wider than the housing is deep, with its screws
    const t = Math.min(4, Math.max(1.5, foot - j.R - 1));
    m.at({ o: m.moved(foot - t, 0, 0).o, x: j.axis, y: cross(x, j.axis), z: x }, () => m.box('bracket', 0, 0, 2 * z + 15, wide * 1.5, 0, t, 3, 0.7));
    m.at({ o: m.moved(foot - t, 0, 0).o, x: j.axis, y: cross(neg(x), j.axis), z: neg(x) }, () => {
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) m.at(m.moved(sx * (z + 3.8), sy * wide * 0.52, 0), () => m.screw('bolt', 1.6, -0.1, 14));
    });
  });
}

/** From the output plate around the housing to the tube, which runs in the middle plane of the housing. */
function sideArm(m: Mesher, j: JointPlan, link: LinkPlan, at: Place): void {
  const g = j.gear;
  const z1 = j.out.z1;
  const top = z1 + ARM_PLATE;
  const d = link.d;
  const w = d / 2 + 4.5;
  const x0 = j.R + SWING_GAP;
  const xEnd = link.tube ? link.tube.a : x0 + Math.max(6, Math.min(0.9 * d, link.b0 - link.a0));
  const x1 = link.tube ? Math.max(x0 + 4, xEnd - Math.min(6, d * 0.3)) : xEnd;
  const hub = Math.min(j.out.r - 1, g ? g.Rw + g.rw + 2.4 : j.out.r * 0.9);
  // the flat arm over the output plate: a round hub that tapers to the width of the tube block
  const P = { x: x0 + 2, y: w };
  const lp = Math.hypot(P.x, P.y);
  const ta = Math.atan2(P.y, P.x) + Math.acos(Math.min(1, hub / lp));
  const rim = arc(0, 0, hub, ta, 2 * Math.PI - ta, 48);
  m.at(at, () => {
    m.plate('bracket*', [...rounded([[P.x, -P.y, 0], [x1 + 0.1, -w, 1.2], [x1 + 0.1, w, 1.2], [P.x, P.y, 0]]), ...rim], [circle(0, 0, Math.min(7, hub * 0.36), 40)], z1, top, 0.9);
    m.bar('plate*', Math.min(6.4, hub * 0.32), z1, top + 1.2, 0.8, 40);
    m.screw('bolt*', Math.min(2, hub * 0.09), top + 1.1, 16);
    const n = g?.Zw ?? 6;
    const r = Math.min(2, (g ? g.rw : 2.5) * 0.62);
    around(n, g ? g.Rw : hub * 0.8, (q) => m.at(m.moved(q.x, q.y, 0), () => m.screw('bolt*', r, top, 16)));
  });
  // the block that brings the arm back to the middle: flat under the arm, round about the tube
  const across: Place = { o: at.o, x: at.z, y: neg(at.y), z: at.x };
  m.at(across, () => m.plate('bracket', [{ x: top - 0.5, y: -w + 0.6 }, { x: top - 0.5, y: w - 0.6 }, ...arc(0, 0, w - 0.6, Math.PI / 2, 1.5 * Math.PI, 28)], [], x0, x1, 1.4));
  // clamp screws on the block, across the tube
  m.at({ o: at.o, x: at.x, y: at.z, z: neg(at.y) }, () => {
    for (const s of [-1, 1]) if (x1 - x0 > 9) m.at(m.moved((x0 + x1) / 2 + s * Math.min(6, (x1 - x0) * 0.24), 0, 0), () => m.screw('bolt', 1.7, w - 0.8, 14));
  });
  if (link.tube) m.at(place(at.o, at.z, at.x), () => socket(m, d, x1 - 0.5, xEnd));
}

// ---------------------------------------------------------------------------
// Inline joints: flange, turntable
// ---------------------------------------------------------------------------

function flange(m: Mesher, j: JointPlan, link: LinkPlan, at: Place, plan: ArmPlan, isBase: boolean): void {
  const g = j.gear;
  const z1 = j.out.z1;
  const t = isBase ? ARM_PLATE : FLANGE;
  const r = isBase ? Math.max(j.R * 1.02, j.out.r + 3) : j.out.r - 0.6;
  m.at(at, () => {
    m.bar('bracket', r, z1, z1 + t, 1, 96);
    const n = g?.Zw ?? 6;
    const rs = Math.min(2, (g ? g.rw : 2.5) * 0.62);
    const next = plan.joints[link.index + 1];
    const clear = !isBase || !next || next.kind === 'inline' || !!link.tube; // a cradle's foot covers the middle of the turntable
    if (clear) around(n, g ? g.Rw : r * 0.72, (q) => m.at(m.moved(q.x, q.y, 0), () => m.screw('bolt', rs, z1 + t, 16)), Math.PI / 6);
    else around(8, r - 5, (q) => m.at(m.moved(q.x, q.y, 0), () => m.screw('bolt', rs * 0.9, z1 + t, 14)), Math.PI / 8);
    const from = z1 + t - 0.2;
    if (link.tube) socket(m, link.d, from, link.tube.a - j.shift);
    else if (!next || next.kind === 'inline') socket(m, link.d, from, Math.max(from + 4, link.b0 - j.shift + 1));
  });
}

// ---------------------------------------------------------------------------
// Tubes, base, servo, gripper
// ---------------------------------------------------------------------------

/** Pieces a tube is cut into along its length, each end with its own bending colour. */
const TUBE_STEPS = 28;

function tube(m: Mesher, link: LinkPlan): void {
  if (!link.tube) return;
  const a = link.tube.a - 2.5;
  const b = link.tube.b + 2.5;
  const r = link.d / 2;
  const prof: [number, number][] = [];
  const t: number[] = [];
  for (let k = 0; k <= TUBE_STEPS; k++) {
    const z = a + ((b - a) * k) / TUBE_STEPS;
    prof.push([r, z]);
    t.push(link.length > 0 ? Math.max(0, Math.min(1, z / link.length)) : 0);
  }
  m.at(place([0, 0, 0], perpRef(link.dir), link.dir), () => m.turned('tube', prof, 56, t));
}

function base(m: Mesher, plan: ArmPlan): void {
  const b = plan.base;
  const at: Place = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  m.at(at, () => {
    m.box('bracket', 0, 0, 2 * b.half, 2 * b.half, b.z, b.z + b.plate, b.half * 0.2, 1.4);
    const q = b.half * 0.84;
    for (const [x, y] of [[q, q], [-q, q], [-q, -q], [q, -q]] as const) m.at(m.moved(x, y, 0), () => m.screw('bolt', Math.max(1.8, b.half * 0.028), b.z + b.plate - 0.2));
    if (!b.deck) return;
    const { z0, z1, half } = b.deck;
    m.box('plate', 0, 0, 2 * half, 2 * half, z0, z1, half * 0.26, 0.7);
    const p = half * 0.76;
    const r = Math.max(3, half * 0.085);
    for (const [x, y] of [[p, p], [-p, p], [-p, -p], [p, -p]] as const) {
      m.at(m.moved(x, y, 0), () => {
        m.bar('steel', r, b.z + b.plate - 0.1, z0 + 0.1, 0.4, 24);
        m.screw('bolt', r * 0.6, z1 - 0.1);
      });
    }
  });
}

/** A standard servo in its holder; the holder ends in the socket of the inner link. Place: x along the inner link, z the axis. */
function servoBody(m: Mesher, j: JointPlan, at: Place, onGround: ArmPlan | null): void {
  const k = j.servo;
  if (onGround) {
    const top = -34 * k;
    const foot = onGround.base.z + onGround.base.plate;
    m.at({ o: at.o, x: at.y, y: at.z, z: at.x }, () => {
      m.box('bracket', 0, 0, 27 * k, 30 * k, foot - 0.2, top + 0.4, 3 * k, 0.8 * k);
      m.box('bracket', 0, 0, 44 * k, 46 * k, foot - 0.2, foot + 4 * k, 4 * k, 0.8 * k);
    });
  }
  m.at(at, () => {
    m.box('servo', -10 * k, 0, 40 * k, 20 * k, -19 * k, -7 * k, 1.6 * k, 0.6 * k);
    m.box('bell', -10 * k, 0, 39.4 * k, 19.4 * k, -7 * k, 9 * k, 1.6 * k, 0.1);
    m.box('servo', -10 * k, 0, 40 * k, 20 * k, 9 * k, 19 * k, 1.6 * k, 0.6 * k);
    m.bar('servo', 7 * k, 19 * k - 0.1, 19.8 * k, 0.3, 32);
    m.ring('status', 7.6 * k, 12 * k, 18.6 * k, 21.4 * k, 0.4 * k, 48);
    m.back(() => m.ring('status', 5 * k, 9.6 * k, 18.6 * k, 21.4 * k, 0.4 * k, 48));
    // holder: a back plate with two cheeks above and below the servo
    m.box('bracket', -32.4 * k, 0, 4 * k, 27 * k, -15 * k, 15 * k, 1.2 * k, 0.6 * k);
    for (const s of [-1, 1]) {
      m.box('bracket', -20 * k, s * 11.8 * k, 28 * k, 3.4 * k, -13 * k, 13 * k, 1 * k, 0.6 * k);
      for (const z of [-7 * k, 7 * k]) m.at({ o: m.moved(-16 * k, s * 13.4 * k, z).o, x: at.x, y: scl(at.z, -s), z: scl(at.y, s) }, () => m.screw('bolt', 1.3 * k, 0, 12));
    }
  });
}

/** U bracket on the servo horn, with the socket of the outer link. */
function servoArm(m: Mesher, j: JointPlan, link: LinkPlan, at: Place): void {
  const k = j.servo;
  const z = 21.6 * k;
  const x1 = 30 * k;
  const w = 11 * k;
  const r = 10.5 * k;
  const ta = Math.atan2(w, x1) + Math.acos(Math.min(1, r / Math.hypot(x1, w)));
  const outline: P2[] = [{ x: x1, y: -w }, { x: x1, y: w }, ...arc(0, 0, r, ta, 2 * Math.PI - ta, 28)];
  m.at(at, () => {
    const side = () => {
      m.plate('plate', outline, [], z, z + 3 * k, 0.5 * k);
      m.bar('steel', 3.4 * k, z + 3 * k - 0.1, z + 4.2 * k, 0.3, 24);
      around(4, 6.6 * k, (q) => m.at(m.moved(q.x, q.y, 0), () => m.screw('bolt', 0.9 * k, z + 3 * k, 12)), Math.PI / 4);
    };
    side();
    m.back(side);
    m.box('plate', x1 - 1.6 * k, 0, 3.2 * k, 2 * w, -(z + 3 * k), z + 3 * k, 0.5, 0.5 * k);
  });
  if (link.tube) m.at(place(at.o, at.z, at.x), () => { m.bar('bracket', link.d / 2 + 6, x1 - 0.2, x1 + 3, 0.6, 40); socket(m, link.d, x1 + 2.5, Math.max(x1 + 4, link.tube!.a)); });
}

function gripper(m: Mesher, plan: ArmPlan): void {
  const n = plan.joints.length;
  const link = plan.links[n - 1];
  const j = plan.joints[n - 1];
  const t = plan.tool;
  const z = link.dir;
  // the fingers open across the last joint's axis, so the side view looks between them
  const x = Math.abs(dot(j.axis, z)) < 0.9 ? cross(j.axis, z) : perpRef(z);
  const tip = scl(z, link.length);
  const at = place(tip, x, z);
  const { open, palmFace, palm, finger } = t;
  const zf = -palmFace;
  const zb = zf - palm;
  m.at(at, () => {
    const sx = 2 * (open + finger.t) + finger.t;
    m.box('bracket', 0, 0, sx, finger.w * 1.2, zb, zf, 2.4, 0.9);
    m.box('bolt', 0, 0, sx * 0.94, finger.w * 0.42, zf - 0.5, zf + 0.8, 0.8, 0.2); // the slide the fingers run in
    for (const s of [-1, 1]) {
      const c = s * (open + finger.t / 2 + 0.35);
      m.box('bracket', c, 0, finger.t, finger.w, zf + 0.3, finger.past, 1.2, 0.8);
      if (t.payload > 0) m.box('rubber', s * (open + 0.1), 0, 1.6, finger.w * 0.86, -t.payload * 0.7, finger.past - 1, 0.6, 0.2);
      m.at({ o: m.moved(s * (sx / 2 - 0.2), 0, (zf + zb) / 2).o, x: at.z, y: scl(at.y, -s), z: scl(at.x, s) }, () => m.screw('bolt', finger.t * 0.24, 0, 12));
    }
    if (t.payload > 0) m.box('payload', 0, 0, 2 * t.payload, 2 * t.payload, -t.payload, t.payload, t.payload * 0.14, t.payload * 0.07);
  });
  const tube = link.tube;
  if (tube) m.at(place([0, 0, 0], x, neg(z)), () => socket(m, link.d, palmFace + palm - link.length - 0.2, -tube.b));
}

/** Number of triangles, for tests and the speed budget. */
export const triangles = (parts: ArmParts): number =>
  [...parts.bodies, ...parts.discs.map((d) => d.bufs)].reduce((s, m) => s + [...m.values()].reduce((q, b) => q + b.idx.length / 3, 0), 0);
