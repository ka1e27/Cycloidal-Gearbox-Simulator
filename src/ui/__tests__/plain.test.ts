// The plain-language layer: utilizations as percentages, the verdict and Summary sentences, fixes as instructions, and
// how a joint's torque adds up.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GREEN_LIMIT, JOINT_IDS, checkGearbox, defaultGearboxInputs, presetInputs, statusOf, suggestFixes, utilText, type Fix, type GearboxInputs,
} from '../../calc';
import { PLAIN, checkNameOf, checkTitle, fixCosts, fixDone, fixPhrase, howClose, partName, plainName, summaryLine, verdictHeadline, weakDriveLine } from '../plain';
import { STORAGE_KEY, defaultSession, type Session } from '../session';
import { pinSections } from '../components/ExportDxfPanel';
import { JointArmLoads } from '../screens/ArmScreen';
import { StoreProvider } from '../store';
import { IMPERIAL, localizeText } from '../units';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
const toInches = (s: string) => localizeText(s, IMPERIAL);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

describe('a utilization as a percentage of its limit', () => {
  it('whole percent, a decimal just over a threshold, a cap, and a dash without a value', () => {
    expect([0, 0.604, 0.85, 0.996, 1, 1.2].map(utilText)).toEqual(['0%', '60%', '85%', '100%', '100%', '120%']);
    expect([0.8504, 0.853, 1.0004, 1.004].map(utilText)).toEqual(['85.1%', '85.3%', '100.1%', '100.4%']);
    expect(utilText(99)).toBe('> 9900%');
    expect([null, undefined, NaN, Infinity].map(utilText)).toEqual(['—', '—', '—', '—']);
  });
  it('the text never reads as inside a limit the value is over', () => {
    for (let u = 0; u < 3; u += 0.00037) {
      const n = parseFloat(utilText(u));
      const st = statusOf(u);
      if (st === 'ok') expect(n).toBeLessThanOrEqual(GREEN_LIMIT * 100);
      else if (st === 'marginal') { expect(n).toBeGreaterThan(GREEN_LIMIT * 100); expect(n).toBeLessThanOrEqual(100); }
      else expect(n).toBeGreaterThan(100);
    }
  });
});

describe('one name per check', () => {
  const j2 = presetInputs('J2');
  const checks = [checkGearbox(j2), checkGearbox({ ...j2, outerPin: { ...j2.outerPin, construction: 'integral' as const } })].flatMap((r) => r.checks);
  it('every check has its own plain name, without symbols, as a heading and inside a sentence', () => {
    const ids = [...new Set(checks.map((c) => c.id))];
    expect(ids.length).toBeGreaterThanOrEqual(12);
    const names = ids.map((id) => PLAIN[id].name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of checks) {
      expect(plainName(c), c.id).toBe(PLAIN[c.id].name);
      expect(checkTitle(c)).toMatch(/^[A-Z][a-z]/);
      expect(checkTitle(c).toLowerCase()).toBe(PLAIN[c.id].name);
      expect(partName(c)).toMatch(/^(the )?[a-z]/);
      expect(partName(c)).not.toMatch(/ring-pin|output pin|standoff|ligament|·|—/);
      expect(checkNameOf(c.id, 'x')).toBe(PLAIN[c.id].name);
    }
    expect(checkNameOf('motor', 'x')).toBe('the motor torque');
    expect(checkNameOf(null, 'Something Else')).toBe('something else');
  });
  it('says how close it is: a share of a limit, or below a minimum', () => {
    const by = (id: string) => checks.find((c) => c.id === id)!;
    expect(howClose(by('ringContactLife'))).toMatch(/^at \d+% of its limit$/);
    expect(howClose({ ...by('ligamentHoles'), utilization: 1.38, status: 'fail' })).toBe('below its minimum (138%)');
    expect(howClose({ ...by('ligamentHoles'), utilization: 0.9, status: 'marginal' })).toBe('at 90% of its limit');
  });
  it('the buttons that fix a problem are words too', () => {
    const shorts = JOINT_IDS.flatMap((id) => {
      const p = presetInputs(id);
      return suggestFixes({ ...p, Tdes: p.Tdes * 1.6, Treq: p.Treq * 1.6 }).fixes.map((f) => f.short);
    });
    expect(shorts.length).toBeGreaterThan(10);
    for (const x of shorts) expect(x).not.toMatch(/→|▲|▼|undefined|NaN|^[A-Z]w? \d/);
  });
});

