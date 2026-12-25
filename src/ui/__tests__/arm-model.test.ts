// The 3D model of the arm (src/ui/arm3d): its parts sit where the pose engine says, the gearboxes mesh like the calculation
// engine draws them, the geometry is sound for every arm the app accepts, and the camera frame holds all of it. The picture
// itself needs a browser with WebGL; without one the view keeps its simple drawing, which the last test checks.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computePose, createGearboxModel, defaultArmInputs, defaultGearboxInputs, normalizeGearboxInputs, posePreset,
  type ArmInputs, type ArmJoint, type DriveType, type GearboxInputs, type MotionType,
} from '../../calc';
import { ballsAt, bodyFrames, discPose, drumsOf, gearLook, holeStart, motorLook, planArm, turn, type GearLook, type P2 } from '../arm3d/plan';
import { buildArm, triangles, type ArmParts } from '../arm3d/build';
import type { Buf } from '../arm3d/mesher';
import { PAINT } from '../arm3d/scene';
import { STORAGE_KEY, defaultPoseView, defaultSession, gearboxOf, normalizePoseView, type Session } from '../session';
import { StoreProvider } from '../store';
import { MODEL_TOKENS } from '../viz/colors';
import { placePoseLabels } from '../viz/poseLabels';
import { add, basis, cross, cylinder, cylinderBox, dot, fitFrame, len, project, rimOf, scl, sub, type V3 } from '../viz/view3d';
import { PoseExplorer } from './workbenchScreens';

// node:fs is reached through process.getBuiltinModule so the browser tsconfig needs no node types
const { readFileSync } = (globalThis as unknown as { process: { getBuiltinModule(n: string): { readFileSync(p: string, enc: string): string } } }).process.getBuiltinModule('node:fs');

/** Deterministic PRNG (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Spec = [MotionType, DriveType, number, number]; // motion, drive, joint g, link mm
function chain(spec: Spec[], payload_g = 250): ArmInputs {
  const joints: ArmJoint[] = spec.map(([motion, drive, mass_g, length_mm], i) => ({
    id: `J${i + 1}`, name: '', motion, drive, mass_g, alpha: 2, linkOffset_mm: 15, length_mm, linkMass_g: 50, override: { Treq: null, Tdes: null },
  }));
  return { ...defaultArmInputs(), joints, payload_g };
}
const lookFor = (inp: Partial<GearboxInputs>): GearLook | null => gearLook(createGearboxModel(normalizeGearboxInputs({ ...defaultGearboxInputs(), ...inp })));
const looksOf = (s: Session) => s.arm.joints.map((j) => (j.drive === 'cycloidal' ? gearLook(createGearboxModel(gearboxOf(s, j.id))) : null));
const near = (got: ArrayLike<number>, want: ArrayLike<number>, tol: number, label: string) => {
  for (let k = 0; k < want.length; k++) expect(Math.abs(got[k] - want[k]), `${label} [${k}] got ${got[k]} want ${want[k]}`).toBeLessThanOrEqual(tol);
};

/** The gearboxes the four joints of the default arm come with, one of each construction, and one that cannot be computed. */
const base = defaultSession();
const GEARS = looksOf(base);
const KINDS: Record<string, GearLook | null> = {
  bushing: GEARS[1],
  solid: lookFor({ outerPin: { ...defaultGearboxInputs().outerPin, construction: 'solid' } }),
  standoff: lookFor({ outerPin: { ...defaultGearboxInputs().outerPin, construction: 'standoff' } }),
  'shoulder bolt': lookFor({ outerPin: { ...defaultGearboxInputs().outerPin, construction: 'shoulderBolt' } }),
  integral: lookFor({ outerPin: { ...defaultGearboxInputs().outerPin, construction: 'integral' } }),
  'one disc': lookFor({ discs: 1 }),
  broken: null,
};

