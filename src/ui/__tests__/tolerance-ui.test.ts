// Tolerances & backlash in the workbench (CLAUDE.md Addition 13): the section, its results view, the Arm item's tip slop
// card, the DXF clearances that mirror the gearbox inputs, and moving the old stored DXF clearances into the inputs.
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeTolerance, armTipLevers, checkGearbox, fitClearances, processSpec, setToleranceKc, clearToleranceKc, withTolerance, type GearboxInputs, type ToleranceResult,
} from '../../calc';
import { buildParts } from '../../export/parts';
import { DXF_OPTIONS_KEY, STORAGE_KEY, TOLERANCE_MIGRATED_KEY, defaultSession, loadSession, migrateDxfTolerance, type Session } from '../session';
import { StoreProvider } from '../store';
import { ToleranceView, armSlopOf, armSlopText } from '../screens/TolerancePanel';
import { ARM_SECTIONS, CUSTOM_SECTIONS, CYCLOIDAL_SECTIONS, inMore } from '../workbench/wbState';
import { ArmScreen, GearboxScreen } from './workbenchScreens';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; clearToleranceKc(); });

function install(store: Record<string, string>) {
  g.window = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } } };
}
function render(session: Session, Screen: ComponentType): string {
  install({ [STORAGE_KEY]: JSON.stringify(session) });
  return renderToStaticMarkup(createElement(StoreProvider, null, createElement(Screen)));
}

describe('section placement', () => {
  it('is one of the extra tools of a joint, before Disc & charts, and of Custom; the Arm item gets Tip slop', () => {
    for (const list of [CYCLOIDAL_SECTIONS, CUSTOM_SECTIONS]) {
      expect(list.indexOf('tolerance')).toBeGreaterThan(list.indexOf('advisor'));
      expect(list.indexOf('disc')).toBe(list.indexOf('tolerance') + 1);
      expect(inMore('tolerance', list)).toBe(true);
    }
    expect(ARM_SECTIONS).toContain('armSlop');
  });

  it('renders the inputs (process, reamed toggle, every field) in the J2 inspector', () => {
    const html = render(defaultSession(), GearboxScreen);
    for (const t of ['Tolerances &amp; backlash', 'Machining process', 'CNC mill', 'Fit the clearances so that', 'No build binds', 'Reamed or dowel-fit pin holes', 'Profile clearance', 'Inner hole clearance',
      'Bushing play', 'Bolt hole play', 'Bearing clearance', 'Profile error', 'Pin position', 'Pin diameter', 'Eccentricity error',
      'Inner hole position', 'Inner pin diameter', 'Use tolerance Kc in the checks', 'Random builds']) {
      expect(html, t).toContain(t);
    }
  });

  it('the Arm item lists the tip slop card', () => {
    const html = render(defaultSession(), ArmScreen);
    expect(html).toContain('Tip slop');
    expect(html).toContain('Whole arm, at most');
    expect(html).toContain('Whole arm, likely');
    expect(html).not.toMatch(/All 0 gearboxes/); // no total before the simulation has a value
  });

  it('the tip slop of the arm is a total only once every gearbox is worked out, not a sum that grows', () => {
    const { arm } = defaultSession();
    const res = (p95: number, x: Partial<ToleranceResult> = {}) =>
      ({ valid: true, statsShown: true, backlash: { mc: { p95 } }, stiffness: { twistReq: 0 }, ...x }) as unknown as ToleranceResult;
    const len = (mm: number) => `${mm.toFixed(1)} mm`;
    const of = (all: Record<string, ToleranceResult | null>) => armSlopText(armSlopOf(arm, all), len);
    expect(of({})).toBe('Working…');
    expect(of({ J2: res(0.017) })).toBe('Working…');
    expect(of({ J1: res(0.01), J2: res(0.01), J3: res(0.01), J4: null })).toBe('Working…');
    const levers = armTipLevers(arm);
    const sum = 0.01 * (levers[0] + levers[1] + levers[2] + levers[3]);
    expect(of({ J1: res(0.01), J2: res(0.01), J3: res(0.01), J4: res(0.01) })).toBe(`Up to ${len(sum)}`); // J5 is a servo
    // a gearbox without a usable result is named as missing from the total
    expect(of({ J1: res(0.01), J2: res(0.01), J3: res(0.01), J4: res(NaN) })).toBe(`Up to ${len(sum - 0.01 * levers[3])}, 3 of 4 joints`);
    const bad = res(NaN, { valid: false });
    expect(of({ J1: bad, J2: bad, J3: bad, J4: bad })).toBe('Check the gearboxes');
    expect(armSlopText(armSlopOf({ ...arm, joints: arm.joints.filter((j) => j.drive === 'servo') }, {}), len)).toBe('No gearboxes');
  });
});