describe('the verdict in words', () => {
  it('OK, Near limit or Fails, with the weakest part and how close it is', () => {
    const ok = verdictHeadline(checkGearbox({ ...presetInputs('J3'), Treq: 1, Tdes: 1.5 }));
    expect(ok.title).toBe('OK');
    expect(ok.text).toMatch(/^Every check has margin to spare\. The closest to its limit is .+, at \d+%\.$/);
    const near = verdictHeadline(checkGearbox(presetInputs('J2')));
    expect(near.title).toBe('Near limit');
    expect(near.text).toMatch(/^It holds, but with little margin: .+ is at \d+(\.\d)?% of its limit\.$/);
    const bad = verdictHeadline(checkGearbox(defaultGearboxInputs()));
    expect(bad.title).toBe('Fails');
    expect(bad.text).toMatch(/^The weakest point is .+, at \d+(\.\d)?% of its limit: .+\.$/);
    expect(verdictHeadline(checkGearbox({ ...defaultGearboxInputs(), Zp: 3 })).title).toBe('Check the inputs');
  });
  it('a check with a minimum says it is below it, not over a limit', () => {
    const r = checkGearbox({ ...presetInputs('J2'), Treq: 1, Tdes: 1.5, tMin: 12 });
    expect(r.governing!.kind).toBe('min');
    expect(verdictHeadline(r).text).toMatch(/^The weakest point is the wall between inner holes and centre bore, below its minimum \(\d+%\): /);
  });
});

describe('the Summary headline', () => {
  const c = (pass: number, marginal = 0, fail = 0, invalid = 0) => summaryLine({ pass, marginal, fail, invalid });
  it('one sentence for every mix of results', () => {
    expect(c(0)).toBe('');
    expect(c(1)).toBe('The gearbox is strong enough.');
    expect(c(2)).toBe('Both gearboxes are strong enough.');
    expect(c(4)).toBe('All 4 gearboxes are strong enough.');
    expect(c(2, 2)).toBe('All 4 gearboxes hold, but 2 are near their limit.');
    expect(c(3, 1)).toBe('All 4 gearboxes hold, but 1 is near its limit.');
    expect(c(0, 1)).toBe('The gearbox holds, but it is near its limit.');
    expect(c(0, 3)).toBe('All 3 gearboxes hold, but they are near their limit.');
    expect(c(0, 0, 2)).toBe('Both gearboxes are too weak.');
    expect(c(1, 1, 2)).toBe('Of 4 gearboxes, 2 are too weak and 1 is near its limit.');
    expect(c(1, 1, 1, 1)).toBe('Of 4 gearboxes, 1 is too weak, 1 is near its limit and 1 cannot be checked yet.');
    expect(c(0, 0, 0, 1)).toBe('The gearbox cannot be checked yet: fix the inputs first.');
  });
  it('names the motors and servos that cannot drive their joint', () => {
    expect(weakDriveLine(0, 0)).toBe('');
    expect(weakDriveLine(1, 0)).toBe('One motor is too weak for its joint.');
    expect(weakDriveLine(0, 1)).toBe('One servo is too weak for its joint.');
    expect(weakDriveLine(2, 1)).toBe('2 motors and 1 servo are too weak for their joints.');
    expect(weakDriveLine(0, 3)).toBe('3 servos are too weak for their joints.');
    expect(weakDriveLine(1, 0, 'too slow')).toBe('One motor is too slow for its joint.');
    expect(weakDriveLine(1, 1, 'too slow')).toBe('1 motor and 1 servo are too slow for their joints.');
  });
});