describe('the plan of the arm', () => {
  it('uses the user’s own numbers: housings, link lengths, motors and payload', () => {
    const plan = planArm(base.arm, GEARS);
    expect(plan.joints.map((j) => j.kind)).toEqual(['inline', 'hinge', 'hinge', 'inline', 'hinge']);
    plan.joints.forEach((j, i) => {
      if (j.drive === 'servo') { expect(j.gear).toBeNull(); return; }
      const m = createGearboxModel(gearboxOf(base, base.arm.joints[i].id));
      expect(2 * j.R).toBeCloseTo(m.result.derived.housingOD!, 9);
      expect(2 * j.half).toBeCloseTo(m.result.derived.span + 2 * j.plate, 9);
      expect(j.gear!.profile.length).toBeGreaterThan(200);
      expect(drumsOf(j)[0].r).toBe(j.R);
    });
    plan.links.forEach((l, i) => {
      expect(l.length).toBe(base.arm.joints[i].length_mm);
      if (l.tube) { expect(l.tube.a).toBeGreaterThan(l.a0); expect(l.tube.b).toBeLessThan(l.b0); expect(l.tube.b).toBeGreaterThan(l.tube.a); }
    });
    expect(plan.links.slice(1, 3).every((l) => l.tube)).toBe(true); // the two long links show a tube
    expect((2 * plan.tool.payload) ** 3 * 0.005).toBeCloseTo(base.arm.payload_g, 6); // a block of 5 g/cm3
    // the base joint may be lowered along its axis, never raised, and stands above the ground plate
    expect(plan.joints[0].shift).toBeLessThanOrEqual(0);
    expect(plan.base.z).toBeLessThan(plan.joints[0].shift - plan.joints[0].half);
  });
  it('the motor follows its name, else its torque, else the housing, and never outgrows a small housing', () => {
    const m = (motor: Partial<NonNullable<ArmJoint['motor']>> | null, R = 45) => motorLook({ motor: motor as ArmJoint['motor'] }, R).size;
    expect(m({ name: 'NEMA 17' })).toBeCloseTo(42.3, 9);
    expect(m({ name: 'NEMA 23, 1.9 N·m' })).toBeCloseTo(56.4, 9);
    expect(m({ name: '', Tpeak_Nm: 2 })).toBeCloseTo(56.4, 9);
    expect(m({ name: '', Tpeak_Nm: 0.5 })).toBeCloseTo(42.3, 9);
    expect(m(null)).toBeCloseTo(42.3, 9);
    expect(m(null, 80)).toBeCloseTo(56.4, 9);
    expect(m({ name: 'NEMA 34' }, 20)).toBeCloseTo(42, 9);
  });
  it('every part of 120 random arms moves exactly as the pose engine says', () => {
    const rnd = prng(7);
    const motions: MotionType[] = ['yaw', 'pitch', 'roll'];
    for (let k = 0; k < 120; k++) {
      const arm = chain(Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => [motions[Math.floor(rnd() * 3)], rnd() < 0.3 ? 'servo' : 'cycloidal', rnd() * 900, rnd() < 0.2 ? 0 : rnd() * 400] as Spec));
      const q = arm.joints.map(() => -180 + 360 * rnd());
      const plan = planArm(arm, arm.joints.map(() => null));
      const frames = bodyFrames(plan, q);
      const pose = computePose(arm, q);
      expect(frames).toHaveLength(arm.joints.length + 1);
      pose.joints.forEach((pj, i) => {
        near(frames[i + 1].o, pj.pos_mm, 1e-6, `arm ${k} J${i + 1} position`);
        near(turn(frames[i + 1].R, plan.joints[i].axis), pj.axis, 1e-9, `arm ${k} J${i + 1} axis`);
        near(turn(frames[i].R, plan.joints[i].axis), pj.axis, 1e-9, `arm ${k} J${i + 1} axis, fixed side`);
        near(turn(frames[i + 1].R, plan.links[i].dir), pose.links[i].dir, 1e-9, `arm ${k} link ${i + 1}`);
      });
      const n = arm.joints.length;
      near(add(frames[n].o, scl(turn(frames[n].R, plan.links[n - 1].dir), plan.links[n - 1].length)), pose.tip_mm, 1e-6, `arm ${k} tip`);
    }
  });
});