describe('results view', () => {
  function view(inputs: GearboxInputs, slot = 'J2', index = 1): string {
    const s = defaultSession();
    s.gearboxes[slot] = inputs;
    install({ [STORAGE_KEY]: JSON.stringify(s) });
    const res = analyzeTolerance(inputs, { trials: 60, sensitivityTrials: 20 });
    const tol = { result: res, shown: res, pending: false, progress: null };
    return renderToStaticMarkup(createElement(StoreProvider, null,
      createElement(ToleranceView, { slot, eff: inputs, result: checkGearbox(inputs), index, tol })));
  }

  it('flags binding with one-click clearances, shows backlash, Kc, stiffness and the tip', () => {
    const s = defaultSession();
    // the preset itself is fitted: no binding
    expect(view(withTolerance(s.gearboxes.J2, processSpec('waterjet')))).toContain('Always turns freely');
    // a little too small: the worst stack binds (few builds do), with the one-click clearances
    const html = view(withTolerance(s.gearboxes.J2, { ...processSpec('mill'), profileClearance: 0.15, innerHoleClearance: 0.065 }));
    expect(html).toContain('The disc and the inner pins can bind');
    expect(html).toContain('Set the profile clearance to 0.155 mm');
    expect(html).toContain('Set the inner hole clearance to 0.070 mm');
    expect(html).toContain('Custom (edited values)');
    expect(html).toContain('use the fitted clearances');
    for (const t of ['Backlash at the output', 'free play', 'Perfect parts', 'Most builds', 'Typical build', 'Worst case', 'arcminutes', '60′ is one degree', 'before run-in', 'Kc for strength', 'Kc for life',
      'Torsional stiffness', 'Twist at the working torque', 'Tool tip slop', 'Which errors matter most',
      // the hole play scatters the pins both ways; the backlash sensitivity is a share of the worst case, not a variance
      'Play and hole fit', 'scatters the pin positions both ways', 'Share of the worst-case backlash', 'Kc variance']) {
      expect(html, t).toContain(t);
    }
    expect(html).toContain('The checks use the Kc you typed');
  });

  it('most builds bind: no statistics, the binding share up front, and the fix', () => {
    const s = defaultSession();
    const html = view(withTolerance(s.gearboxes.J2, { ...processSpec('waterjet'), profileClearance: 0.05, innerHoleClearance: 0.05 }));
    expect(html).toMatch(/\d+% of the random builds bind/);
    expect(html).toContain('Most builds bind: raise the clearance');
    expect(html).not.toContain('95 of 100 have less'); // no "Most builds" row without statistics
    expect(html).toContain('Set the profile clearance to 0.335 mm');
  });

  it('statistical fit: the mode control, both fitted values, and the assembly note', () => {
    const s = defaultSession();
    const spec = fitClearances(s.gearboxes.J2, processSpec('mill', { keep: { fitMode: 'statistical', bindTarget: 0.01 } }));
    const html = view(withTolerance(s.gearboxes.J2, spec));
    expect(html).toContain('Fit the clearances so that');
    expect(html).toContain('No build binds');
    expect(html).toContain('At most 1% bind');
    expect(html).toContain('Accepted binding');
    expect(html).toMatch(/Around the disc \(profile\): 0\.155 mm covers the worst case, 0\.\d{3} mm covers all but 1% of builds/);
    expect(html).toMatch(/of builds may bind at assembly/);
    expect(html).toContain('swap a part or lap the disc');
    expect(html).toMatch(/selected="">CNC mill/);
  });

  it('says which Kc the checks use', () => {
    const s = defaultSession();
    const inp: GearboxInputs = { ...withTolerance(s.gearboxes.J2, processSpec('mill')), useToleranceKc: true };
    expect(view(inp)).toContain('until the simulation has a value');
    setToleranceKc(inp, { Kc: 4.25, KcLife: 3.5 });
    const html = view(inp);
    expect(html).toContain('The checks use the tolerance Kc 4.25 and Kc life 3.50 (most builds)');
    expect(html).not.toContain('can bind on the outer pins');
  });
});

