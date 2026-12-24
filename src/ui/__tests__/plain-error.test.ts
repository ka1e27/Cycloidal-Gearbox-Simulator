// Every reason the engine can refuse an input for, as the screen says it: full sentences with the field's own name, no
// signs, no symbols, and the unit only where it means something. The engine's own texts stay as they are (its tests quote them).
import { describe, expect, it } from 'vitest';
import {
  defaultArmInputs, defaultGearboxInputs, validateAdvisorLocks, validateArmInputs, validateGearboxInputs, validateMotor,
  withTolerance, validateToleranceSpec, toleranceOf,
} from '../../calc';
import { armErrorJoint, fieldError, isOneValue, plainError } from '../plainError';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const BAD = [-1, Number.NaN, 1e12];
function gearboxMessages(): string[] {
  const out = new Set<string>();
  const add = (f: (g: Any) => void) => {
    const g: Any = structuredClone(defaultGearboxInputs());
    f(g);
    const v = validateGearboxInputs(g);
    [...v.errors, ...v.warnings].forEach((m) => out.add(m));
  };
  for (const k of ['Zp', 'Zw', 'D', 'e', 'L', 'rr', 'rw', 'Db', 'tMin', 'discs', 'gap', 'wall', 'Treq', 'Tdes', 'Kc', 'KcLife', 'rpm', 'reqLifeH', 'discShare', 'RwOverride']) {
    for (const v of BAD) add((g) => { g[k] = v; });
  }
  for (const k of ['E', 'nu', 'Sy', 'sigmaF', 'density']) for (const v of BAD) add((g) => { g.discMaterial[k] = v; g.outerPin.material[k] = v; g.innerPin.material[k] = v; });
  for (const k of ['C', 'C0']) for (const v of BAD) add((g) => { g.bearing[k] = v; });
  for (const k of ['shankDia', 'boltYield']) for (const v of BAD) add((g) => { g.outerPin[k] = v; });
  for (const k of ['od', 'bore', 'standoffYield']) for (const v of BAD) add((g) => { g.innerPin[k] = v; });
  add((g) => { g.discs = 1; g.discShare = 0.5; });
  add((g) => { g.discs = 2; g.discShare = 0.2; });
  add((g) => { g.e = 6; }); // the lobes cross
  add((g) => { g.rr = 9; }); // the pins overlap
  add((g) => { g.D = 6; g.e = 0.1; g.rr = 4; g.outerPin.shankDia = 1; }); // no disc left
  add((g) => { g.D = 24; g.e = 0.5; g.rr = 1; g.rw = 6; g.outerPin.shankDia = 1; g.innerPin.od = 12; }); // no room for the inner pins
  add((g) => { g.outerPin.shankDia = 9; });
  add((g) => { g.innerPin.bore = 9; });
  add((g) => { g.innerPin.od = 12; });
  add((g) => { g.innerPin.od = 4.5; });
  add((g) => { g.Tdes = g.Treq / 2; g.Kc = 0.5; });
  add((g) => { g.outerPin.construction = 'shoulderBolt'; g.rr = 2.71; });
  add((g) => { g.outerPin.construction = 'standoff'; g.rr = 2.71; });
  for (const p of [{ rr: 0.9 }, { rr: 7 }]) add((g) => { g.outerPin.construction = 'integral'; Object.assign(g, p); });
  for (const p of [{ toolRadius: 50 }, { toolRadius: 0 }, { rootClearance: -1 }, { rootClearance: 0.05 }]) add((g) => { g.outerPin.construction = 'integral'; Object.assign(g.outerPin, p); });
  return [...out];
}
function armMessages(): string[] {
  const out = new Set<string>();
  const add = (f: (a: Any) => void) => {
    const a: Any = structuredClone(defaultArmInputs());
    f(a);
    validateArmInputs(a).errors.forEach((m) => out.add(m));
  };
  for (const k of ['mass_g', 'linkMass_g', 'length_mm', 'alpha', 'linkOffset_mm']) for (const v of BAD) add((a) => { a.joints[1][k] = v; });
  for (const k of ['payload_g', 'SF', 'TdesFloor']) for (const v of BAD) add((a) => { a[k] = v; });
  for (const v of BAD) add((a) => { a.joints[1].override = { Treq: v, Tdes: v }; });
  return [...out];
}
function otherMessages(): string[] {
  const motor = [{ Tpeak_Nm: -1 }, { Tpeak_Nm: 1e12 }, { Tpeak_Nm: Number.NaN }, { Tpeak_Nm: 1, Tcont_Nm: 2 }, { Tpeak_Nm: 1, maxSpeed_rpm: 0 },
    { Tpeak_Nm: 1, requiredSpeed_degps: -1 }, { Tpeak_Nm: 1, efficiency: 4 }].flatMap((m) => validateMotor({ efficiency: 0.85, ...m } as Any).errors);
  const g = defaultGearboxInputs();
  const locks = [{ Zp: 3 }, { D: 0 }, { e: 0 }, { L: 1e9 }, { Zw: 1 }, { discs: 4 }, { maxHousingOD: 0 }, { outerPin: { kind: 'catalog', index: 99 } },
    { outerPin: { kind: 'custom', od: 0, shank: 0 } }, { innerPin: { kind: 'custom', od: 5, bore: 9 } }, { innerPin: { kind: 'custom', od: 0, bore: -1 } },
    { innerPin: { kind: 'catalog', index: 99 } }, { bearing: { kind: 'custom', OD: 0, C: 0, C0: 0, bore: 0 } }, { bearing: { kind: 'custom', OD: 5, C: 1, C0: 1, bore: 9 } },
    { bearing: { kind: 'catalog', index: 99 } }].flatMap((l) => validateAdvisorLocks(g, l as Any));
  const tol = Object.values(validateToleranceSpec(toleranceOf(withTolerance(g, { profileClearance: -1, pinPosition: 99, mcTrials: 1 } as Any)))) as string[];
  return [...motor, ...locks, ...tol, ...tol.map((m) => `Tolerances & backlash: ${m}`)];
}

