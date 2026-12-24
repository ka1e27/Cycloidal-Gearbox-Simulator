// Motor torque and recommended ratio (CLAUDE.md Addition 8): session persistence, migration, import/export, lock modes,
// the pure UI helpers and what the screens render.
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { PRESETS, SINGLE_STAGE_ZP_RANGE, defaultArmInputs, recommendRatio, type ArmInputs, type MotorSpec } from '../../calc';
import { defaultLockState, lockedCount, normalizeLockState, ratioModeOf, toEngineLocks } from '../advisorLocks';
import {
  MOTOR_PRESETS, applyPreset, makeCustom, motorChip, motorUsable, patchMotor, presetIdOf, ratioPlanFor, recommendedText, rescaleEForZp, setMotor,
} from '../motorUi';
import {
  STORAGE_KEY, defaultSession, exportSession, importSession, loadSession, normalizeSession, saveSession, type Session,
} from '../session';
import { StoreProvider } from '../store';
import { IMPERIAL, METRIC, type UnitPrefs } from '../units';
import { AdvisorLocksPanel } from '../screens/AdvisorLocksPanel';
import { DiscThetaProvider } from '../workbench/discTheta';
import { EAGER_BODIES } from '../workbench/eager';
import { Inspector } from '../workbench/Inspector';
import { AdvisorScreen } from './workbenchScreens';
import { ArmScreen } from './workbenchScreens';
import { GearboxScreen } from './workbenchScreens';
import { JointsScreen } from './workbenchScreens';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });

const NEMA17: MotorSpec = { name: 'NEMA 17 (typical)', Tpeak_Nm: 0.45, Tcont_Nm: null, maxSpeed_rpm: 1000, requiredSpeed_degps: null, efficiency: 0.85 };

function withMotor(s: Session, id: string, m: MotorSpec): Session {
  return { ...s, arm: setMotor(s.arm, id, m) };
}

function render(session: Session, Screen: ComponentType): string {
  g.window = {
    localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(session) : null), setItem: () => {}, removeItem: () => {} },
  };
  return renderToStaticMarkup(createElement(StoreProvider, null, createElement(Screen)));
}
/** A joint's inspector as it opens: the card on top, and the sections as one line each. */
const Card = (sel: string) => () => createElement(DiscThetaProvider, null, createElement(Inspector, { bodies: EAGER_BODIES, sel, forceOpen: false }));
const ServoCard = Card('J5');

const text = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('editing the motor of a joint', () => {
  it('patchMotor creates a motor on first input and removes it when everything is cleared', () => {
    const a0 = defaultArmInputs();
    expect(a0.joints[1].motor).toBeUndefined();
    const a1 = patchMotor(a0, 'J2', { Tpeak_Nm: 0.45 });
    expect(a1.joints[1].motor).toEqual({ Tpeak_Nm: 0.45, Tcont_Nm: null, maxSpeed_rpm: null, requiredSpeed_degps: null, efficiency: 0.85 });
    expect(a1.joints[0]).toBe(a0.joints[0]); // other joints are untouched
    const a2 = patchMotor(a1, 'J2', { Tpeak_Nm: null });
    expect('motor' in a2.joints[1]).toBe(false);
    // an efficiency alone does not keep a motor alive
    const a3 = patchMotor(patchMotor(a0, 'J2', { efficiency: 0.7 }), 'J2', {});
    expect('motor' in a3.joints[1]).toBe(false);
    expect(patchMotor(a0, 'nope', { Tpeak_Nm: 1 })).toBe(a0);
  });

  it('presets fill torque and speed, keep efficiency and required speed, and read back as the preset', () => {
    let a: ArmInputs = patchMotor(defaultArmInputs(), 'J2', { efficiency: 0.8, requiredSpeed_degps: 120, Tcont_Nm: 0.2 });
    a = applyPreset(a, 'J2', 'nema23');
    const m = a.joints[1].motor!;
    expect([m.name, m.Tpeak_Nm, m.maxSpeed_rpm, m.Tcont_Nm, m.efficiency, m.requiredSpeed_degps]).toEqual(['NEMA 23 (typical)', 1.26, 1000, null, 0.8, 120]);
    expect(presetIdOf(m)).toBe('nema23');
    expect(MOTOR_PRESETS.map((p) => [p.Tpeak_Nm, p.maxSpeed_rpm])).toEqual([[0.45, 1000], [0.26, 1000], [1.26, 1000]]);
    // editing a preset's torque turns it into a custom motor
    const edited = patchMotor(a, 'J2', { Tpeak_Nm: 1.4 });
    expect(presetIdOf(edited.joints[1].motor)).toBe('custom');
    expect(edited.joints[1].motor!.name).toBe('Custom');
    // editing the continuous torque keeps the preset
    expect(presetIdOf(patchMotor(a, 'J2', { Tcont_Nm: 0.9 }).joints[1].motor)).toBe('nema23');
    expect(presetIdOf(undefined)).toBe('');
    expect(applyPreset(a, 'J2', 'bogus')).toBe(a);
  });

  it('Custom starts a blank motor that disappears again when left empty; No motor removes it', () => {
    const a = makeCustom(defaultArmInputs(), 'J3');
    expect(a.joints[2].motor).toMatchObject({ name: 'Custom', Tpeak_Nm: null });
    expect(presetIdOf(a.joints[2].motor)).toBe('custom');
    const b = patchMotor(patchMotor(a, 'J3', { Tpeak_Nm: 1 }), 'J3', { Tpeak_Nm: null });
    expect('motor' in b.joints[2]).toBe(false);
    expect('motor' in setMotor(a, 'J3', undefined).joints[2]).toBe(false);
  });
});

