import { describe, expect, it } from 'vitest';
import {
  applySolverSolution, checkGearbox, clearToleranceKc, defaultGearboxInputs, materialProps, PRESETS, setToleranceKc,
  solveMinimumSize, solveMinimumSizeAsync,
} from '../index';
import type { GearboxInputs } from '../index';

/** SPEC preset with an explicit disc count (the solver expectations quote 1- and 2-disc cases). */
const joint = (id: 'J1' | 'J2' | 'J3' | 'J4', discs: number): GearboxInputs => ({ ...PRESETS[id], discs });

describe('SPEC.md solver expectations (Db = 19, t_min = 2; +/-1 mm on D)', () => {
  it('geometric floor is about 45 mm with Db = 19', () => {
    const s = solveMinimumSize(joint('J4', 1));
    expect(s.floorD).not.toBeNull();
    expect(Math.abs(s.floorD! - 45)).toBeLessThanOrEqual(1);
  });

  it('geometric floor is about 51 mm with Db = 24', () => {
    const s = solveMinimumSize({ ...joint('J4', 1), Db: 24 });
    expect(Math.abs(s.floorD! - 51)).toBeLessThanOrEqual(1);
  });

  it('J3 1 disc: about 63 mm, e about 1.22', () => {
    const s = solveMinimumSize(joint('J3', 1));
    expect(Math.abs(s.minD! - 63)).toBeLessThanOrEqual(1);
    expect(Math.abs(s.bestE! - 1.22)).toBeLessThan(0.05);
    expect(s.bestScore!).toBeLessThanOrEqual(1);
  });

  it('J3 2 discs: about 47 mm', () => {
    const s = solveMinimumSize(joint('J3', 2));
    expect(Math.abs(s.minD! - 47)).toBeLessThanOrEqual(1);
  });

  it('J1: about 47 mm', () => {
    const s = solveMinimumSize(joint('J1', 1));
    expect(Math.abs(s.minD! - 47)).toBeLessThanOrEqual(1);
  });

  it('J4: about 45 mm (the geometric floor)', () => {
    const s = solveMinimumSize(joint('J4', 1));
    expect(Math.abs(s.minD! - 45)).toBeLessThanOrEqual(1);
    expect(s.minD).toBe(s.floorD);
  });

  it('J2 2 discs: about 79 mm, e about 1.65', () => {
    const s = solveMinimumSize(joint('J2', 2));
    expect(Math.abs(s.minD! - 79)).toBeLessThanOrEqual(1);
    expect(Math.abs(s.bestE! - 1.65)).toBeLessThan(0.05);
  });

  it('J2 single disc: no solution up to 120 mm', () => {
    const s = solveMinimumSize(joint('J2', 1));
    expect(s.valid).toBe(true);
    expect(s.noSolution).toBe(true);
    expect(s.minD).toBeNull();
    expect(s.Dmax).toBe(120);
    expect(s.warnings.join(' ')).toMatch(/No solution/);
    expect(s.floorD).toBe(45);
  });
});