/** Signs, engine symbols and internal words that must not reach the screen. */
const SIGNS = /[<>]|\*|\bis not a number\b|\binteger\b|\bOD\b|\bRw\b|\brr\b|\brw\b|\bdh\b|\bZp\b|\bZw\b|\bT_\w+|\bKc\b|\bBar \w+ \d|\bLocked\b|\^|cm3|infeasible|degenerates|radius <=/;

describe('input messages in words', () => {
  const all = [...gearboxMessages(), ...armMessages(), ...otherMessages()];
  it('covers the engine: every gearbox, arm, motor, tolerance and lock rule was triggered', () => {
    expect(all.length).toBeGreaterThan(120);
    for (const re of [/profile degenerates/, /neighbouring outer pins overlap/, /lobe root radius/, /Rw <= 0/, /does not fit its hole/, /bushing turns on the shank/,
      /teeth would not reach/, /too large to cut the root/, /not a catalog shoulder bolt/, /not a catalog round standoff/, /T_des is below T_req/]) {
      expect(all.some((m) => re.test(m)), String(re)).toBe(true);
    }
  });
  it('each one is a full sentence without signs or symbols', () => {
    for (const m of all) {
      const p = plainError(m);
      expect(p, m).not.toMatch(SIGNS);
      expect(p, m).toMatch(/^[A-Z].*[.!?]$/);
      expect(fieldError(m), m).not.toMatch(SIGNS);
      expect(fieldError(m), m).toMatch(/^[A-Z]/);
    }
  });
  it('names the field, drops a unit that says nothing, and keeps the ones that do', () => {
    expect(plainError('D must be > 0 mm')).toBe('The pin circle diameter must be more than 0.');
    expect(plainError('T_des must be >= 0 N*m')).toBe('The design torque cannot be negative.');
    expect(plainError('T_des must be at most 1000000 N*m')).toBe('The design torque must be at most 1,000,000 N·m.');
    expect(plainError('Disc material: E must be > 0 MPa')).toBe('Young’s modulus of the disc material must be more than 0.');
    expect(plainError('Locked Zw must be an integer from 3 to 60')).toBe('Your own value for the number of inner pins must be a whole number from 3 to 60.');
    expect(fieldError('D must be > 0 mm')).toBe('Must be more than 0');
    expect(fieldError('D is not a number')).toBe('Enter a number');
  });
  it('says how large the eccentricity can be', () => {
    const g = { ...defaultGearboxInputs(), D: 85, Zp: 18, e: 6 };
    const [m] = validateGearboxInputs(g).errors;
    expect(plainError(m)).toContain('Keep it below 2.361 mm');
    expect(validateGearboxInputs({ ...g, e: 2.36 }).errors.some((x) => x.startsWith('K1'))).toBe(false); // just below: allowed
    expect(validateGearboxInputs({ ...g, e: 2.362 }).errors.some((x) => x.startsWith('K1'))).toBe(true);
    expect(isOneValue(m)).toBe(false);
    expect(isOneValue('D must be > 0 mm')).toBe(true);
  });
  it('finds the joint a message of the arm is about', () => {
    for (const m of armMessages()) {
      const i = armErrorJoint(m);
      expect(i, m).toBe(/^(Payload|Service factor|T_des floor)/.test(m) ? null : 1);
    }
  });
});