describe('session: motor data persists, migrates and travels in the export', () => {
  const s0 = withMotor(withMotor(defaultSession(), 'J2', NEMA17), 'J5', { Tpeak_Nm: 0.3, Tcont_Nm: 0.1, efficiency: 0.85 });
  s0.advisorLocks.J2 = { ...s0.advisorLocks.J2, ratioMotor: false };

  it('export then import keeps the motors and the ratio mode', () => {
    const out = importSession(exportSession(s0), defaultSession());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.session.arm.joints[1].motor).toEqual(NEMA17);
    expect(out.session.arm.joints[4].motor).toEqual({ Tpeak_Nm: 0.3, Tcont_Nm: 0.1, maxSpeed_rpm: null, requiredSpeed_degps: null, efficiency: 0.85 });
    expect('motor' in out.session.arm.joints[0]).toBe(false);
    expect(out.session.advisorLocks.J2.ratioMotor).toBe(false);
    expect(out.session.advisorLocks.J3.ratioMotor).toBeNull();
    expect(out.issues).toEqual([]);
    // the export text itself carries the motor
    expect(JSON.parse(exportSession(s0)).arm.joints[1].motor.Tpeak_Nm).toBe(0.45);
  });

  it('localStorage save and load round-trip', () => {
    const store: Record<string, string> = {};
    g.window = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } } };
    expect(saveSession(s0)).toBe(true);
    const back = loadSession();
    expect(back.arm.joints[1].motor).toEqual(NEMA17);
    expect(back.advisorLocks.J2.ratioMotor).toBe(false);
  });

  it('old sessions without motor data load with no motor and no recommendation', () => {
    const d = defaultSession();
    // format 2 as saved before Addition 8: no motor keys, lock states without ratioMotor
    const old = JSON.parse(JSON.stringify(d));
    for (const k of Object.keys(old.advisorLocks)) delete old.advisorLocks[k].ratioMotor;
    const n = normalizeSession(old);
    expect(n.arm.joints.every((j) => !('motor' in j))).toBe(true);
    expect(n.advisorLocks.J2.ratioMotor).toBeNull();
    expect(JSON.stringify(n.arm)).toBe(JSON.stringify(defaultArmInputs()));
    const plan = ratioPlanFor(n.arm.joints[1], { Treq: 5.87, Tdes: 8.81 }, n.advisorLocks.J2);
    expect(plan.rec).toBeNull();
    expect(plan.usable).toBe(false);
    expect(plan.mode).toBe('locked'); // today's default
    // a format 1 file (fixed five-joint arm) too
    const f1 = normalizeSession({ version: 1, arm: { jointMass_g: [450, 700, 577, 180, 120] } });
    expect(f1.arm.joints.every((j) => !('motor' in j))).toBe(true);
  });

  it('garbled motor data is dropped or repaired, never fatal', () => {
    const raw = JSON.parse(exportSession(defaultSession()));
    raw.arm.joints[1].motor = 'a lot';
    raw.arm.joints[2].motor = { Tpeak_Nm: 'x', maxSpeed_rpm: Infinity, efficiency: 'high' };
    raw.arm.joints[3].motor = { Tpeak_Nm: -5, efficiency: 2 };
    raw.advisorLocks.J2 = { ratioMotor: 'yes' };
    const out = importSession(JSON.stringify(raw), defaultSession());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const j = out.session.arm.joints;
    expect('motor' in j[1]).toBe(false);
    expect(j[2].motor).toEqual({ Tpeak_Nm: null, Tcont_Nm: null, maxSpeed_rpm: null, requiredSpeed_degps: null, efficiency: 0.85 });
    expect(j[3].motor!.Tpeak_Nm).toBe(-5); // kept so the field can show its error message
    expect(out.session.advisorLocks.J2.ratioMotor).toBeNull();
    expect(motorUsable(j[3])).toBe(false);
    expect(motorUsable(j[2])).toBe(false);
  });
});

