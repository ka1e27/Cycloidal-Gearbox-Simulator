import { afterEach, describe, expect, it } from 'vitest';
import { checkGearbox, computeArm, DEFAULT_MC_TRIALS, toleranceOf } from '../../calc';
import { checkValue, hours, num, torque, util } from '../format';
import { IMPERIAL, METRIC } from '../units';
import {
  defaultSession,
  effectiveInputs,
  exportSession,
  importSession,
  loadSession,
  normalizeSession,
  sanitizeDxfOptions,
  saveSession,
  STORAGE_KEY,
} from '../session';

const g = globalThis as unknown as { window?: unknown };

afterEach(() => {
  delete g.window;
});

describe('session persistence', () => {
  it('round-trips through export and import', () => {
    const s = defaultSession();
    s.arm.payload_g = 420;
    s.gearboxes.J3.D = 72;
    s.useArmLoads.J2 = false;
    s.selected = 'custom';
    const out = importSession(exportSession(s), defaultSession());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.session.arm.payload_g).toBe(420);
    expect(out.session.gearboxes.J3.D).toBe(72);
    expect(out.session.useArmLoads.J2).toBe(false);
    expect(out.session.selected).toBe('custom');
    expect(out.issues).toEqual([]);
  });

  it('carries the DXF export settings: exported with the design, given back on import, junk dropped', () => {
    const s = defaultSession();
    const stored = { shaftDia: 6, plateOutlineDia: null, housingCentreHole: true, units: 'in', profileClearance: 0.3, junk: 1, pointsPerLobe: 'lots', maxChordError: Infinity };
    const file = exportSession(s, stored);
    const parsed = JSON.parse(file);
    // the unit follows the app and the clearances are gearbox inputs: neither travels as a DXF option
    expect(parsed.dxfOptions).toEqual({ shaftDia: 6, plateOutlineDia: null, housingCentreHole: true });
    const out = importSession(file, defaultSession());
    expect(out.ok && out.dxfOptions).toEqual({ shaftDia: 6, plateOutlineDia: null, housingCentreHole: true });
    // no stored options: no field, and an older file without one leaves the current settings alone
    expect(JSON.parse(exportSession(s)).dxfOptions).toBeUndefined();
    const old = importSession(exportSession(s), defaultSession());
    expect(old.ok && old.dxfOptions).toBeUndefined();
    // only own keys, never the prototype's
    const proto = Object.create({ shaftDia: 9 }) as Record<string, unknown>;
    expect(sanitizeDxfOptions(proto)).toEqual({});
    expect(sanitizeDxfOptions(JSON.parse('{"__proto__": {"shaftDia": 9}, "housingHoleCount": 4}'))).toEqual({ housingHoleCount: 4 });
    for (const bad of [null, 3, 'x', [1, 2]]) expect(sanitizeDxfOptions(bad)).toBeNull();
  });

  it('gives friendly errors for bad files and never throws', () => {
    const cur = defaultSession();
    for (const text of ['', '{bad', 'null', '[1,2]', '42', '{"hello":1}', '"str"']) {
      const out = importSession(text, cur);
      expect(out.ok, text).toBe(false);
      if (!out.ok) expect(out.error.length).toBeGreaterThan(10);
    }
    const future = importSession(JSON.stringify({ version: 9, arm: {} }), cur);
    expect(future.ok).toBe(false);
  });

  it('normalizes garbage fields from a hand-edited file and reports invalid values', () => {
    const out = importSession(
      JSON.stringify({
        arm: { payload_g: 'lots', jointMass_g: [1, 2, null, 'x'], SF: -3 },
        gearboxes: { J3: { Zp: 'abc', D: 70, discs: 5, outerPin: 'nope' }, J9: { D: 1 } },
        selected: 'J7',
        advisor: { target: 5, ratioVary: 'yes' },
      }),
      defaultSession(),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.session.selected).toBe('J2');
    expect(out.session.advisor.target).toBe(1);
    expect(out.session.advisor.ratioVary).toBe(false);
    expect(out.session.gearboxes.J3.Zp).toBe(18);
    expect(out.session.gearboxes.J3.D).toBe(70);
    expect(out.session.arm.SF).toBe(-3); // a number, so kept; reported as an issue instead
    expect(out.issues.length).toBeGreaterThan(0);
    // the engine must still cope with every slot
    for (const slot of ['J1', 'J2', 'J3', 'J4', 'custom'] as const) {
      expect(() => checkGearbox(out.session.gearboxes[slot])).not.toThrow();
    }
    expect(() => computeArm(out.session.arm)).not.toThrow();
  });

  it('normalizeSession survives non-objects', () => {
    for (const bad of [null, undefined, 3, 'x', [], () => 1]) {
      expect(normalizeSession(bad)).toEqual(defaultSession());
    }
  });

  it('works when localStorage throws on every access', () => {
    const boom = () => {
      throw new Error('storage blocked');
    };
    g.window = { localStorage: { getItem: boom, setItem: boom, removeItem: boom } };
    expect(loadSession()).toEqual(defaultSession());
    expect(saveSession(defaultSession())).toBe(false);
  });

  it('works when there is no window at all', () => {
    expect(loadSession()).toEqual(defaultSession());
    expect(saveSession(defaultSession())).toBe(false);
  });

  it('loads a saved session and ignores corrupt JSON', () => {
    const store = new Map<string, string>();
    g.window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
    const s = defaultSession();
    s.wb = { ...s.wb, sel: 'J3', stage: 'disc', open: { advisor: true }, inspW: 500 };
    s.theme = 'dark';
    expect(saveSession(s)).toBe(true);
    const back = loadSession();
    expect(back.wb).toMatchObject({ sel: 'J3', stage: 'disc', open: { advisor: true }, inspW: 500 });
    expect(back.theme).toBe('dark');
    store.set(STORAGE_KEY, '{not json');
    expect(loadSession()).toEqual(defaultSession());
  });

  it('moves the old 400-build Monte Carlo default to today\'s default once; a 400 typed later sticks', () => {
    const store = new Map<string, string>();
    g.window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
    const s = defaultSession();
    const j3 = s.gearboxes.J3;
    s.gearboxes.J3 = { ...j3, tolerance: { ...toleranceOf(j3), mcTrials: 400 } };
    saveSession(s);
    const first = loadSession();
    expect(first.gearboxes.J3.tolerance?.mcTrials).toBe(DEFAULT_MC_TRIALS);
    // after the one-time move, a typed 400 is the user's choice
    saveSession(s);
    expect(loadSession().gearboxes.J3.tolerance?.mcTrials).toBe(400);
  });
});

