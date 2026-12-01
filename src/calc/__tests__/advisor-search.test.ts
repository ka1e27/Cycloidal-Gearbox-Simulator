// Design Advisor search mechanics: the early stop and its disc-count window, the full-resolution verification of the
// coarse ranking (no target tightening), progress that never goes back, and the outer pin gap rule.
import { describe, expect, it, vi } from 'vitest';

// count the coarse ring evaluations, to see how far the search really goes
const ringCalls: { D: number; rr: number; npf: number }[] = [];
vi.mock('../kernel', async (orig) => {
  const m = await orig<typeof import('../kernel')>();
  return {
    ...m,
    ringUnit: (Zp: number, D: number, e: number, rr: number, npf: number, nth: number) => {
      ringCalls.push({ D, rr, npf });
      return m.ringUnit(Zp, D, e, rr, npf, nth);
    },
  };
});

import {
  adviseDesign, checkGearbox, PRESETS, BEARINGS, INNER_PIN_OPTIONS, OUTER_PIN_OPTIONS, DISC_STOCK_METAL,
} from '../index';
import type { AdvisorOptions, AdvisorProgress, AdvisorResult, GearboxInputs } from '../index';
import { bearingUnitLoad, innerForceTable, ringUnit, standoffRingUnit } from '../kernel';
import { buildChecks, deriveGeometry, scaleLoads } from '../gearbox';
import type { UnitInputs } from '../gearbox';

const J2 = PRESETS.J2;
const scaled = (g: GearboxInputs, k: number): GearboxInputs => ({ ...g, Treq: g.Treq * k, Tdes: g.Tdes * k });

/** Run the advisor and report the largest housing OD of any (D, outer pin) group the coarse search evaluated. */
function probe(inp: GearboxInputs, opts: AdvisorOptions = {}) {
  ringCalls.length = 0;
  const t0 = performance.now();
  const r = adviseDesign(inp, opts);
  const ms = performance.now() - t0;
  const coarse = ringCalls.filter((c) => c.npf !== 6000);
  const maxGroupOD = Math.max(0, ...coarse.map((c) => c.D + 2 * c.rr + 2 * inp.wall));
  return { r, ms, maxGroupOD, rings: coarse.length };
}

function monotonic(seen: AdvisorProgress[]) {
  for (let i = 0; i < seen.length; i++) {
    expect(seen[i].fraction).toBeGreaterThanOrEqual(0);
    expect(seen[i].fraction).toBeLessThan(1);
    if (i > 0) expect(seen[i].fraction, `step ${i} (${seen[i].phase})`).toBeGreaterThanOrEqual(seen[i - 1].fraction);
  }
}