describe('advisor ratio mode "From motor"', () => {
  const load = { Treq: 5.87, Tdes: 8.81 };

  it('is the default only when the joint has usable motor data', () => {
    const lock = defaultLockState();
    expect(lock.ratioMotor).toBeNull();
    expect(ratioModeOf(lock, false)).toBe('locked');
    expect(ratioModeOf({ ...lock, on: { ...lock.on, Zp: false } }, false)).toBe('free');
    expect(ratioModeOf(lock, true)).toBe('motor');
    // the user's explicit choice wins
    expect(ratioModeOf({ ...lock, ratioMotor: false }, true)).toBe('locked');
    expect(ratioModeOf({ ...lock, ratioMotor: false, on: { ...lock.on, Zp: false } }, true)).toBe('free');
    // motor data was removed: back to the lock
    expect(ratioModeOf({ ...lock, ratioMotor: true }, false)).toBe('locked');
  });

  it('plans the Zp set from the motor and turns it into engine options', () => {
    const arm = setMotor(defaultArmInputs(), 'J2', NEMA17);
    const plan = ratioPlanFor(arm.joints[1], load, defaultLockState());
    expect(plan.mode).toBe('motor');
    expect(plan.usable).toBe(true);
    expect(plan.feasible).toBe(true);
    expect(plan.zps).toEqual([25, 26]);
    expect(plan.rec!.Zp).toBe(25);
    const e = toEngineLocks(defaultLockState(), PRESETS.J2, plan.zps);
    expect(e.zpSet).toEqual([25, 26]);
    expect(e.ratioVary).toBe(false);
    expect(e.locks.Zp).toBeUndefined();
    // without a motor set: today's behaviour
    expect(toEngineLocks(defaultLockState(), PRESETS.J2)).toEqual({ locks: { Zp: 18 }, ratioVary: false });
    expect(toEngineLocks(defaultLockState(), PRESETS.J2, [])).toEqual({ locks: { Zp: 18 }, ratioVary: false });
  });

  it('counts the ratio as locked only in Locked mode', () => {
    const lock = defaultLockState();
    expect(lockedCount(lock)).toBe(1);
    expect(lockedCount(lock, 'locked')).toBe(1);
    expect(lockedCount(lock, 'motor')).toBe(0);
    expect(lockedCount(lock, 'free')).toBe(0);
  });

  it('a servo or an incomplete motor does not restrict the ratio', () => {
    const arm = defaultArmInputs();
    const servo = setMotor(arm, 'J5', NEMA17).joints[4];
    expect(ratioPlanFor(servo, load, defaultLockState()).usable).toBe(false);
    const noPeak = patchMotor(arm, 'J2', { maxSpeed_rpm: 500 }).joints[1];
    expect(ratioPlanFor(noPeak, load, defaultLockState()).mode).toBe('locked');
  });

  it('nothing feasible: the nearest Zp is searched and the plan says so', () => {
    const arm = setMotor(defaultArmInputs(), 'J2', { ...NEMA17, requiredSpeed_degps: 360 });
    const plan = ratioPlanFor(arm.joints[1], load, defaultLockState());
    expect(plan.mode).toBe('motor');
    expect(plan.feasible).toBe(false);
    expect(plan.zps).toEqual([25]);
    expect(plan.note).toMatch(/Nearest is 24:1 \(Zp 25\)/);
  });

  it('lock states: ratioMotor survives normalization', () => {
    expect(normalizeLockState({ ratioMotor: true }).ratioMotor).toBe(true);
    expect(normalizeLockState({ ratioMotor: false }).ratioMotor).toBe(false);
    expect(normalizeLockState({ ratioMotor: 3 }).ratioMotor).toBeNull();
    expect(normalizeLockState({}).ratioMotor).toBeNull();
    expect(normalizeLockState(null)).toEqual(defaultLockState());
  });
});