describe('units in the session', () => {
  it('export stays SI whatever the display units are, and says so', () => {
    const a = defaultSession();
    const b = defaultSession();
    b.units = { ...IMPERIAL };
    const ja = JSON.parse(exportSession(a));
    const jb = JSON.parse(exportSession(b));
    expect(jb.arm).toEqual(ja.arm);
    expect(jb.gearboxes).toEqual(ja.gearboxes);
    expect(jb.gearboxes.J2.D).toBe(85);
    expect(jb.note).toMatch(/SI/);
    expect('units' in jb).toBe(false);
  });

  it('keeps the display units of the person importing and saves them with the session', () => {
    const cur = defaultSession();
    cur.units = { ...IMPERIAL };
    const out = importSession(exportSession(defaultSession()), cur);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.session.units).toEqual(IMPERIAL);
    const round = normalizeSession(JSON.parse(JSON.stringify(cur)));
    expect(round.units).toEqual(IMPERIAL);
    expect(normalizeSession({ units: { length: 'cubit' } }).units).toEqual(METRIC);
  });

  it('switching units never changes the stored design', () => {
    const s = defaultSession();
    const before = JSON.stringify(s.gearboxes) + JSON.stringify(s.arm);
    for (const u of [IMPERIAL, METRIC, { ...METRIC, length: 'in' as const }]) s.units = u;
    expect(JSON.stringify(s.gearboxes) + JSON.stringify(s.arm)).toBe(before);
  });
});

describe('effective inputs', () => {
  it('applies arm torques only while the toggle is on and the arm is valid', () => {
    const s = defaultSession();
    const arm = computeArm(s.arm);
    const on = effectiveInputs(s, 'J2', arm);
    expect(on.Treq).toBeCloseTo(arm.joints[1].Treq, 12);
    expect(on.Tdes).toBeCloseTo(arm.joints[1].Tdes, 12);
    s.useArmLoads.J2 = false;
    const off = effectiveInputs(s, 'J2', arm);
    expect(off.Treq).toBe(5.85);
    expect(off.Tdes).toBe(8.8);
    expect(effectiveInputs(s, 'custom', arm)).toBe(s.gearboxes.custom);
    const bad = computeArm({ ...s.arm, SF: -1 });
    s.useArmLoads.J2 = true;
    expect(effectiveInputs(s, 'J2', bad).Treq).toBe(5.85);
  });

  it('SPEC check: J2 with D 85, e 1.3, 1 disc and manual 5.85 / 8.8 N*m fails at 497 / 327 MPa', () => {
    const s = defaultSession();
    s.useArmLoads.J2 = false;
    s.gearboxes.J2 = { ...s.gearboxes.J2, e: 1.3, discs: 1 };
    const r = checkGearbox(effectiveInputs(s, 'J2', computeArm(s.arm)));
    expect(r.verdict).toBe('fail');
    const ring = r.checks.find((c) => c.id === 'ringContactStrength')!;
    const life = r.checks.find((c) => c.id === 'ringContactLife')!;
    expect(ring.value).toBeGreaterThan(497 * 0.98);
    expect(ring.value).toBeLessThan(497 * 1.02);
    expect(life.value).toBeGreaterThan(327 * 0.98);
    expect(life.value).toBeLessThan(327 * 1.02);
  });
});