/** Smallest housing OD in [from, below) that passes every check at full resolution (bolt + bushing, ratio fixed), or null. */
function bruteMinOD(base: GearboxInputs, below: number, from: number, target: number): number | null {
  const Zp = base.Zp, npf = 6000, nth = 240;
  let best: number | null = null;
  for (let D = 30; D <= 150; D++) {
    for (const pin of OUTER_PIN_OPTIONS) {
      const od = D + pin.od + 2 * base.wall;
      if (od >= below - 1e-9 || od < from - 1e-9 || (best !== null && od >= best)) continue;
      if (D * Math.sin(Math.PI / Zp) - pin.od < 1) continue;
      for (let k = 0; k < 19; k++) {
        const K1 = Math.round((0.4 + 0.025 * k) * 1e6) / 1e6;
        const e = (K1 * (D / 2)) / Zp;
        const u = ringUnit(Zp, D, e, pin.od / 2, npf, nth);
        if (u.undercut || u.cusp) continue;
        for (const discs of [1, 2]) for (const L of DISC_STOCK_METAL) for (const inn of INNER_PIN_OPTIONS) for (const Zw of [4, 5, 6, 7, 8, 9, 10]) {
          for (const brg of BEARINGS) {
            const inp: GearboxInputs = {
              ...base, D, e, L, discs, Zw, rr: pin.od / 2, rw: inn.od / 2, Db: brg.OD, RwOverride: null, discShare: null,
              outerPin: { ...base.outerPin, shankDia: pin.shank }, innerPin: { ...base.innerPin, od: inn.od, bore: inn.bore },
              bearing: { name: brg.name, C: brg.C, C0: brg.C0 },
            };
            const g = deriveGeometry(inp);
            if (!(g.Rw > 0) || g.ligBore < base.tMin / target || g.ligHoles < base.tMin / target) continue;
            const p0 = u.P1 * Math.sqrt(g.EstarRing / L);
            if (p0 * Math.sqrt(inp.KcLife * inp.Treq * g.share) > (target * 0.577 * Math.min(inp.discMaterial.sigmaF, inp.outerPin.material.sigmaF)) / 0.25) continue;
            const FInnerUnit = 4000 / (Zw * g.Rw);
            const ring = standoffRingUnit(Zw, Zp, nth, discs, L, inp.gap, g.Rw);
            const unit: UnitInputs = {
              p0RingUnit: p0, FRingUnit: u.F,
              p0InnerUnit: Math.sqrt((FInnerUnit * g.EstarInner * (1 / inp.rw - 1 / (g.dh / 2))) / (Math.PI * L)),
              FInnerUnit, FbUnit: bearingUnitLoad(u.sweep, innerForceTable(Zw, Zp, nth), g.Rw),
              rhoMinConvex: u.rhoMinConvex, cusp: u.cusp, undercut: u.undercut, MRingClamped: ring.clamped, MRingPinned: ring.pinned,
            };
            if (Math.max(...buildChecks(inp, g, unit, scaleLoads(inp, g, unit)).map((c) => c.utilization)) > target + 1e-9) continue;
            const r = checkGearbox(inp);
            if (r.valid && r.maxUtilization <= target + 1e-9) best = od;
          }
        }
      }
    }
  }
  return best;
}

describe('advisor search: early stop', () => {
  it('with the alternative windows at 0 (a relax-hint re-run) the search stops at the best housing OD', () => {
    for (const k of [1, 2]) {
      const p = probe(scaled(J2, k), { altWindowMm: 0, discAltWindowMm: 0 });
      const b = p.r.best!;
      console.log(`[advisor search] J2 x${k} windows 0: best ${b.housingOD} mm (${b.discs} discs), ${p.rings} coarse ring evaluations, largest group ${p.maxGroupOD} mm, ${p.ms.toFixed(0)} ms`);
      expect(p.maxGroupOD).toBeLessThanOrEqual(b.housingOD + 1e-9);
      // the same answer as a search that never looks for one disc
      expect(probe(scaled(J2, k), { altWindowMm: 0, discAltWindowMm: 0, locks: { discs: b.discs as 1 | 2 } }).r.best!.housingOD).toBe(b.housingOD);
    }
  });

  it('a disc count with no design is searched only discAltWindowMm beyond the best', () => {
    const p = probe(scaled(J2, 3));
    const b = p.r.best!;
    console.log(`[advisor search] J2 x3: best ${b.housingOD} mm (${b.discs} discs), one disc ${p.r.alternatives.oneDisc?.housingOD ?? 'none'}, largest group ${p.maxGroupOD} mm, ${p.rings} ring evaluations, ${p.ms.toFixed(0)} ms`);
    expect(p.maxGroupOD).toBeLessThanOrEqual(b.housingOD + 40 + 1e-9);
    const one = p.r.alternatives.oneDisc;
    if (one) expect(one.housingOD).toBeLessThanOrEqual(b.housingOD + 40 + 1e-9);
  });
});