describe('the gearboxes turn like the real ones', () => {
  const rot = (p: P2, a: number): P2 => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });
  /** Distance from a point to a closed outline. */
  const gapTo = (o: P2, loop: P2[]): number => {
    let best = Infinity;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((o.x - a.x) * dx + (o.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(a.x + t * dx - o.x, a.y + t * dy - o.y));
    }
    return best;
  };
  it('the first disc is where the engine draws it, at any joint angle', () => {
    const inp = gearboxOf(base, 'J2');
    const m = createGearboxModel(inp);
    const g = GEARS[1]!;
    for (const deg of [0, 3, -17.3, 90, 171]) {
      const q = (deg * Math.PI) / 180;
      const d = m.drawingAt(-g.Zc * q)!;
      const p = discPose(g, q, 0);
      near([p.x, p.y], [d.center.x, d.center.y], 1e-9, `${deg}° centre`);
      const h = rot({ x: g.Rw, y: 0 }, p.turn + holeStart(g, 0));
      near([p.x + h.x, p.y + h.y], [d.innerHoles[0].x, d.innerHoles[0].y], 1e-9, `${deg}° hole`);
      // the output (its inner pins) has turned by the joint angle
      near([g.Rw * Math.cos(q), g.Rw * Math.sin(q)], [d.innerPins[0].x, d.innerPins[0].y], 1e-9, `${deg}° inner pin`);
    }
  });
  it('both discs touch the ring without cutting into it, and every inner pin stays inside its hole', () => {
    for (const [name, g] of Object.entries(KINDS)) {
      if (!g) continue;
      for (let s = 0; s < 24; s++) {
        const q = 0.4 + (s * 2.1 * Math.PI) / (24 * g.Zc); // a little over one turn of the input
        for (let k = 0; k < g.discs; k++) {
          const p = discPose(g, q, k);
          const loop = g.profile.map((v) => { const w = rot(v, p.turn); return { x: w.x + p.x, y: w.y + p.y }; });
          let min = Infinity;
          for (let i = 0; i < g.Zp; i++) min = Math.min(min, gapTo({ x: g.Rp * Math.cos((2 * Math.PI * i) / g.Zp), y: g.Rp * Math.sin((2 * Math.PI * i) / g.Zp) }, loop) - g.rr);
          // (the outline is drawn with straight pieces, which cut a tenth of a millimetre into a pin at most)
          expect(min, `${name}, disc ${k + 1}, step ${s}: overlap with an outer pin`).toBeGreaterThan(-0.1);
          expect(min, `${name}, disc ${k + 1}, step ${s}: gap to the ring`).toBeLessThan(0.02);
          for (let i = 0; i < g.Zw; i++) {
            const h = rot({ x: g.Rw, y: 0 }, p.turn + holeStart(g, k) + (2 * Math.PI * i) / g.Zw);
            const pin = rot({ x: g.Rw, y: 0 }, q + (2 * Math.PI * i) / g.Zw);
            expect(Math.hypot(p.x + h.x - pin.x, p.y + h.y - pin.y) + g.rw, `${name}, disc ${k + 1}, step ${s}, inner pin ${i + 1}`).toBeLessThanOrEqual(g.dh / 2 + 1e-6);
          }
        }
      }
    }
  });
  it('an integral ring gets its teeth, the others their pins; a gearbox that cannot be computed has no look', () => {
    expect(KINDS.integral!.ring!.length).toBeGreaterThan(KINDS.integral!.Zp * 6);
    expect(KINDS.bushing!.ring).toBeNull();
    expect(KINDS['one disc']!.discs).toBe(1);
    expect(lookFor({ e: 9 })).toBeNull(); // undercut: no valid disc
  });
});

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Arms with every kind of joint next to every other, and sizes from tiny to huge. */
const ARMS: Record<string, { arm: ArmInputs; gears: (GearLook | null)[] }> = {};
const put = (name: string, arm: ArmInputs, gear: GearLook | null = GEARS[1]) => { ARMS[name] = { arm, gears: arm.joints.map((j) => (j.drive === 'cycloidal' ? gear : null)) }; };
ARMS['the default arm'] = { arm: base.arm, gears: GEARS };
for (const m of ['yaw', 'pitch', 'roll'] as const) for (const d of ['cycloidal', 'servo'] as const) put(`one ${m} joint, ${d}`, chain([[m, d, 300, 200]]));
for (const [name, g] of Object.entries(KINDS)) put(`${name} gearboxes`, chain([['yaw', 'cycloidal', 700, 0], ['pitch', 'cycloidal', 700, 220], ['roll', 'cycloidal', 300, 200]]), g);
put('8 joints, mixed', chain([['yaw', 'servo', 300, 90], ['pitch', 'cycloidal', 700, 200], ['roll', 'servo', 200, 120], ['pitch', 'servo', 200, 60], ['yaw', 'cycloidal', 300, 90], ['roll', 'cycloidal', 200, 200], ['roll', 'servo', 90, 30], ['pitch', 'cycloidal', 90, 80]]));
put('no lengths at all', chain([['yaw', 'cycloidal', 0, 0], ['pitch', 'cycloidal', 0, 0], ['roll', 'servo', 0, 0], ['pitch', 'servo', 0, 0]], 0));
put('1 mm links', chain([['pitch', 'cycloidal', 5, 1], ['roll', 'cycloidal', 5, 1], ['yaw', 'servo', 5, 1]], 1));
put('5 m links and a heavy payload', chain([['yaw', 'cycloidal', 5000, 5000], ['pitch', 'cycloidal', 5000, 5000], ['pitch', 'servo', 90000, 5000]], 100000));