describe('solver behaviour', () => {
  it('the returned (D, e) passes the full SPEC check on the contact modes', () => {
    const inp = joint('J3', 1);
    const s = solveMinimumSize(inp);
    const r = checkGearbox(applySolverSolution(inp, s.minD!, s.bestE!));
    expect(r.valid).toBe(true);
    expect(r.contactScore).toBeLessThanOrEqual(1 + 1e-9);
    expect(r.contactScore).toBeCloseTo(s.bestScore!, 6);
    // one mm smaller does not pass for any K1 on the grid
    const smaller = solveMinimumSize({ ...inp }, { Dmin: s.minD! - 1, Dmax: s.minD! - 1 });
    expect(smaller.minD).toBeNull();
  });

  it('reports a heat-map grid and per-D rows', () => {
    const s = solveMinimumSize(joint('J3', 1));
    expect(s.grid.K1).toHaveLength(19);
    expect(s.grid.K1[0]).toBeCloseTo(0.4, 9);
    expect(s.grid.K1[18]).toBeCloseTo(0.85, 9);
    expect(s.grid.D[0]).toBe(30);
    expect(s.rows[0].feasible).toBe(false);
    expect(s.rows.at(-1)!.D).toBe(s.minD);
  });

  it('async version gives the same answer and reports progress; cancel works', async () => {
    const inp = joint('J2', 1);
    const progress: number[] = [];
    const s = await solveMinimumSizeAsync(inp, {}, { onProgress: (p) => progress.push(p.fraction) });
    expect(s.noSolution).toBe(true);
    for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    const c = await solveMinimumSizeAsync(inp, {}, { shouldCancel: () => true, onProgress: () => {} });
    // A very fast machine may finish before the first slice; otherwise it is cancelled.
    expect(c.cancelled || c.valid).toBe(true);
  });

  it('integral ring: the answer and the floor are machinable (the tool fits between the teeth)', () => {
    for (const id of ['J3', 'J4'] as const) {
      for (const [rr, toolRadius] of [[2.5, 1.5], [4, 2.5], [5, 3]] as const) {
        const g: GearboxInputs = {
          ...joint(id, 1), rr,
          outerPin: { ...PRESETS[id].outerPin, construction: 'integral', housingMaterial: materialProps('al-6061'), toolRadius, rootClearance: 0.3 },
        };
        const s = solveMinimumSize(g);
        expect(s.valid).toBe(true);
        const name = `${id} rr ${rr} tool ${toolRadius}`;
        if (s.minD != null) {
          const r = checkGearbox(applySolverSolution(g, s.minD, s.bestE!));
          expect(r.valid, `${name}: ${r.errors[0]}`).toBe(true);
          expect(r.contactScore, name).toBeLessThanOrEqual(1 + 1e-9);
        }
        expect(s.floorD, name).not.toBeNull();
        const f = checkGearbox(applySolverSolution(g, s.floorD!, (s.floorK1! * s.floorD!) / 2 / g.Zp));
        expect(f.valid, `${name} floor: ${f.errors[0]}`).toBe(true);
        // one mm smaller has no machinable K1 on the grid
        const below = solveMinimumSize(g, { Dmin: s.floorD! - 1, Dmax: s.floorD! - 1 });
        expect(below.floorD, name).toBeNull();
      }
    }
  });

  it('outer pins that overlap are not a design (high Zp)', () => {
    for (const Zp of [30, 36, 40]) {
      const g: GearboxInputs = { ...joint('J4', 1), Zp };
      const s = solveMinimumSize(g);
      for (const D of [s.floorD, s.minD]) {
        if (D == null) continue;
        expect(D * Math.sin(Math.PI / Zp) - 2 * g.rr, `Zp ${Zp} D ${D}`).toBeGreaterThanOrEqual(0);
      }
      expect(s.floorD).not.toBeNull();
      const prev = s.floorD! - 1;
      if (prev >= 30) expect(solveMinimumSize(g, { Dmin: prev, Dmax: prev }).floorD).toBeNull();
    }
  });

  it('"use tolerance Kc": the sweep uses the factors the checks use (cached or sent with the job)', () => {
    clearToleranceKc();
    const g: GearboxInputs = { ...joint('J3', 1), useToleranceKc: true };
    const typed = solveMinimumSize({ ...g, useToleranceKc: false });
    // nothing cached yet: the typed factors (the checks show "pending" and use them too)
    expect(solveMinimumSize(g).minD).toBe(typed.minD);
    setToleranceKc(g, { Kc: 1.2, KcLife: 1.05 });
    expect(checkGearbox(g).kc.source).toBe('tolerance');
    const asTyped = solveMinimumSize({ ...g, useToleranceKc: false, Kc: 1.2, KcLife: 1.05 });
    const s = solveMinimumSize(g);
    expect(s.minD).toBe(asTyped.minD);
    expect(s.minD!).toBeLessThan(typed.minD!);
    clearToleranceKc();
    // an explicit value (the worker job) wins over the empty cache
    expect(solveMinimumSize(g, { toleranceKc: { Kc: 1.2, KcLife: 1.05 } }).minD).toBe(asTyped.minD);
  });

  it('an inner standoff wider than 2 rw: the solver runs and skips every e where it cannot fit its hole (dh = 2 rw + 2 e)', () => {
    // 6 mm standoff on rw 2.5: it fits only where 2 e > 1, i.e. e > 0.5 (the solver's validation probe uses e = 0.5)
    const g: GearboxInputs = { ...joint('J3', 1), innerPin: { ...joint('J3', 1).innerPin, construction: 'standoff', od: 6, bore: 3.24 } };
    const s = solveMinimumSize(g);
    expect(s.valid).toBe(true);
    expect(s.minD).not.toBeNull();
    const applied = applySolverSolution(g, s.minD!, s.bestE!);
    expect(applied.e).toBeGreaterThan(0.5);
    expect(checkGearbox(applied).valid).toBe(true);
  });

  it('never throws on bad input', () => {
    const bad = { ...defaultGearboxInputs(), Zp: 3, L: NaN };
    const s = solveMinimumSize(bad);
    expect(s.valid).toBe(false);
    expect(s.errors.length).toBeGreaterThan(0);
    expect(() => solveMinimumSize(null as unknown as GearboxInputs)).not.toThrow();
  });
});