describe('number formatting', () => {
  it('never prints NaN or Infinity', () => {
    const bad = [NaN, Infinity, -Infinity, null, undefined];
    for (const x of bad) {
      for (const s of [num(x), torque(x), util(x as number), checkValue('ringContactStrength', x as number, 'MPa')]) {
        expect(s).not.toMatch(/NaN|Infinity/);
      }
    }
    expect(hours(Infinity)).toBe('> 10⁹ h');
    expect(hours(4632.4)).toBe('4,632 h');
    expect(hours(2.5e6)).toBe('2.5 M h');
    expect(util(99)).toBe('> 9900%');
    expect(checkValue('cusp', Infinity, 'mm')).toBe('no convex lobe');
  });
});

// ---------------------------------------------------------------------------
// Review fixes: id-keyed maps, advisor option ranges, applying an advisor design, undo of one change
// ---------------------------------------------------------------------------
import { PRESETS, defaultToleranceSpec, type GearboxInputs } from '../../calc';
import {
  ADVISOR_OPTION_LIMITS, applyAdvisorDesign, clampAdvisorOptions, defaultAdvisorOptions, designApplied, gearboxOf, locksOf, ownGet,
  reconcileSession, revertUndo, undoEntryFor, validateAdvisorOptions, type Session,
} from '../session';

/** A session whose arm has the given joint ids (bypassing the arm normalizer, which may rename odd ids). */
function withIds(ids: string[]): Session {
  const s = defaultSession();
  const base = s.arm.joints;
  const joints = ids.map((id, i) => ({ ...base[Math.min(i, base.length - 1)], id, drive: 'cycloidal' as const }));
  return reconcileSession({ ...s, arm: { ...s.arm, joints }, wb: { ...s.wb, sel: ids[1] } });
}

describe('id-keyed maps never read Object.prototype', () => {
  for (const id of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
    it(`a joint with id "${id}" gets its own gearbox, locks and toggle, and its gearbox can be checked`, () => {
      const s = withIds(['J1', id, 'J3']);
      for (const m of [s.gearboxes, s.advisorLocks, s.useArmLoads] as Record<string, unknown>[]) {
        expect(Object.prototype.hasOwnProperty.call(m, id), id).toBe(true);
      }
      expect(typeof gearboxOf(s, id).D).toBe('number');
      expect(locksOf(s, id).on.Zp).toBe(true);
      expect(s.useArmLoads[id]).toBe(true);
      // the map keeps its normal prototype (a "__proto__" id is a key, not a prototype swap)
      expect(Object.getPrototypeOf(s.gearboxes)).toBe(Object.prototype);
      const r = checkGearbox(effectiveInputs(s, id, computeArm(s.arm)));
      expect(r.valid).toBe(true);
      // reconcile is stable (returns the same object when nothing changes); after a save / load (the arm normalizer may
      // give such a joint a new id) every joint still has its own entries
      expect(reconcileSession(s)).toBe(s);
      const back = normalizeSession(JSON.parse(JSON.stringify(s)));
      for (const j of back.arm.joints) {
        expect(Object.prototype.hasOwnProperty.call(back.gearboxes, j.id), j.id).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(back.advisorLocks, j.id), j.id).toBe(true);
        expect(typeof gearboxOf(back, j.id).D).toBe('number');
      }
      // the app's own objects are untouched
      expect(({} as Record<string, unknown>).D).toBeUndefined();
    });
  }

  it('ownGet only returns own entries', () => {
    const m: Record<string, number> = { J1: 1 };
    expect(ownGet(m, 'J1')).toBe(1);
    expect(ownGet(m, 'constructor')).toBeUndefined();
    expect(ownGet(m, '__proto__')).toBeUndefined();
    expect(ownGet(null, 'J1')).toBeUndefined();
  });
});

