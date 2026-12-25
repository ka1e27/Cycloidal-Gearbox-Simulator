// Plan of the 3D arm model: which parts each joint and link is made of and how big they are (mm), worked out from the user's
// own arm and gearboxes. Pure TypeScript without three.js: the overlay of the 3D view needs the same sizes for its labels,
// marks and drag areas, also before the model itself has loaded.
//
// How the arm is built (the parts the app exports as DXF, plus what holds them together):
//   * gearbox: two round housing plates with the outer pins between them, the cycloid disc(s), the inner pins, the output
//     plate, and a stepper motor on the back;
//   * hinge joint (its axis is across the link): the housing sits in a cradle at the end of the inner link; the outer link
//     hangs on the output plate by a side arm that reaches around the housing;
//   * inline joint (its axis runs along the link): the motor sits in line, in a cage of four rods;
//   * base: the first joint stands on a ground plate, lowered along its axis as far as the next joint needs room (where a
//     joint sits along its own axis changes no torque);
//   * servo joint: a servo in a holder with a U bracket on its horn;
//   * tool: a two-finger gripper that holds the payload at the tool tip.
//
// Bodies: body 0 stands on the ground. Body k (k >= 1) is all that turns with joint k-1: its output side, the link, and the
// fixed side of the next joint (or the tool). A body is modelled in the axes of the zero pose (arm straight out) with its
// origin at joint k-1 (body 0: at joint 0), so at any pose it only needs the chain's rotation and the joint position.
import {
  rodrigues, zeroPoseFrames, type ArmInputs, type ArmJoint, type DriveType, type GearboxModel, type MaterialProps, type OuterPinConstruction,
} from '../../calc';
import { add, cross, dot, perpRef, scl, type V3 } from '../viz/view3d';

export interface P2 { x: number; y: number }
/** What a material looks like in the model */
export type Finish = 'steel' | 'aluminium' | 'plastic';

/** The gearbox of a joint as it is drawn, mm. */
export interface GearLook {
  Zp: number; Zw: number; Zc: number; e: number; rr: number; rw: number; Rp: number; Rw: number;
  /** Inner hole diameter, bearing bore of the disc */
  dh: number; Db: number;
  L: number; gap: number; discs: number;
  /** Outer pin span between the housing plates */
  span: number;
  /** Housing radius */
  R: number;
  outer: OuterPinConstruction;
  /** Bolt shank diameter in the housing plates */
  shank: number;
  /** Disc outline about its own centre, lobe 1 as the engine draws it at theta 0 */
  profile: P2[];
  /** The inner holes can be drawn (they do not touch each other, the bore or the outline) */
  holes: boolean;
  /** Tooth profile of an integral ring, or null with pins */
  ring: P2[] | null;
  discFinish: Finish;
  ringFinish: Finish;
}

export interface MotorLook { size: number; length: number }

export interface JointPlan {
  index: number;
  kind: 'hinge' | 'inline';
  drive: DriveType;
  /** Rotation axis at the zero pose; the output side looks along it */
  axis: V3;
  /** Direction of the link that arrives, and of the one that leaves, at the zero pose */
  inDir: V3;
  outDir: V3;
  /** How far the housing sits along the axis from the joint centre, mm (the base joint is lowered, else 0) */
  shift: number;
  /** Housing: a cylinder about the axis, radius and half depth, mm */
  R: number;
  half: number;
  /** null: a servo, or a gearbox whose inputs cannot be computed (then a closed drum is drawn) */
  gear: GearLook | null;
  /** Thickness of each housing plate */
  plate: number;
  /** Output plate: radius, and where it starts and ends along the axis from the housing centre */
  out: { r: number; z0: number; z1: number };
  motor: MotorLook | null;
  /** Size factor of the servo (1 = a standard 40 x 20 x 38 mm servo) */
  servo: number;
}

export interface LinkPlan {
  index: number;
  /** Joint to joint, mm (the user's number) */
  length: number;
  dir: V3;
  /** Tube diameter */
  d: number;
  /** Where the fixed parts of the two ends stop, mm from the inner joint along the link */
  a0: number;
  b0: number;
  /** The visible tube from a to b, or null when the two ends leave no room for one */
  tube: { a: number; b: number } | null;
}