const eachBuf = (parts: ArmParts, fn: (b: Buf, mat: string, where: string) => void) => {
  parts.bodies.forEach((m, i) => m.forEach((b, mat) => fn(b, mat, `body ${i}, ${mat}`)));
  parts.discs.forEach((d) => d.bufs.forEach((b, mat) => fn(b, mat, `disc ${d.k + 1} of J${d.joint + 1}, ${mat}`)));
};

describe('the geometry of the model', () => {
  for (const [name, { arm, gears }] of Object.entries(ARMS)) {
    it(`${name}: finite, closed to the outside, painted, and within the drawing budget`, () => {
      const plan = planArm(arm, gears);
      expect(JSON.stringify(plan)).not.toMatch(/null,null|NaN|Infinity/);
      const parts = buildArm(plan);
      expect(parts.bodies).toHaveLength(arm.joints.length + 1);
      expect(parts.discs).toHaveLength(gears.reduce((s, g) => s + (g?.discs ?? 0), 0));
      const n = triangles(parts);
      expect(n).toBeGreaterThan(1000);
      expect(n).toBeLessThan(420000); // a phone still turns this smoothly
      eachBuf(parts, (b, mat, where) => {
        if (mat !== 'status' && mat !== 'tube') expect(PAINT[mat.replace('*', '')], `no colour for ${mat}`).toBeDefined();
        const v = b.pos.length / 3;
        expect(b.nor.length, where).toBe(b.pos.length);
        expect(b.t.length, where).toBe(v);
        let bad = 0;
        let inside = 0;
        for (let k = 0; k < b.pos.length; k++) if (!Number.isFinite(b.pos[k]) || !Number.isFinite(b.nor[k])) bad++;
        for (const t of b.t) if (!(t >= 0 && t <= 1)) bad++;
        for (let k = 0; k < b.idx.length; k += 3) {
          const [i, j, l] = [b.idx[k], b.idx[k + 1], b.idx[k + 2]];
          if (!(i < v && j < v && l < v)) { bad++; continue; }
          // the side a triangle is seen from (its winding) must agree with the way its normals point, or it has a hole in it
          const at = (q: number): V3 => [b.pos[3 * q], b.pos[3 * q + 1], b.pos[3 * q + 2]];
          const nrm = (q: number): V3 => [b.nor[3 * q], b.nor[3 * q + 1], b.nor[3 * q + 2]];
          const f = cross(sub(at(j), at(i)), sub(at(l), at(i)));
          if (len(f) > 1e-4 && dot(f, add(add(nrm(i), nrm(j)), nrm(l))) < 0) inside++;
        }
        expect(bad, `${where}: numbers that are not finite or out of range`).toBe(0);
        expect(inside, `${where}: triangles that face the wrong way`).toBe(0);
      });
    });
  }
  it('nothing sinks into the ground, and the ground is where the drawing puts it', () => {
    for (const [name, { arm, gears }] of Object.entries(ARMS)) {
      const plan = planArm(arm, gears);
      let low = Infinity;
      buildArm(plan).bodies[0].forEach((b) => { for (let k = 2; k < b.pos.length; k += 3) low = Math.min(low, b.pos[k]); });
      expect(low, name).toBeCloseTo(plan.base.z, 6);
    }
  });
  it('the frame holds the whole arm, from every side and in every pose', () => {
    const rnd = prng(11);
    for (const name of ['the default arm', '8 joints, mixed', 'integral gearboxes', 'one pitch joint, cycloidal', '1 mm links']) {
      const { arm, gears } = ARMS[name];
      const plan = planArm(arm, gears);
      const parts = buildArm(plan);
      for (let s = 0; s < 5; s++) {
        const q = s === 0 ? posePreset(arm.joints, 'ready') : arm.joints.map(() => -170 + 340 * rnd());
        const b = basis({ az: -180 + 360 * rnd(), el: 90 * rnd() });
        const frames = bodyFrames(plan, q);
        const f = fitFrame(b, ballsAt(plan, frames).flatMap((o) => rimOf(b, o.c, o.r)), 760, 640, 24);
        let out = 0;
        parts.bodies.forEach((m, i) => m.forEach((buf) => {
          for (let k = 0; k < buf.pos.length; k += 33) { // every eleventh point will do
            const p = project(f, add(frames[i].o, turn(frames[i].R, [buf.pos[k], buf.pos[k + 1], buf.pos[k + 2]])));
            out = Math.max(out, -p.x, p.x - 760, -p.y, p.y - 640);
          }
        }));
        expect(out, `${name}, pose ${s}: px outside the picture`).toBeLessThanOrEqual(0);
      }
    }
  });
});