describe('applying a recommended Zp keeps K1', () => {
  it('rescales e = K1·Rp/Zp_new and leaves D alone (J2: Zp 18 -> 25)', () => {
    const r = rescaleEForZp({ D: 85, e: 1.6, Zp: 18 }, 25)!;
    expect(r.k1Before).toBeCloseTo((1.6 * 18) / 42.5, 12); // 0.6776
    expect(r.e).toBeCloseTo(1.152, 4);
    expect(r.k1After).toBeCloseTo(r.k1Before, 4);
    expect(r.clamped).toBe(false);
    expect(r.unchanged).toBe(false);
    expect(rescaleEForZp({ D: 85, e: 1.6, Zp: 18 }, 18)!.unchanged).toBe(true);
  });

  it('clamps a K1 outside 0.40..0.85 into the range and says so', () => {
    const hi = rescaleEForZp({ D: 85, e: 2.5, Zp: 18 }, 25)!; // K1 1.06
    expect(hi.clamped).toBe(true);
    expect(hi.k1After).toBeCloseTo(0.85, 3);
    const lo = rescaleEForZp({ D: 85, e: 0.3, Zp: 18 }, 25)!; // K1 0.13
    expect(lo.clamped).toBe(true);
    expect(lo.k1After).toBeCloseTo(0.4, 3);
  });

  it('unusable numbers give null', () => {
    expect(rescaleEForZp({ D: 0, e: 1, Zp: 18 }, 25)).toBeNull();
    expect(rescaleEForZp({ D: 85, e: NaN, Zp: 18 }, 25)).toBeNull();
    expect(rescaleEForZp({ D: 85, e: 1, Zp: 18 }, 0)).toBeNull();
  });
});

describe('short texts', () => {
  it('recommendedText and motorChip', () => {
    const ok = recommendRatio({ Treq: 5.87, Tdes: 8.81 }, NEMA17);
    expect(recommendedText(ok)).toEqual({ text: '24:1 (Zp 25)', reason: null });
    // J3 (8.84:1): the recommendation keeps to the advisor range, so it is 11:1 (Zp 12) with no warning
    const j3 = recommendRatio({ Treq: 2.25, Tdes: 3.38 }, NEMA17);
    expect(recommendedText(j3)).toEqual({ text: '11:1 (Zp 12)', reason: null });
    // over every single-stage Zp it would be 9:1 (Zp 10), which the advisor does not search: flagged
    const warn = recommendRatio({ Treq: 2.25, Tdes: 3.38 }, NEMA17, { zpRange: SINGLE_STAGE_ZP_RANGE });
    expect(recommendedText(warn).text).toBe('9:1 (Zp 10)');
    expect(recommendedText(warn).reason).toMatch(/advisor/);
    // above the advisor range: what it would take, and why there is no ratio to use
    const high = recommendRatio({ Treq: 10, Tdes: 16 }, NEMA17);
    expect(recommendedText(high)).toEqual({ text: '≥ 41.8:1', reason: 'the Design Advisor goes up to 25:1' });
    const bad = recommendRatio({ Treq: 5.87, Tdes: 8.81 }, { ...NEMA17, requiredSpeed_degps: 360 });
    expect(recommendedText(bad)).toEqual({ text: '—', reason: 'No ratio fits torque and speed' });
    expect(recommendedText(null).text).toBe('—');
    expect(motorChip(null).word).toBe('NO MOTOR');
  });
});