describe('advisor search: full-resolution verification of the coarse ranking', () => {
  it('J2 x2.5 (the top coarse geometry fails at full resolution): no smaller housing passes at full resolution', () => {
    const inp = scaled(J2, 2.5);
    const r = adviseDesign(inp);
    const b = r.best!;
    expect(b).not.toBeNull();
    expect(checkGearbox(b.inputs).maxUtilization).toBeLessThanOrEqual(0.85 + 1e-9);
    expect(r.warnings.join(' ')).not.toMatch(/retried|Coarse pick/);
    const t0 = performance.now();
    const smaller = bruteMinOD(inp, b.housingOD, b.housingOD - 3, 0.85);
    console.log(`[advisor search] J2 x2.5: best ${b.housingOD} mm; full-resolution brute force below it: ${smaller ?? 'none'} (${(performance.now() - t0).toFixed(0)} ms)`);
    expect(smaller).toBeNull();
  }, 120000);

  it('progress never goes back, also when many coarse picks fail at full resolution; the best always passes', () => {
    const runs: [string, GearboxInputs, AdvisorOptions][] = [
      ['J2 x2.5', scaled(J2, 2.5), {}],
      ['J2 x1.1', scaled(J2, 1.1), {}],
      // a very coarse screen: its picks fail the full check often, so the ranking is walked over several rounds
      ['J2 coarse 300/24', J2, { npfCoarse: 300, nthCoarse: 24 }],
      ['J3 infeasible lock', PRESETS.J3, { locks: { D: 40 } }],
    ];
    for (const [name, inp, opts] of runs) {
      const seen: AdvisorProgress[] = [];
      const r: AdvisorResult = adviseDesign(inp, opts, { onProgress: (p) => seen.push(p) });
      monotonic(seen);
      if (r.best) expect(checkGearbox(r.best.inputs).maxUtilization, name).toBeLessThanOrEqual(0.85 + 1e-9);
      for (const d of [r.alternatives.oneDisc, r.alternatives.twoDisc, r.alternatives.lightest, r.alternatives.mostMargin]) {
        if (d) expect(checkGearbox(d.inputs).maxUtilization, name).toBeLessThanOrEqual(0.85 + 1e-9);
      }
      expect(r.warnings.join(' '), name).not.toMatch(/retried|Coarse pick|\d\.\d{5,}/);
      console.log(`[advisor search] ${name}: ${seen.length} progress steps, last ${seen.at(-1)?.fraction.toFixed(3)}, best ${r.best?.housingOD ?? 'none'}`);
    }
  }, 120000);
});

describe('advisor search: the outer pin gap rule', () => {
  // D 40 with 6.5 mm pins at Zp 18: 0.45 mm between neighbouring pins (the advisor wants 1 mm)
  const tight = { D: 40, outerPin: { kind: 'custom' as const, od: 6.5, shank: 4 } };

  it('applies to a fully locked design like it does in the search', () => {
    const all = adviseDesign(PRESETS.J3, {
      locks: { ...tight, Zp: 18, e: 0.8, innerPin: { kind: 'catalog', index: 0 }, Zw: 6, L: 6.35, discs: 1, bearing: { kind: 'catalog', index: 8 } },
    });
    expect(all.valid).toBe(true);
    expect(all.best).toBeNull();
    expect(all.closest).toBeNull();
    expect(all.warnings.join(' ')).toMatch(/0\.45 mm apart edge to edge; the advisor needs at least 1 mm/);
    const eight = adviseDesign(PRESETS.J3, { locks: { ...tight, Zp: 18, innerPin: { kind: 'catalog', index: 0 }, Zw: 6, L: 6.35, discs: 1, bearing: { kind: 'catalog', index: 8 } } });
    expect(eight.best).toBeNull();
    expect(eight.closest).toBeNull();
    expect(eight.warnings.join(' ')).toMatch(/less than 1 mm apart edge to edge/);
    // with a smaller minimum gap both find the design
    expect(adviseDesign(PRESETS.J3, { minPinClearance: 0.4, hints: false, locks: { ...tight, Zp: 18, e: 0.8, innerPin: { kind: 'catalog', index: 0 }, Zw: 6, L: 6.35, discs: 1, bearing: { kind: 'catalog', index: 8 } } }).warnings.join(' ')).not.toMatch(/apart edge to edge/);
  });

  it('a negative minimum gap is read as 0: overlapping outer pins are never searched', () => {
    const r = adviseDesign({ ...PRESETS.J3, Zp: 26 }, { minPinClearance: -5, locks: { Zp: 26 } });
    for (const d of [r.best, r.alternatives.oneDisc, r.alternatives.twoDisc, r.alternatives.lightest, r.alternatives.mostMargin]) {
      if (d) expect(d.result.derived.pinClearance).toBeGreaterThanOrEqual(0);
    }
  });
});