describe('fixes as instructions', () => {
  it('the common ones read as a sentence, with the value now', () => {
    const f = (p: Partial<Fix>) => fixPhrase({ from: '—', to: '', label: '', ...p } as Fix);
    expect(f({ field: 'D', from: '85 mm', to: '92 mm' })).toBe('make the pin circle 92 mm (now 85 mm)');
    expect(f({ field: 'Zp', from: '17:1 (Zp 18)', to: '24:1 (Zp 25)' })).toBe('change the gear ratio to 24:1 (now 17:1)');
    expect(fixDone({ field: 'Zp', label: 'Gear ratio', from: '17:1 (Zp 18)', to: '24:1 (Zp 25)' } as Fix)).toBe('The gear ratio is now 24:1 instead of 17:1');
    expect(f({ field: 'discs', from: '1', to: '2' })).toBe('use two discs instead of one');
    expect(f({ field: 'rr', label: 'Outer pin size', to: 'M4, 6 mm' })).toBe('make the outer pins bigger: M4, 6 mm');
    expect(f({ field: 'rr', label: 'Tooth radius rr', from: '2 mm', to: '2.5 mm' })).toBe('change the tooth radius to 2.5 mm (now 2 mm)');
  });
  it('every fix the app can suggest has words: no symbols, no empty values', () => {
    const cases: GearboxInputs[] = JOINT_IDS.flatMap((id) => {
      const p = presetInputs(id);
      return [{ ...p, Tdes: p.Tdes * 1.6, Treq: p.Treq * 1.6 }, { ...p, D: Math.round(p.D * 0.8), e: p.e * 0.8 }];
    });
    cases.push(defaultGearboxInputs());
    const j2 = presetInputs('J2');
    for (const construction of ['integral', 'standoff', 'shoulderBolt'] as const) cases.push({ ...j2, outerPin: { ...j2.outerPin, construction } });
    const motor = { Tpeak_Nm: 0.45, Tcont_Nm: null, maxSpeed_rpm: 1000, requiredSpeed_degps: null, efficiency: 0.85 };
    let n = 0;
    for (const inp of cases) {
      for (const f of suggestFixes(inp, { motor }).fixes) {
        const s = fixPhrase(f);
        n++;
        expect(s, JSON.stringify(f)).toMatch(/^(make|set|use|change|locate|ream|machine) /);
        // what it did, and what else it changes: sentences too
        const done = fixDone(f);
        expect(done, JSON.stringify(f)).toMatch(/^(The|There) .*\b(is|are) (bigger )?now\b/);
        const costs = fixCosts(f);
        expect(costs, JSON.stringify(f.sideEffects)).toMatch(/^[A-Z].*\.$/);
        for (const t of [s, done, costs]) expect(t, JSON.stringify(f)).not.toMatch(/undefined|NaN|—|→|▲|▼|\brr\b|\bOD\b|p95|now limited by/);
        // every length keeps its unit, so inches convert both ends of "from … to …"
        expect(toInches(costs), costs).not.toMatch(/\bmm\b/);
        expect(costs).not.toMatch(/goes? from [\d.]+ to [\d.]+ mm/);
      }
    }
    expect(n).toBeGreaterThan(20);
  });
  it('after a fix: what changed, and what else it means', () => {
    const f = (p: Partial<Fix>) => ({ from: '—', to: '', label: '', sideEffects: [], ...p }) as unknown as Fix;
    expect(fixDone(f({ field: 'discMaterial', from: 'Aluminum 6061-T6', to: 'Aluminum 7075-T6' }))).toBe('The disc is now Aluminum 7075-T6 instead of Aluminum 6061-T6');
    expect(fixDone(f({ field: 'rr', label: 'Outer pin size', from: '5 mm', to: '6 mm' }))).toBe('The outer pins are bigger now: 6 mm instead of 5 mm');
    expect(fixDone(f({ field: 'bearing', label: 'Eccentric bearing', from: '61800', to: '6000' }))).toBe('The eccentric bearing is now 6000 instead of 61800');
    expect(fixCosts(f({}))).toBe('Nothing else changes.');
    // a higher ratio makes the joint slower, a lower one faster
    expect(fixCosts(f({ sideEffects: ['the motor’s recommended ratio; the joint gets slower'] }))).toMatch(/^The joint gets slower \(it is the ratio recommended for the motor\)\.$/);
    expect(fixCosts(f({ sideEffects: ['the motor’s recommended ratio; the joint gets faster'] }))).toMatch(/^The joint gets faster \(/);
    expect(fixCosts(f({ sideEffects: ['past the motor’s recommended 18:1 so the motor keeps 18% torque margin; the joint gets slower'] })))
      .toMatch(/^The joint gets slower \(a little past the 18:1 recommended for the motor, which leaves 18% torque to spare\)\.$/);
    expect(fixCosts(f({ sideEffects: ['the motor’s recommended 11:1 is harder on this gearbox; the joint gets faster', 'e 1.6 → 1.8 mm to keep K1'] })))
      .toBe('The joint gets faster (the 11:1 recommended for the motor would be harder on this gearbox) and the eccentricity goes from 1.6 mm to 1.8 mm, which keeps the lobe shape (K1).');
    expect(fixCosts(f({ sideEffects: ['housing OD 98 → 106 mm', '+42 g disc mass', 'now limited by ring contact, life (84%)'] })))
      .toBe('The housing goes from 98 mm to 106 mm across and the disc mass goes up by 42 g.');
    expect(fixCosts(f({ sideEffects: ['tolerance Kc 2.00 → 1.62 (p95)', 'DXF pin holes + 0.01 mm: ream them to size'] })))
      .toBe('The load concentration Kc goes from 2.00 to 1.62 and the DXF pin holes are only 0.01 mm larger than the pins, so ream them to size.');
  });
});

describe('what the pin drawing holds', () => {
  it('names and counts the pins this gearbox really has', () => {
    const p = presetInputs('J2');
    const of = (construction: GearboxInputs['outerPin']['construction'], inner: GearboxInputs['innerPin']['construction'] = 'standoff') =>
      pinSections({ ...p, outerPin: { ...p.outerPin, construction }, innerPin: { ...p.innerPin, construction: inner } });
    expect(of('boltBushing')).toBe('18 bushings, 18 bolts and 6 inner standoffs');
    expect(of('solid', 'solid')).toBe('18 outer pins and 6 inner pins');
    expect(of('shoulderBolt')).toBe('18 shoulder bolts and 6 inner standoffs');
    expect(of('standoff')).toBe('18 outer standoffs and 6 inner standoffs');
    expect(of('integral')).toBe('6 inner standoffs'); // the ring teeth are part of the housing
  });
});

describe('how a joint’s torque adds up', () => {
  function loads(index: number, edit?: (s: Session) => void): string {
    const s = defaultSession();
    edit?.(s);
    g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(s) : null), setItem: () => {}, removeItem: () => {} } };
    return text(renderToStaticMarkup(createElement(StoreProvider, null, createElement(JointArmLoads, { index }))));
  }
  it('says where the design torque comes from: the service factor, the minimum of the arm, or the user', () => {
    expect(loads(1)).toMatch(/Design torque \(T_des\) [\d.]+ N·m 1\.5 × for safety/);
    expect(loads(3)).toMatch(/Design torque \(T_des\) 1\.00 N·m the minimum set for the arm/);
    // the minimum is for gearboxes: the servo needs the service factor only
    expect(loads(4)).toMatch(/Peak torque \(T_des\) 0\.48 N·m 1\.5 × for safety/);
    expect(loads(1, (s) => { s.arm.joints[1].override = { Treq: null, Tdes: 12 }; })).toMatch(/Design torque \(T_des\) 12\.00 N·m typed by you under Joint & link/);
    const both = loads(1, (s) => { s.arm.joints[1].override = { Treq: 7, Tdes: null }; });
    expect(both).toMatch(/Together [\d.]+ N·m not used: you typed the working torque/);
    expect(both).toMatch(/Design torque \(T_des\) 10\.50 N·m 1\.5 × for safety/);
  });
});