describe('screens', () => {
  const base = (units: UnitPrefs = METRIC) => {
    const s = withMotor(defaultSession(), 'J2', { ...NEMA17, name: undefined } as MotorSpec);
    s.units = { ...units };
    return s;
  };

  it('Arm & Loads: a Motor section per joint, and the motors table once a motor exists', () => {
    const plain = text(render(defaultSession(), ArmScreen));
    expect(plain.match(/ Motor i Not chosen yet NEMA 17/g)).toHaveLength(4);
    expect(plain.match(/ Servo i Not chosen yet NEMA 17/g)).toHaveLength(1); // J5 is a servo
    expect(plain).not.toContain('Recommended ratio');
    expect(plain).toContain('Give a joint a motor (under Motor & ratio) to see the gear ratio it needs');
    const t = text(render(base(), ArmScreen));
    expect(t).toContain('Recommended ratio');
    expect(t).toContain('Motor margin');
    expect(t).toMatch(/J2 shoulder pitch 24:1 \(Zp 25\) 1\.04× peak/); // the table row
    expect(t).toMatch(/Recommended i 24:1 25 outer pins Your gearbox now 17:1 18 outer pins/); // the joint's own card
    expect(t).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('Arm & Loads: servo check and imperial torque', () => {
    const s = withMotor(base(IMPERIAL), 'J5', { Tpeak_Nm: 0.3, Tcont_Nm: 0.1, efficiency: 0.85 });
    const t = text(render(s, ArmScreen));
    expect(t).toContain('J5 i Too weak'); // the header of the joint
    // the card on top says what falls short and offers a way out
    expect(t).toMatch(/Not strong enough Peak torque falls short: 2\.66 lbf·in available, 4\.21 lbf·in needed\. Continuous torque falls short: 0\.885 lbf·in available, 2\.81 lbf·in needed\. Choose a stronger servo Use a gearbox instead/);
    expect(t).toContain('Servo too weak');
    expect(t).toMatch(/Peak torque falls short: 2.66 lbf·in available, 4.21 lbf·in needed/);
  });

  it('a servo says what falls short and what to do about it', () => {
    const J5 = (m: Partial<MotorSpec>) => text(render(withMotor(defaultSession(), 'J5', { efficiency: 0.85, ...m } as MotorSpec), ServoCard));
    expect(text(render(defaultSession(), ServoCard))).toMatch(/Add its ratings to check it A direct-drive servo needs 0\.32 N·m continuous and 0\.48 N·m peak here\. Enter the servo’s ratings/);
    // too weak: a stronger one, or a gearbox
    expect(J5({ Tpeak_Nm: 1.5, Tcont_Nm: 0.1 })).toMatch(/J5 i Too weak .*Not strong enough Continuous torque falls short: 0\.1 N·m available, 0\.317 N·m needed\. Choose a stronger servo Use a gearbox instead/);
    // too slow is not too weak, and a gearbox would make it slower still
    const slow = J5({ Tpeak_Nm: 1.5, maxSpeed_rpm: 10, requiredSpeed_degps: 180 });
    expect(slow).toMatch(/J5 i Too slow .*Not fast enough Too slow: 60 deg\/s available, 180 deg\/s required\. Choose a faster servo Joint & link/);
    expect(slow).toContain('Custom, too slow'); // the closed section says the same
    expect(slow).not.toMatch(/too weak|strong enough x|Use a gearbox/i);
    const both = J5({ Tpeak_Nm: 0.3, maxSpeed_rpm: 10, requiredSpeed_degps: 180 });
    expect(both).toMatch(/J5 i Too weak .*Not strong enough Peak torque falls short: .* Too slow: .* Choose another servo Joint & link/);
    // a value that cannot be right
    const bad = J5({ Tpeak_Nm: -1 });
    expect(bad).toMatch(/J5 i Check its values .*A value needs fixing The peak torque must be more than 0\. Show me what to change/);
    expect(bad).toContain('Custom, a value needs fixing');
    // enough
    expect(J5({ Tpeak_Nm: 1.5, Tcont_Nm: 0.6 })).toMatch(/J5 i OK .*Strong enough A direct-drive servo needs .* peak here\. This one gives 1\.50 N·m at its peak\. Joint & link/);
  });

  it('a gearbox joint whose motor is strong enough but too slow says so everywhere, not "too weak"', () => {
    const slow: MotorSpec = { Tpeak_Nm: 1.26, maxSpeed_rpm: 300, requiredSpeed_degps: 120, efficiency: 0.85 };
    const s = withMotor(defaultSession(), 'J2', slow); // 17:1 turns at 106 deg/s, 11:1 at 164
    const t = text(render(s, GearboxScreen));
    expect(t).toMatch(/The gearbox works, but near its limit .* Motor too slow Too slow: 106 deg\/s available, 120 deg\/s required\. Open Motor & ratio/);
    expect(t).toContain('The ratio this joint needs Motor too slow');
    expect(t).toContain('Joint speed at 11:1 (recommended) 164 deg/s 27.3 rpm, with the motor at full speed');
    // the torque is not the problem, so its row carries no warning; the speed has a row of its own
    expect(t).toMatch(/Torque at 17:1 \(now\) 18\.21 N·m peak the design torque is 48% of it/);
    expect(t).toContain('Joint speed at 17:1 (now) 106 deg/s Too slow: 106 deg/s available, 120 deg/s required.');
    expect(t).not.toMatch(/Motor too weak/);
    // the recommended ratio is too much for this gearbox: it says why, and the button to press first designs a new one
    expect(t).toMatch(/18 outer pins This gearbox is too weak for 11:1: it would be at 114% of its limit\. A new design is the better way\. Using 11:1 changes the outer pins to 12 .* The rest stays\. Design a gearbox at 11:1 Use 11:1 anyway/);
    expect(render(s, GearboxScreen)).toMatch(/<button[^>]*class="btn btn-primary[^>]*>Design a gearbox at 11:1</);
    const all = text(render(s, JointsScreen));
    expect(all).toContain('All 4 gearboxes hold, but 2 are near their limit. One motor is too slow for its joint.');
    expect(all).toContain('Motor too slow');
    expect(all).toContain('motor needs 11:1 (Zp 12)'); // not "only": it cannot do with more
    // too weak and too slow for different joints: two sentences
    const two = withMotor(s, 'J5', { Tpeak_Nm: 0.3, efficiency: 0.85 });
    expect(text(render(two, JointsScreen))).toContain('One servo is too weak for its joint. One motor is too slow for its joint.');
  });

  it('a ratio that already works for the motor is left alone: the recommended one is an option, not the thing to do', () => {
    // 17:1 carries the torque with a 0.65 N·m motor. 16:1 would too, a little faster and harder on the gearbox
    const s = withMotor(defaultSession(), 'J2', { Tpeak_Nm: 0.65, efficiency: 0.85 });
    const html = render(s, GearboxScreen), t = text(html);
    expect(t).toMatch(/Recommended i 16:1 17 outer pins Your gearbox now 17:1 18 outer pins, works too 17:1 works with this motor, so the ratio can stay\. With 16:1 the joint gets faster, and the gearbox is at 9\d% of its limit\. Using 16:1 changes the outer pins to 17 .* The rest stays\. Use 16:1 Design a gearbox at 16:1/);
    expect(html).toMatch(/<button[^>]*class="btn btn-secondary[^>]*>Use 16:1</);
    // a recommended ratio that would overload the gearbox is not offered as a one-click change then
    const strong = render(withMotor(defaultSession(), 'J2', { Tpeak_Nm: 1.26, efficiency: 0.85 }), GearboxScreen);
    expect(text(strong)).toMatch(/18 outer pins, works too 17:1 works with this motor, so the ratio can stay\. This gearbox is too weak for 11:1: it would be at 114% of its limit\. Design a gearbox at 11:1 Ratio the motor needs/);
    expect(strong).not.toMatch(/btn-primary[^>]*>Design a gearbox at|>Use 11:1/);
    // fewer pins than the advisor uses can work too: the recommended ratio then makes the joint slower
    s.gearboxes.J2 = { ...s.gearboxes.J2, Zp: 10, e: 2.88 };
    s.arm = setMotor(s.arm, 'J2', { Tpeak_Nm: 1.5, efficiency: 0.85 });
    expect(text(render(s, GearboxScreen))).toMatch(/Your gearbox now 9:1 10 outer pins, works too 9:1 works with this motor, so the ratio can stay\. (With 11:1 the joint gets slower|This gearbox is too weak for 11:1)/);
  });

  it('the card of a gearbox joint tells what the motor needs, apart from the gearbox', () => {
    const J1 = (m: Partial<MotorSpec>) => text(render(withMotor(defaultSession(), 'J1', { efficiency: 0.85, ...m } as MotorSpec), Card('J1')));
    // the gearbox holds, the motor does not, and no ratio of the advisor helps: another motor is the first thing to do
    const weak = J1({ Tpeak_Nm: 0.02 });
    expect(weak).toMatch(/The gearbox is strong enough The hardest-working part is .* Motor too weak Peak torque falls short: 0\.289 N·m available, 1\.05 N·m needed\. No gear ratio up to 25:1 is enough for this motor\. Choose another motor Look for a smaller design/);
    expect(J1({ Tpeak_Nm: 0.06, maxSpeed_rpm: 100, requiredSpeed_degps: 180 }))
      .toMatch(/No gear ratio gives this joint both the torque and the speed it needs with this motor\. Choose another motor/);
    // a motor that only needs a current limit, and a value that cannot be right, leave the gearbox answer as it is
    expect(J1({ Tpeak_Nm: 0.45 })).toMatch(/ Strong enough The hardest-working part is .* The motor can overload this gearbox Open Motor & ratio Look for a smaller design/);
    const wrong = J1({ Tpeak_Nm: -1 });
    expect(wrong).toMatch(/ Strong enough .* Check the motor The peak torque must be more than 0\. Open Motor & ratio/);
    expect(wrong).toContain('Look for a smaller design');
  });

  it('Gearbox: the Motor & ratio card, the apply button and the overload warning', () => {
    const html = render(base(), GearboxScreen);
    const t = text(html);
    expect(t).toContain('Motor & ratio');
    expect(t).toMatch(/Recommended i 24:1 25 outer pins Your gearbox now 17:1 18 outer pins/); // J2 preset Zp 18
    expect(t).toMatch(/The ratio this joint needs Motor too weak/); // 17:1 gives 6.50 N·m against 8.81
    expect(t).toContain('Torque at 24:1 (recommended) 9.18 N·m peak 1.04 × the design torque');
    expect(t).toContain('Torque at 17:1 (now) 6.50 N·m peak Peak torque falls short: 6.5 N·m available, 8.81 N·m needed');
    // right under the comparison: what the ratio does to this gearbox, that e is rescaled to keep K1, then the buttons
    expect(html).toMatch(/<button[^>]*class="btn btn-primary[^>]*>Use 24:1</);
    expect(t).toMatch(/18 outer pins The gearbox is then at \d+% of its limit\. Using 24:1 changes/);
    expect(t).toContain('Using 24:1 changes the outer pins to 25 and the eccentricity from 1.600 mm to 1.152 mm, which keeps K1 at 0.678. The rest stays. Use 24:1 Design a gearbox at 24:1');
    expect(t).not.toMatch(/NaN|undefined|Infinity/);
    // already at the recommended ratio: an overload warning, one torque row, and nothing left to press for the ratio
    const s = base();
    s.gearboxes.J2 = { ...s.gearboxes.J2, Zp: 25 };
    const html2 = render(s, GearboxScreen);
    const t2 = text(html2);
    expect(t2).toContain('Motor can overload this gearbox');
    expect(t2).toContain('Motor stall can exceed the gearbox design torque');
    expect(t2).toContain('Your gearbox now 24:1 25 outer pins, as recommended');
    expect(t2).toContain('The ratio this joint needs Limit the motor');
    expect(t2.match(/Torque at 24:1/g)).toHaveLength(1);
    expect(html2).not.toContain('>Use 24:1<');
    expect(t2).toContain('Design a gearbox at 24:1');
  });

  it('Gearbox: units follow the chosen torque unit; without a motor a one-line prompt', () => {
    const t = text(render(base(IMPERIAL), GearboxScreen));
    expect(t).toContain('Torque at 24:1 (recommended) 81.25 lbf·in peak');
    expect(t).toMatch(/with a 3\.98 lbf·in motor at 85% efficiency/);
    expect(t).not.toMatch(/N·m (peak|motor)/);
    const none = text(render(defaultSession(), GearboxScreen));
    expect(none).toContain('Motor & ratio');
    // the motor fields sit right above in the same section, so the card itself only appears once a motor exists
    expect(none).toContain('Enter your motor’s torque to see the gear ratio this joint needs.');
    expect(none).not.toContain('The ratio this joint needs');
    expect(none).not.toMatch(/>Use \d+:1</);
  });

  it('All Joints: the motor shows only with motor data, and a weak one is part of the answer at the top', () => {
    const none = text(render(defaultSession(), JointsScreen));
    expect(none).not.toMatch(/motor/i);
    expect(none).toContain('All 4 gearboxes hold, but 2 are near their limit. Joint');
    const t = text(render(base(), JointsScreen));
    expect(t).toContain('All 4 gearboxes hold, but 2 are near their limit. One motor is too weak for its joint.');
    expect(t).toContain('motor needs 24:1 (Zp 25)');
    expect(t).toContain('Motor too weak');
    expect(t).toContain('17:1');
    // a stronger motor needs less than this gearbox has; a weaker one more than one stage of the advisor gives
    expect(text(render(withMotor(defaultSession(), 'J2', { Tpeak_Nm: 1.26, efficiency: 0.85 }), JointsScreen))).toMatch(/motor needs only \d+:1 \(Zp \d+\)/);
    expect(text(render(withMotor(defaultSession(), 'J2', { Tpeak_Nm: 0.26, efficiency: 0.85 }), JointsScreen))).toContain('motor needs 39.9:1 or more');
    // at the ratio the motor needs, it says so and the answer has no motor sentence
    const s = base();
    s.gearboxes.J2 = { ...s.gearboxes.J2, Zp: 25 };
    const ok = text(render(s, JointsScreen));
    expect(ok).toContain('ratio matches the motor');
    expect(ok).not.toContain('too weak for its joint');
    // a servo that is too small counts too
    const sv = withMotor(base(), 'J5', { Tpeak_Nm: 0.3, Tcont_Nm: 0.1, efficiency: 0.85 });
    expect(text(render(sv, JointsScreen))).toContain('1 motor and 1 servo are too weak for their joints.');
  });

  it('Advisor: From motor is offered and selected once the joint has a motor', () => {
    const html = render(base(), AdvisorScreen);
    const t = text(html);
    expect(t).toContain('From motor');
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>From motor/);
    expect(t).toContain('Motor-feasible ratios in the advisor range: 24:1 to 25:1 (Zp 25 to 26)');
    expect(t).toContain('0 of 9 locked');
    // no motor: today's plain lock toggle
    const plain = render(defaultSession(), AdvisorScreen);
    expect(text(plain)).not.toContain('From motor');
    expect(text(plain)).toContain('1 of 9 locked');
  });

  it('Advisor locks panel without a plan behaves exactly as before', () => {
    const html = render(defaultSession(), () => createElement(AdvisorLocksPanel, {
      slot: 'J2', eff: PRESETS.J2, chosen: null, running: false, hasResult: false, canRun: true, onRun: () => {}, onCancel: () => {},
    }));
    expect((html.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
  });
});