export interface BasePlan {
  /** Ground height, half width of the square ground plate and its thickness */
  z: number;
  half: number;
  plate: number;
  /** First joint in line with the ground: the deck that carries it, on four posts around the motor. null for a pitch first */
  deck: { z0: number; z1: number; half: number } | null;
}

export interface ToolPlan {
  /** Half size of the payload block (0 = no payload) */
  payload: number;
  /** Half opening between the fingers */
  open: number;
  /** Distance of the palm's front face from the tool tip, and its thickness */
  palmFace: number;
  palm: number;
  finger: { t: number; w: number; past: number };
}

export interface ArmPlan {
  joints: JointPlan[];
  links: LinkPlan[];
  base: BasePlan;
  tool: ToolPlan;
  /** Total length of the links, mm (never 0) */
  size: number;
  /** Balls that wrap the model, for framing: body, centre in the body's axes, radius */
  balls: { body: number; c: V3; r: number }[];
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const len0 = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.min(x, 1e7) : 0);

/** Gap between a housing and the side arm that swings around it, mm */
export const SWING_GAP = 5;
/** Thickness of the cradle where it hugs the housing, mm */
export const CRADLE = 5;
/** Motor plate and cage flange, mm */
export const MOTOR_PLATE = 5;
export const FLANGE = 5;
/** Output plate and the turntable or side arm bolted onto it, mm */
export const OUT_PLATE = 5;
export const ARM_PLATE = 7;

// ---------------------------------------------------------------------------
// One gearbox
// ---------------------------------------------------------------------------

/** Metals are told apart by stiffness: steel is about three times as stiff as aluminium. */
export function finishOf(m: Pick<MaterialProps, 'kind' | 'E'>): Finish {
  return m.kind === 'polymer' ? 'plastic' : m.E > 130000 ? 'steel' : 'aluminium';
}

/** What the gearbox looks like, or null when its inputs cannot be computed. */
export function gearLook(model: GearboxModel): GearLook | null {
  const { result, inputs } = model;
  const d = result.derived;
  if (!result.valid || !(d.housingOD > 0) || !(d.span > 0)) return null;
  const profile = model.profilePoints(clamp(d.Zc * 22, 300, 900));
  if (!profile || profile.length < 3 || profile.some((q) => !Number.isFinite(q.x) || !Number.isFinite(q.y))) return null;
  const ring = inputs.outerPin.construction === 'integral' ? model.ringProfile(0.03) : null;
  const R = d.housingOD / 2;
  return {
    Zp: inputs.Zp, Zw: inputs.Zw, Zc: d.Zc, e: inputs.e, rr: inputs.rr, rw: inputs.rw, Rp: d.Rp, Rw: d.Rw, dh: d.dh, Db: inputs.Db,
    L: inputs.L, gap: inputs.gap, discs: inputs.discs === 2 ? 2 : 1, span: d.span, R,
    outer: inputs.outerPin.construction,
    shank: inputs.outerPin.construction === 'boltBushing' ? inputs.outerPin.shankDia : inputs.rr * 1.2,
    profile, holes: Math.min(d.ligBore, d.ligHoles, d.ligRoot) > 0.05, ring,
    discFinish: finishOf(inputs.discMaterial),
    ringFinish: inputs.outerPin.construction === 'integral' ? finishOf(inputs.outerPin.material) : 'aluminium',
  };
}

/**
 * Where a disc sits in its housing when the joint has turned by q (rad). Turning the input by theta moves the disc centre
 * around a circle of radius e and turns the disc back by theta / Zc; the output follows the disc, so theta = -Zc q. The
 * second disc rides on the opposite side of the cam. Same convention as the engine's `drawingAt`.
 */
export function discPose(g: Pick<GearLook, 'e' | 'Zc'>, q: number, k: number): { x: number; y: number; turn: number } {
  const theta = -g.Zc * q + k * Math.PI;
  return { x: g.e * Math.cos(theta), y: g.e * Math.sin(theta), turn: -theta / g.Zc };
}
/** Angle of the first inner hole of disc k in the disc's own axes: disc 2 has its holes half a lobe on, so both sit on the pins. */
export const holeStart = (g: Pick<GearLook, 'Zc'>, k: number): number => (k * Math.PI) / g.Zc;