describe('Design Advisor option ranges are the same when typed, run, saved and imported', () => {
  it('the defaults are valid; values outside get an inline message in mm, and run / reload with the clamped value', () => {
    expect(validateAdvisorOptions(defaultAdvisorOptions())).toEqual({});
    const typed = { ...defaultAdvisorOptions(), Dmin: 5, Dmax: 500, minPinClearance: 25, altWindowMm: 150 };
    const e = validateAdvisorOptions(typed);
    expect(e.Dmin).toBe('The smallest pin circle must be between 10 mm and 400 mm');
    expect(e.Dmax).toBe('The largest pin circle must be between 10 mm and 400 mm');
    expect(e.minPinClearance).toMatch(/between 0 mm and 20 mm/);
    expect(e.altWindowMm).toMatch(/between 0 mm and 100 mm/);
    const c = clampAdvisorOptions(typed);
    expect([c.Dmin, c.Dmax, c.minPinClearance, c.altWindowMm]).toEqual([10, 400, 20, 100]);
    // a reload gives back exactly what the run used
    const s = { ...defaultSession(), advisor: typed };
    expect(normalizeSession(JSON.parse(JSON.stringify(s))).advisor).toEqual(c);
    expect(ADVISOR_OPTION_LIMITS.Dmax).toEqual([10, 400]);
  });
});

describe('applying an advisor design', () => {
  const current = (): GearboxInputs => ({
    ...structuredClone(PRESETS.J2), discMaterial: { ...PRESETS.J2.discMaterial, E: 71700, Sy: 503 }, rpm: 900, reqLifeH: 5000,
    discShare: 0.6, RwOverride: 31, tolerance: { ...defaultToleranceSpec(), profileClearance: 0.03 },
  });
  const design = (g: GearboxInputs, discs: number): GearboxInputs => ({
    ...structuredClone(PRESETS.J2), Zp: 20, Zw: 8, D: 70, e: 1.1, L: 4.76, rr: 3, rw: 3, Db: 32, discs, RwOverride: null, discShare: null,
    outerPin: { ...g.outerPin, shankDia: 4 }, innerPin: { ...g.innerPin, od: 6, bore: 3.24 }, bearing: { name: '61804', C: 2700, C0: 1500 },
  });

  it('takes only the design variables; materials, speed, life and tolerances edited after the run stay', () => {
    const g = current();
    const out = applyAdvisorDesign(g, design(g, g.discs));
    expect([out.Zp, out.Zw, out.D, out.e, out.L, out.rr, out.rw, out.Db]).toEqual([20, 8, 70, 1.1, 4.76, 3, 3, 32]);
    expect(out.outerPin.shankDia).toBe(4);
    expect([out.innerPin.od, out.innerPin.bore]).toEqual([6, 3.24]);
    expect(out.bearing).toEqual({ name: '61804', C: 2700, C0: 1500 });
    expect(out.RwOverride).toBeNull();
    expect(out.discMaterial).toEqual(g.discMaterial);
    expect([out.rpm, out.reqLifeH]).toEqual([900, 5000]);
    expect(out.tolerance).toEqual(g.tolerance);
    expect(out.outerPin.construction).toBe(g.outerPin.construction);
    // the manual disc share stays while the disc count does not change
    expect(out.discShare).toBe(0.6);
    expect(designApplied(out, design(g, g.discs))).toBe(true);
    expect(designApplied(g, design(g, g.discs))).toBe(false);
  });

  it('a design with another disc count puts the disc share back to auto', () => {
    const g = current();
    const other = g.discs === 2 ? 1 : 2;
    expect(applyAdvisorDesign(g, design(g, other)).discShare).toBeNull();
  });
});

describe('undo of one applied change', () => {
  const before = (): GearboxInputs => ({ ...structuredClone(PRESETS.J2), D: 60, e: 1.6 });

  it('reverts only the fields the change touched; later edits of other fields stay', () => {
    const b = before();
    const a = { ...b, D: 98, e: 2.3139 };
    const u = undoEntryFor('J2', b, a);
    expect(Object.keys(u.after).sort()).toEqual(['D', 'e']);
    const edited = { ...a, L: 9.525, rpm: 600 };
    const r = revertUndo(edited, u);
    expect([r.next.D, r.next.e, r.next.L, r.next.rpm]).toEqual([60, 1.6, 9.525, 600]);
    expect(r.reverted.sort()).toEqual(['D', 'e']);
    expect(r.kept).toEqual([]);
  });

  it('a field changed again since keeps the newer value', () => {
    const b = before();
    const u = undoEntryFor('J2', b, { ...b, D: 98, e: 2.3139 });
    const r = revertUndo({ ...b, D: 105, e: 2.3139 }, u);
    expect(r.next.D).toBe(105);
    expect(r.next.e).toBe(1.6);
    expect(r.kept).toEqual(['D']);
  });

  it('a field the change added is removed again', () => {
    const b = before();
    delete (b as Partial<GearboxInputs>).tolerance;
    const a = { ...b, tolerance: { ...defaultToleranceSpec(), profileClearance: 0.04 } };
    const r = revertUndo(a, undoEntryFor('J2', b, a));
    expect('tolerance' in r.next).toBe(false);
  });
});