describe('the drawing on top of the model', () => {
  it('cylinderBox is the exact screen box of a cylinder, rimOf the outermost points of a ball', () => {
    const f = fitFrame(basis({ az: 33, el: 21 }), [[0, 0, 0], [100, 80, 60]], 500, 400, 20);
    const [c, a, r, h]: [V3, V3, number, number] = [[20, 10, 5], scl([1, 2, 2], 1 / 3), 14, 9];
    const box = cylinderBox(cylinder(f, c, a, r * f.scale, h * f.scale));
    const e1 = scl(cross(a, [0, 0, 1]), 1 / len(cross(a, [0, 0, 1])));
    const e2 = cross(a, e1);
    let [x1, x2, y1, y2] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const s of [-1, 1]) for (let k = 0; k < 720; k++) {
      const t = (k * Math.PI) / 360;
      const p = project(f, add(add(c, scl(a, s * h)), add(scl(e1, r * Math.cos(t)), scl(e2, r * Math.sin(t)))));
      x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x); y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y);
    }
    near([box.x1, box.x2, box.y1, box.y2], [x1, x2, y1, y2], 0.01, 'box');
    const rim = rimOf(f.b, c, 10).map((p) => project(f, p));
    expect(Math.max(...rim.map((p) => p.x)) - Math.min(...rim.map((p) => p.x))).toBeCloseTo(20 * f.scale, 9);
    expect(rimOf(f.b, c, 0)).toEqual([c]);
  });
  it('a label that would need too long a line is left out', () => {
    const wall = { x1: 60, x2: 340, y1: 20, y2: 280 }; // something big around the thing it names
    const one = (maxLead?: number) => placePoseLabels([{ key: 0, ax: 200, ay: 150, r: 95, full: 'Payload 250 g', short: 'Payload', importance: 0, keepFull: false, maxLead }], [wall], { W: 400, H: 300 });
    expect(one()).toHaveLength(1);
    expect(one()[0].lead).not.toBeNull();
    expect(one(20)).toHaveLength(0);
  });
  it('is painted with the same colours as the rest of the app', () => {
    const css = readFileSync('src/styles/tokens.css', 'utf8');
    const block = (from: string) => { const i = css.indexOf(from); return css.slice(i, css.indexOf('\n}', i)); };
    const blocks = { light: block(':root {'), dark: block(":root[data-theme='dark'] {") };
    for (const theme of ['light', 'dark'] as const) {
      for (const [k, v] of Object.entries(MODEL_TOKENS[theme])) expect(blocks[theme].match(new RegExp(`--${k}:\\s*(#[0-9a-f]+)`, 'i'))?.[1], `${theme} --${k}`).toBe(v);
    }
  });
  it('the choices in the Show menu are kept only when they differ from the start', () => {
    expect(normalizePoseView({ ...defaultPoseView(), plain: true, inside: true })).toEqual({ ...defaultPoseView(), plain: true, inside: true });
    for (const v of [false, 'yes', 1, null]) expect(normalizePoseView({ ...defaultPoseView(), plain: v, inside: v })).toEqual(defaultPoseView());
  });
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => { delete g.window; });
  it('without WebGL the view draws the arm itself and offers no model', () => {
    g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(base) : null), setItem: () => {}, removeItem: () => {} } };
    const html = renderToStaticMarkup(createElement(StoreProvider, null, createElement(PoseExplorer as never)));
    expect(html).not.toContain('pz-model');
    expect(html.match(/pz-cap/g)!.length).toBeGreaterThanOrEqual(base.arm.joints.length);
    expect(html).toContain('pz-face'); // the payload block
  });
});