/** The two axes across a joint's axis that its pins and discs are laid out on. */
export function gearAxes(j: Pick<JointPlan, 'kind' | 'axis' | 'outDir'>): { x: V3; y: V3 } {
  const x = j.kind === 'hinge' ? j.outDir : perpRef(j.axis);
  return { x, y: cross(j.axis, x) };
}

// ---------------------------------------------------------------------------
// Motor
// ---------------------------------------------------------------------------

const NEMA = { n17: { size: 42.3, length: 40 }, n17s: { size: 42.3, length: 26 }, n23: { size: 56.4, length: 56 }, n34: { size: 86, length: 80 } };
/** Stepper size from the motor's name or torque; without a motor, one that suits the housing. A small housing gets a small motor. */
export function motorLook(joint: Pick<ArmJoint, 'motor'>, R: number): MotorLook {
  const m = joint.motor;
  const T = m?.Tpeak_Nm ?? m?.Tcont_Nm ?? null;
  const name = m?.name ?? '';
  let k = R < 62 ? NEMA.n17 : R < 100 ? NEMA.n23 : NEMA.n34;
  if (/nema\s*17/i.test(name)) k = /short/i.test(name) ? NEMA.n17s : NEMA.n17;
  else if (/nema\s*23/i.test(name)) k = NEMA.n23;
  else if (/nema\s*34/i.test(name)) k = NEMA.n34;
  else if (T != null && T > 0) k = T <= 0.3 ? NEMA.n17s : T <= 0.9 ? NEMA.n17 : T <= 3.5 ? NEMA.n23 : NEMA.n34;
  const s = Math.min(1, (2.1 * R) / k.size);
  return { size: k.size * s, length: k.length * s };
}

// ---------------------------------------------------------------------------
// The whole arm
// ---------------------------------------------------------------------------

/** Radius that stands for a joint when tubes are sized. */
const bulk = (j: JointPlan) => (j.drive === 'servo' ? 18 * j.servo : j.R);
/** How far a joint's solid parts reach along the link, inward and outward, mm from the joint centre. */
const reachIn = (j: JointPlan): number => {
  if (j.kind === 'hinge') return j.drive === 'servo' ? 34 * j.servo : j.R + CRADLE;
  return j.half + (j.motor ? MOTOR_PLATE + j.motor.length + 4 + FLANGE : 2) - j.shift;
};
const reachOut = (j: JointPlan): number => {
  if (j.kind === 'hinge') return j.drive === 'servo' ? 30 * j.servo : j.R + SWING_GAP;
  return j.shift + j.out.z1;
};

/**
 * The parts of an arm. `gears` holds the look of each joint's gearbox (null for a servo or a gearbox without valid
 * inputs, whose housing is then drawn with the radius in `fallbackR`). Works for any arm the app accepts and never
 * returns a negative or non-finite size.
 */