describe('DXF clearances are gearbox inputs', () => {
  it('the DXF panel shows the gearbox values (profile, inner hole, 2 x hole play)', () => {
    const s = defaultSession();
    s.gearboxes.J2 = withTolerance(s.gearboxes.J2, { profileClearance: 0.065, innerHoleClearance: 0.07, holePlay: 0.005 });
    const html = render(s, GearboxScreen);
    expect(html).toContain('value="0.065"');
    expect(html).toContain('value="0.07"');
    expect(html).toContain('value="0.01"');
    expect(html).toContain('Disc bore clearance');
    // the bushing bore: 2 x the bushing play (0.025 mm radial) on a bolt + bushing gearbox
    expect(html).toContain('Bushing bore clearance');
    expect(html).toContain('value="0.05"');
    const r = buildParts(s.gearboxes.J2, {}, 'J2');
    expect(r.info!.profileOffset).toBeCloseTo(s.gearboxes.J2.rr + 0.065, 12);
  });

  it('an unusable clearance refuses the export: the reason shows and every download is disabled', () => {
    const s = defaultSession();
    s.gearboxes.J2 = withTolerance(s.gearboxes.J2, { profileClearance: -0.1 });
    const html = render(s, GearboxScreen);
    expect(html).toContain('Nothing to export yet');
    expect(html).toContain('The profile clearance cannot be negative, under Tolerances &amp; backlash.');
    const buttons = html.match(/<button[^>]*aria-label="Download [^"]*"[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(4);
    for (const b of buttons) expect(b).toContain('disabled');
  });

  it('old stored DXF clearances move into every gearbox without a spec, once', () => {
    const s = defaultSession();
    s.gearboxes.J3 = withTolerance(s.gearboxes.J3, { profileClearance: 0.2 });
    const dxf = { units: 'mm', profileClearance: 0.08, pinHoleClearance: 0.3, discHoleClearance: 0.02, pointsPerLobe: 120 };
    const m = migrateDxfTolerance(s, dxf);
    expect(m.gearboxes.J2.tolerance).toMatchObject({ profileClearance: 0.08, holePlay: 0.15, innerHoleClearance: 0.02, profileError: 0.02 });
    expect(m.gearboxes.J3.tolerance!.profileClearance).toBe(0.2); // had a spec: untouched
    expect(migrateDxfTolerance(s, null)).toBe(s);
    // through loadSession: the drawing of an old session stays the same
    const old = defaultSession();
    const store: Record<string, string> = { [STORAGE_KEY]: JSON.stringify(old), [DXF_OPTIONS_KEY]: JSON.stringify(dxf) };
    install(store);
    const loaded = loadSession();
    expect(loaded.gearboxes.J2.tolerance!.profileClearance).toBe(0.08);
    expect(store[TOLERANCE_MIGRATED_KEY]).toBe('1');
    expect(buildParts(loaded.gearboxes.J2, {}, 'J2').info!.profileOffset).toBeCloseTo(old.gearboxes.J2.rr + 0.08, 12);
    // a second load does not migrate again (a new gearbox keeps the default spec)
    store[STORAGE_KEY] = JSON.stringify(old);
    expect(loadSession().gearboxes.J2.tolerance).toBeUndefined();
  });
});