export function planArm(arm: ArmInputs, gears: readonly (GearLook | null)[], fallbackR?: readonly (number | null)[]): ArmPlan {
  const js = arm.joints;
  const n = js.length;
  const { dir0, axis0 } = zeroPoseFrames(js);
  const L = js.map((j) => len0(j.length_mm));
  const size = Math.max(L.reduce((s, x) => s + x, 0), 100);

  const joints: JointPlan[] = js.map((j, i) => {
    const axis = axis0[i] as V3;
    const outDir = dir0[i] as V3;
    const inDir: V3 = i > 0 ? (dir0[i - 1] as V3) : [0, 0, 1];
    const kind = Math.abs(dot(axis, outDir)) > 0.5 ? 'inline' : 'hinge';
    if (j.drive === 'servo') {
      const k = clamp(Math.cbrt(len0(j.mass_g) / 120), 0.6, 2.4);
      const R = (kind === 'hinge' ? 15 : 25) * k;
      return {
        index: i, kind, drive: 'servo', axis, inDir, outDir, shift: 0, R, half: 19 * k, gear: null, plate: 3 * k,
        out: { r: R * 0.8, z0: 19 * k + 0.6, z1: 19 * k + 0.6 + 4 * k }, motor: null, servo: k,
      };
    }
    const g = gears[i] ?? null;
    const R = g?.R ?? clamp(len0(fallbackR?.[i]) || 36, 12, 400);
    const plate = g ? clamp(g.L, 3, 8) : 6;
    const half = (g ? g.span / 2 : 4) + plate;
    // the output plate lies on the housing plate, inside the ring of bolt heads
    const r = g ? Math.max(g.Rw + g.rw + 1, Math.min(g.Rw + g.rw + 4, g.Rp - Math.max(g.shank, 2) * 0.95 - 0.8)) : R * 0.7;
    return {
      index: i, kind, drive: 'cycloidal', axis, inDir, outDir, shift: 0, R, half, gear: g, plate,
      out: { r, z0: half + 0.8, z1: half + 0.8 + OUT_PLATE }, motor: motorLook(j, R), servo: 1,
    };
  });

  // tool: fingers as long as the block they hold, on a palm; smaller when the tool link is short
  const mP = len0(arm.payload_g);
  const block = mP > 0 ? Math.cbrt(mP / 5) * 5 : 0; // half the edge of a cube of that mass, mm (5 g/cm^3: between aluminium and steel)
  const last = joints[n - 1];
  const inlineBase = joints[0].kind === 'inline';
  const roomTool = Math.max(0, L[n - 1] - (n === 1 && inlineBase ? 0 : reachOut(last)));
  const half = block > 0 ? clamp(Math.min(block, roomTool * 0.42), 4, 1e5) : 0;
  const grip = Math.max(half, clamp(roomTool * 0.08, 3, 8));
  const u = clamp(roomTool / 80, 0.35, Math.max(1, grip / 22));
  const tool: ToolPlan = {
    payload: half, open: grip, palmFace: (half > 0 ? half : 24 * u) + 5 * u, palm: 15 * u,
    finger: { t: 6 * u, w: 16 * u, past: half > 0 ? half * 0.6 : 0 },
  };
  const toolIn = tool.palmFace + tool.palm;

  // an inline joint with little room behind it gets a shorter motor
  for (let i = 1; i < n; i++) {
    const j = joints[i];
    if (j.kind !== 'inline' || !j.motor || (i === 1 && inlineBase)) continue; // the base makes room for the joint after it
    const spare = L[i - 1] - reachOut(joints[i - 1]) - (reachIn(j) - j.motor.length) - 8;
    j.motor = { ...j.motor, length: clamp(spare, 10, j.motor.length) };
  }

  // The base joint goes down along its axis until the next joint (or the tool) fits above its turntable.
  if (inlineBase) {
    const need = joints[0].out.z1 + ARM_PLATE + (n > 1 ? reachIn(joints[1]) + 7 : toolIn + 8);
    joints[0].shift = -Math.max(0, need - L[0]);
  }

  const links: LinkPlan[] = js.map((_, i) => {
    const A = joints[i];
    const B = joints[i + 1];
    const s1 = bulk(A);
    const s2 = B ? bulk(B) : 15 * u;
    const d = Math.max(4, clamp(0.32 * (s1 + s2), 0.022 * size, 1.1 * Math.min(s1, s2)));
    const a0 = reachOut(A) + (A.kind === 'inline' ? (i === 0 && inlineBase ? ARM_PLATE : FLANGE) : 0);
    const b0 = L[i] - (B ? reachIn(B) : toolIn);
    // sockets that hold the tube; on a short link they give way, so that nearly half of what is free still shows the tube
    const room = b0 - a0;
    let sa = A.kind === 'hinge' && A.drive !== 'servo' ? 0.9 * d + 8 : 0.35 * d + 6;
    let sb = 0.35 * d + 7;
    const k = Math.min(1, (0.55 * room) / (sa + sb));
    sa *= k;
    sb *= k;
    // a cradle that stands right on the turntable needs no tube between them
    const stub = i === 0 && inlineBase && B?.kind === 'hinge' ? 30 : 4;
    const tube = room >= stub ? { a: a0 + sa, b: b0 - sb } : null;
    return { index: i, length: L[i], dir: dir0[i] as V3, d, a0, b0, tube };
  });

  // base
  const j0 = joints[0];
  const plate = clamp(size * 0.012, 6, 14);
  const bHalf = Math.max(j0.R * 1.45, Math.min(0.11 * size, j0.R * 2.6), (j0.motor?.size ?? 0) * 0.9, j0.servo * 36);
  let base: BasePlan;
  if (inlineBase) {
    const z1 = j0.shift - j0.half;
    const z0 = z1 - 6;
    const under = j0.motor ? j0.motor.length + 9 : 30 * j0.servo;
    base = { z: z0 - under - plate, half: bHalf, plate, deck: { z0, z1, half: Math.max(j0.R * 1.06, bHalf * 0.72) } };
  } else {
    const leg = Math.max(0.06 * size, j0.motor ? j0.motor.size * 0.5 - j0.R + 12 : 0, 18);
    base = { z: -(reachIn(j0) + leg + plate), half: bHalf, plate, deck: null };
  }

  // balls around everything that can reach the edge of the picture
  const balls: ArmPlan['balls'] = [];
  const b = base.half;
  for (const [x, y] of [[-b, -b], [b, -b], [b, b], [-b, b]] as const) balls.push({ body: 0, c: [x, y, base.z], r: 0 });
  joints.forEach((j, i) => {
    const c: V3 = i === 0 ? scl(j.axis, j.shift) : scl(links[i - 1].dir, L[i - 1]);
    balls.push({ body: i, c, r: Math.max(j.R, j.half) });
    if (j.motor && i > 0) balls.push({ body: i, c: add(c, scl(j.axis, -(j.half + MOTOR_PLATE + j.motor.length * 0.85))), r: j.motor.size * 0.55 });
    else if (j.motor && j.kind === 'hinge') balls.push({ body: i, c: scl(j.axis, -(j.half + MOTOR_PLATE + j.motor.length * 0.85)), r: j.motor.size * 0.55 });
    // the block of a side arm sticks out past the next joint when there is no room for a tube
    if (j.kind === 'hinge' && j.drive !== 'servo' && !links[i].tube) balls.push({ body: i + 1, c: scl(links[i].dir, j.R + SWING_GAP), r: links[i].d / 2 + 8 });
  });
  balls.push({ body: n, c: scl(links[n - 1].dir, L[n - 1]), r: Math.max(tool.open + tool.finger.t, 6) });

  return { joints, links, base, tool, size, balls };
}

// ---------------------------------------------------------------------------
// Outlines, for the overlay
// ---------------------------------------------------------------------------

/** A cylinder about a joint's axis: where it starts and ends along the axis from the housing centre, and its radius, mm. */
export interface Drum { z0: number; z1: number; r: number }
/** What a joint can be taken hold of by, and what its label keeps clear of: the housing with its output side, and the motor. */
export function drumsOf(j: JointPlan): Drum[] {
  if (j.drive === 'servo') return j.kind === 'hinge' ? [{ z0: -26 * j.servo, z1: 26 * j.servo, r: 20 * j.servo }] : [{ z0: -j.half, z1: j.out.z1, r: j.R }];
  const back = -(j.half + MOTOR_PLATE);
  const drums: Drum[] = [{ z0: back, z1: j.out.z1 + ARM_PLATE, r: j.R }];
  if (j.motor) drums.push({ z0: back - j.motor.length, z1: back, r: j.motor.size * 0.58 });
  return drums;
}

/** A ball in the world, mm. */
export interface Ball { c: V3; r: number }
/** The balls that wrap the model (`ArmPlan.balls`) at a pose. */
export const ballsAt = (plan: ArmPlan, frames: readonly BodyFrame[]): Ball[] =>
  plan.balls.map((q) => ({ c: add(frames[q.body].o, turn(frames[q.body].R, q.c)), r: q.r }));

// ---------------------------------------------------------------------------
// Pose
// ---------------------------------------------------------------------------

/** Rotation (row-major 3 x 3) and origin of every body at the joint angles (degrees). */
export interface BodyFrame { R: number[]; o: V3 }
const mul3 = (a: number[], b: number[]): number[] => {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
export const turn = (R: number[], v: V3): V3 => [
  R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
];

/** The same chain as computePose (calc/pose.ts), with the full rotation of each body. */
export function bodyFrames(plan: ArmPlan, anglesDeg: readonly number[]): BodyFrame[] {
  const out: BodyFrame[] = [{ R: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, 0] }];
  let o: V3 = [0, 0, 0];
  let R = out[0].R;
  plan.joints.forEach((j, i) => {
    const q = Number.isFinite(anglesDeg[i]) ? anglesDeg[i] : 0;
    R = mul3(R, rodrigues(j.axis, (q * Math.PI) / 180));
    out.push({ R, o });
    o = add(o, scl(turn(R, plan.links[i].dir), plan.links[i].length));
  });
  return out;
}
