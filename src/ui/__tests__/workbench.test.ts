// Workbench layout (CLAUDE.md Addition 10): its display-only session state and the migration from the old 01-04 step,
// the URL hash, the joint statuses, the section summaries and what each kind of selection shows.
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { presetInputs } from '../../calc';
import { addJoint } from '../armEdit';
import { computeArmResult, defaultSession, exportSession, importSession, normalizeSession, reconcileSession, STORAGE_KEY, type Session } from '../session';
import { sessionReducer, StoreProvider } from '../store';
import { IMPERIAL } from '../units';
import { Inspector } from '../workbench/Inspector';
import { EAGER_BODIES } from '../workbench/eager';
import { Rail, JointStrip } from '../workbench/Rail';
import { gearboxStatus, jointStatus, plainMotor, plainStatus, type JointStatus } from '../workbench/status';
import {
  defaultWorkbench, formatHash, normalizeWorkbench, parseHash, workbenchFromStep, INSP_MAX, INSP_MIN,
} from '../workbench/wbState';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
function render(session: Session, el: () => ReturnType<typeof h>): string {
  g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(session) : null), setItem: () => {}, removeItem: () => {} } };
  const C = () => el();
  return renderToStaticMarkup(h(StoreProvider, null, h(C)));
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('workbench session state', () => {
  it('defaults: J2 selected, 3D stage, a joint opens as its status card over closed sections, 420 px inspector, drawer closed', () => {
    const s = defaultSession();
    expect(s.wb).toEqual(defaultWorkbench());
    expect(s.wb).toMatchObject({ sel: 'J2', stage: '3d', inspW: 420, drawer: false, railCollapsed: false, more: false, formulas: false, backTo: null });
    expect(s.wb.open).toEqual({ armSettings: true });
    expect('step' in s).toBe(false);
  });

  it('old sessions with a step land on the place that now holds that page', () => {
    const old = (step: number, selected = 'J3') => {
      const raw = JSON.parse(JSON.stringify(defaultSession())) as Record<string, unknown>;
      delete raw.wb;
      return normalizeSession({ ...raw, step, selected });
    };
    expect(old(1).wb).toMatchObject({ sel: 'arm', stage: '3d' });
    expect(old(2).wb).toMatchObject({ sel: 'J3', stage: '3d', open: { design: true, checks: true } });
    expect(old(3).wb).toMatchObject({ sel: 'J3', open: { advisor: true } });
    expect(old(4).wb).toMatchObject({ sel: 'J3', stage: 'summary' });
    expect(old(2, 'custom').wb.sel).toBe('custom');
    expect(workbenchFromStep('x', 'J1').sel).toBe('J1');
  });

  it('garbage is cleaned; the width is clamped; a selection the arm no longer has falls back to the Arm item', () => {
    const w = normalizeWorkbench({ sel: 7, stage: 'nope', open: { checks: 'yes', advisor: true, bogus: true }, inspW: 5000, railCollapsed: 1, drawer: true, mobile: 'x' });
    expect(w.sel).toBe('J2');
    expect(w.stage).toBe('3d');
    expect(w.open).toEqual({ advisor: true });
    expect(w.inspW).toBe(INSP_MAX);
    expect(normalizeWorkbench({ inspW: 10 }).inspW).toBe(INSP_MIN);
    expect(w.drawer).toBe(true);
    expect(w.railCollapsed).toBe(false);
    expect(normalizeWorkbench({ more: 'yes', formulas: 1, backTo: 'summary' })).toMatchObject({ more: false, formulas: false, backTo: null });
    expect(normalizeWorkbench({ more: true, formulas: true, backTo: 'schematic' })).toMatchObject({ more: true, formulas: true, backTo: 'schematic' });
    const s = defaultSession();
    expect(reconcileSession({ ...s, wb: { ...s.wb, sel: 'J9' } }).wb.sel).toBe('arm');
    expect(reconcileSession({ ...s, wb: { ...s.wb, sel: 'J5' } }).wb.sel).toBe('J5'); // a servo joint can be selected
    expect(reconcileSession({ ...s, wb: { ...s.wb, sel: 'custom' } }).wb.sel).toBe('custom');
  });

  it('a session saved before the More tools group unfolds it when one of its sections was open', () => {
    expect(normalizeWorkbench({ open: { solver: true } }).more).toBe(true);
    expect(normalizeWorkbench({ open: { checks: true, solver: false } }).more).toBe(false);
    expect(normalizeWorkbench({ open: { solver: true }, more: false }).more).toBe(false); // the user folded it again
  });

  it('is display only: never exported, and an import keeps the current layout', () => {
    const mine = defaultSession();
    mine.wb = { ...mine.wb, sel: 'J4', stage: 'schematic', inspW: 600, open: { solver: true } };
    expect(exportSession(mine)).not.toContain('"wb"');
    expect(exportSession(mine)).not.toContain('"step"');
    const file = JSON.parse(exportSession(defaultSession()));
    file.step = 3; // an old export that still carries a step does not move the layout
    const imp = importSession(JSON.stringify(file), mine);
    expect(imp.ok && imp.session.wb).toEqual(mine.wb);
  });
});

describe('workbench actions', () => {
  it('opening a specialist section unfolds the More tools group; closing it leaves the group as it is', () => {
    let s = defaultSession();
    s = sessionReducer(s, { type: 'wbOpen', id: 'checks', open: true });
    expect(s.wb.more).toBe(false);
    s = sessionReducer(s, { type: 'wbOpen', id: 'tolerance', open: true });
    expect(s.wb).toMatchObject({ more: true, open: { checks: true, tolerance: true } });
    s = sessionReducer(s, { type: 'wbOpen', id: 'tolerance', open: false });
    expect(s.wb.more).toBe(true);
    expect(sessionReducer(s, { type: 'wbOpen', id: 'tolerance', open: false })).toBe(s); // nothing to change, no re-render
  });

  it('the Custom gearbox shows its disc, and going back to a joint brings back the arm view', () => {
    let s = sessionReducer(defaultSession(), { type: 'wbSelect', sel: 'custom' });
    expect(s.wb).toMatchObject({ sel: 'custom', stage: 'disc', backTo: '3d' });
    s = sessionReducer(s, { type: 'wbSelect', sel: 'J3' });
    expect(s.wb).toMatchObject({ sel: 'J3', stage: '3d', backTo: null });
    // the same from the schematic
    s = sessionReducer(s, { type: 'wb', patch: { stage: 'schematic' } });
    s = sessionReducer(sessionReducer(s, { type: 'wbSelect', sel: 'custom' }), { type: 'wbSelect', sel: 'arm' });
    expect(s.wb).toMatchObject({ sel: 'arm', stage: 'schematic', backTo: null });
  });

  it('a view the user picks is kept: Custom leaves the summary alone, and a picked disc stays when a joint is selected', () => {
    const sum = sessionReducer(defaultSession(), { type: 'wb', patch: { stage: 'summary' } });
    expect(sessionReducer(sum, { type: 'wbSelect', sel: 'custom' }).wb).toMatchObject({ stage: 'summary', backTo: null });
    let s = sessionReducer(defaultSession(), { type: 'wbSelect', sel: 'custom' });
    s = sessionReducer(s, { type: 'wb', patch: { stage: 'schematic' } });
    s = sessionReducer(s, { type: 'wb', patch: { stage: 'disc' } });
    expect(sessionReducer(s, { type: 'wbSelect', sel: 'J1' }).wb).toMatchObject({ sel: 'J1', stage: 'disc', backTo: null });
  });

  it('a hint is remembered as seen, and the start guide can be asked to show again', () => {
    let s = sessionReducer(defaultSession(), { type: 'hint', key: 'arm3d' });
    expect(s.hintsSeen).toEqual({ arm3d: true });
    expect(sessionReducer(s, { type: 'hint', key: 'arm3d' })).toBe(s);
    s = sessionReducer(s, { type: 'hint', key: 'arm3d', seen: false });
    expect(s.hintsSeen).toEqual({});
    expect(sessionReducer(s, { type: 'hint', key: 'arm3d', seen: false })).toBe(s);
  });
});

describe('URL hash', () => {
  it('round-trips selections and sections', () => {
    expect(formatHash('J2')).toBe('#/joint/J2');
    expect(formatHash('J2', 'advisor')).toBe('#/joint/J2/advisor');
    expect(formatHash('arm', 'checks')).toBe('#/arm');
    expect(formatHash('custom', 'dxf')).toBe('#/custom/dxf');
    expect(parseHash('#/joint/J2/advisor')).toEqual({ sel: 'J2', section: 'advisor' });
    expect(parseHash('#/joint/J7')).toEqual({ sel: 'J7', section: undefined });
    expect(parseHash('#/custom/solver')).toEqual({ sel: 'custom', section: 'solver' });
    expect(parseHash('#/arm')).toEqual({ sel: 'arm' });
    expect(parseHash('#/summary')).toEqual({ stage: 'summary' });
    expect(parseHash('#/joint/J2/bogus')).toEqual({ sel: 'J2', section: undefined });
    expect(parseHash('')).toBeNull();
    expect(parseHash('#assumptions')).toBeNull();
  });
});

describe('joint status dots', () => {
  it('gearbox verdict per cycloidal joint, the servo check, and a motor warning when it is worse', () => {
    const s = defaultSession();
    const arm = computeArmResult(s.arm);
    const st = s.arm.joints.map((j, i) => jointStatus(s, arm, j, i));
    expect(st.map((x) => x.kind)).toEqual(['ok', 'marginal', 'marginal', 'ok', 'neutral']);
    expect(st[1].text).toMatch(/^J2 shoulder pitch: gearbox near its limit, ring contact fatigue at 9\d%$/);
    expect(st[4].text).toBe('J5 wrist pitch: servo, no ratings entered (needs 0.48 N·m peak)');
    expect(st[4].word).toBe('NO SERVO DATA');
    // a NEMA 17 on J2 at 17:1 falls short: the motor is worse than the gearbox verdict
    const m = defaultSession();
    m.arm.joints[1].motor = { name: 'NEMA 17 (typical)', Tpeak_Nm: 0.45, Tcont_Nm: null, maxSpeed_rpm: 1000, requiredSpeed_degps: null, efficiency: 0.85 };
    const s2 = jointStatus(m, computeArmResult(m.arm), m.arm.joints[1], 1);
    expect(s2.kind).toBe('fail');
    expect(s2.word).toBe('TOO WEAK');
    expect(plainStatus(s2)).toBe('Motor too weak');
    expect(s2.text).toMatch(/gearbox near its limit, .* at 9\d%\. Motor too weak$/); // the tooltip still says how the gearbox does
    // a servo with enough torque
    m.arm.joints[4].motor = { Tpeak_Nm: 2, Tcont_Nm: 1, maxSpeed_rpm: null, requiredSpeed_degps: null, efficiency: 0.85 };
    expect(jointStatus(m, computeArmResult(m.arm), m.arm.joints[4], 4).word).toBe('SERVO OK');
    // invalid gearbox inputs
    const bad = defaultSession();
    bad.useArmLoads.J3 = false;
    bad.gearboxes.J3 = { ...presetInputs('J3'), Zp: 3 };
    expect(jointStatus(bad, computeArmResult(bad.arm), bad.arm.joints[2], 2)).toMatchObject({ kind: 'fail', word: 'INVALID' });
  });

  it('one vocabulary in plain words for every status', () => {
    const st = (word: string, x: Partial<JointStatus> = {}): JointStatus => ({ kind: 'neutral', word, text: '', ...x });
    expect(plainStatus(undefined)).toBe('Checking…');
    expect(plainStatus(gearboxStatus('pass', 0.6, 'ring contact fatigue'))).toBe('OK 60%');
    expect(plainStatus(gearboxStatus('marginal', 0.953, null))).toBe('Near limit 95%');
    expect(plainStatus(gearboxStatus('fail', 1.36, null))).toBe('Over limit 136%');
    expect(plainStatus(gearboxStatus('fail', 1.0004, null))).toBe('Over limit 100.1%'); // never reads as inside its limit
    expect(plainStatus(gearboxStatus('invalid', NaN, null))).toBe('Check the inputs');
    expect(gearboxStatus('fail', 1.36, 'ring contact fatigue').text).toBe('over its limit, ring contact fatigue at 136%');
    for (const [word, plain] of [['SERVO OK', 'OK'], ['SERVO TOO SMALL', 'Too weak'], ['SERVO TOO SLOW', 'Too slow'], ['NO SERVO DATA', 'No ratings yet'], ['INCOMPLETE', 'Needs its torque'],
      ['CHECK INPUT', 'Check its values'], ['ARM INPUT', 'Not checked yet']]) expect(plainStatus(st(word)), word).toBe(plain);
    for (const [word, plain] of [['MOTOR OK', 'Motor OK'], ['TOO WEAK', 'Motor too weak'], ['TOO SLOW', 'Motor too slow'], ['LIMIT CURRENT', 'Limit the motor'], ['INCOMPLETE', 'Motor torque missing']]) {
      expect(plainMotor(word), word).toBe(plain);
      expect(plainStatus(st(word, { fromMotor: true })), word).toBe(plain);
    }
  });

  it('the rail: Arm, one row per joint with motion, drive tag and its status in words, the selected row marked, then Summary and Custom', () => {
    const html = render(defaultSession(), () => h(Rail));
    const t = text(html);
    expect(t).toContain('Arm');
    for (const n of ['J1', 'J2', 'J3', 'J4', 'J5']) expect(t).toContain(n);
    // the status is spelled out under each name (never colour alone), with the gearbox utilization
    expect(html.match(/class="rail-st st-/g)).toHaveLength(5);
    expect(t).toMatch(/shoulder pitch\s*Near limit 9\d%\s*gearbox/);
    expect(t).toMatch(/wrist pitch\s*No ratings yet\s*servo/);
    // a screen reader hears the same words
    expect(html).toMatch(/aria-current="true"[^>]*aria-label="J2 shoulder pitch, pitch joint, gearbox, Near limit 9\d%"/);
    expect(html).toContain('aria-label="J5 wrist pitch, pitch joint, servo, No ratings yet"');
    expect(html).toMatch(/title="J2 shoulder pitch: gearbox near its limit/);
    expect(t).toContain('+ Add joint');
    expect(t).toContain('Summary');
    expect(t).toContain('Custom gearbox');
    expect(html).toContain('aria-label="Actions for J2"');
  });

  it('the narrow strip lists the same joints with a status sign each', () => {
    const html = render(defaultSession(), () => h(JointStrip));
    expect(html.match(/class="strip-chip/g)?.length).toBe(1 + 5 + 1 + 1);
    expect(html.match(/class="st-badge st-/g)).toHaveLength(5);
  });
});

describe('inspector', () => {
  const insp = (s: Session) => render(s, () => h(Inspector, { bodies: EAGER_BODIES }));

  it('default J2: name, status in words, the answer card, chips, and closed sections that say what they are for and their value', () => {
    const html = insp(defaultSession());
    const t = text(html);
    expect(html).toMatch(/<input[^>]*value="shoulder pitch"/);
    expect(html).toMatch(/<input[^>]*aria-label="Name of J2"/);
    expect(t).toContain('Pitch joint: it swings up and down, driven by a cycloidal gearbox.');
    // is it strong enough, what limits it, and what to do about it
    expect(t).toMatch(/Works, but near its limit The weakest point is ring contact fatigue, at 9\d% of its limit\./);
    expect(t).toContain('Design it for me');
    expect(t).toMatch(/Near limit 9\d% Joint Loads Design Checks Advisor More…/);
    expect(t).toMatch(/Joint & link Its mass, link length and type 700 g, 230 mm link/);
    expect(t).toMatch(/Loads The torque this gearbox must carry 8\.81 N·m/);
    expect(t).toMatch(/Gearbox design Size, pins, discs and materials 17:1, 85 mm, 2 discs/);
    expect(t).toMatch(/Checks Is every part strong enough\? Near limit 9\d%/);
    expect(t).toMatch(/Design Advisor Finds the smallest gearbox that passes Not run yet/);
    // the specialist tools sit in one group that names them
    expect(t).toMatch(/More tools Motor & ratio, Tolerances & backlash, Disc & charts, Min-size solver, Export DXF/);
    // nothing is open, so there are no fields, check rows or run buttons yet
    for (const x of ['Pin circle diameter', 'Ring contact strength', 'Run advisor']) expect(t).not.toContain(x);
    expect(html).not.toMatch(/insp-sec-toggle" aria-expanded="true"/);
  });

  it('open sections show their content, and the unfolded More tools group lists every other section with its value', () => {
    const s = defaultSession();
    s.wb = { ...s.wb, open: { design: true, checks: true }, more: true };
    const html = insp(s);
    const t = text(html);
    expect(t).toContain('Pin circle diameter');
    expect(t).toContain('Ring contact strength');
    expect(html.match(/insp-sec-toggle" aria-expanded="true"/g)).toHaveLength(2);
    expect(t).toMatch(/Joint Loads Design Checks Advisor Motor Tolerances Disc Solver DXF/);
    expect(t).toMatch(/Motor & ratio The gear ratio your motor needs No motor yet/);
    expect(t).toContain('Tolerances & backlash The play your machining leaves');
    expect(t).toMatch(/Disc & charts Watch the disc turn \d+ of 18 pins loaded/);
    expect(t).toMatch(/Min-size solver The smallest pin circle that holds Not run yet/);
    expect(t).toMatch(/Export DXF Files to cut the parts In mm/);
  });

  it('summaries follow the units', () => {
    const s = defaultSession();
    s.units = { ...IMPERIAL };
    s.wb = { ...s.wb, open: {}, more: true };
    const t = text(insp(s));
    expect(t).toMatch(/Joint & link Its mass, link length and type 24\.7 oz, 9\.055 in link/);
    expect(t).toMatch(/Gearbox design Size, pins, discs and materials 17:1, 3\.346 in, 2 discs/);
    expect(t).toMatch(/Checks Is every part strong enough\? Near limit 9\d%/);
    expect(t).toMatch(/Loads The torque this gearbox must carry 77\.\d\d lbf·in/);
    expect(t).toMatch(/Export DXF Files to cut the parts In inches/);
  });

  it('a servo joint shows its three sections in servo words; Custom shows the gearbox sections only; the Arm item its settings', () => {
    const s = defaultSession();
    s.wb = { ...s.wb, sel: 'J5', open: { loads: true } };
    const servo = text(insp(s));
    for (const x of ['Joint & link', 'Servo ratings', 'Loads', 'A direct-drive servo has no gearbox', 'Peak torque (T_des)', 'Add its ratings to check it', "Enter the servo’s ratings"]) expect(servo).toContain(x);
    for (const x of ['Gearbox design', 'Checks', 'Design Advisor', 'Export DXF', 'More tools']) expect(servo).not.toContain(x);
    s.wb = { ...s.wb, sel: 'custom', open: { design: true }, more: true };
    const custom = text(insp(s));
    expect(custom).toContain('Custom gearbox');
    for (const x of ['Gearbox design', 'Checks', 'Disc & charts', 'Min-size solver', 'Design Advisor', 'Export DXF']) expect(custom).toContain(x);
    expect(custom).not.toContain('Joint & link');
    expect(custom).toContain('Working torque'); // Custom types its torques in Gearbox design
    s.wb = { ...s.wb, sel: 'arm', open: { armSettings: true, armTorques: true } };
    const arm = text(insp(s));
    for (const x of ['Payload at tool tip', 'Service factor', '5 degrees of freedom', 'Total arm mass', 'The torque each joint must carry', '+ Add joint']) expect(arm).toContain(x);
    expect(arm).toMatch(/Some joints are near their limits 2 OK, 2 near their limit\. J2 shoulder pitch \(near limit 9\d%\) J3 elbow pitch \(near limit 9\d%\)/);
  });

  it('a joint added at the tip can be selected and shows its own sections', () => {
    let s = defaultSession();
    s = reconcileSession({ ...s, arm: addJoint(s.arm, 'pitch') });
    s.wb = { ...s.wb, sel: 'J6', open: { design: true } };
    const t = text(insp(s));
    expect(t).toContain('Started from a preset');
  });
});

// ---------------------------------------------------------------------------
// Review fixes: status never colour alone (strip, collapsed rail), FIX on the name line, inspector resilience
// ---------------------------------------------------------------------------
import { sectionSummary } from '../workbench/sections';
import { makeU } from '../units';

describe('joint status is never colour alone', () => {
  it('the narrow strip has a different sign per status, and says it in words to a screen reader', () => {
    const html = render(defaultSession(), () => h(JointStrip));
    expect(text(html)).toMatch(/J1 ✓ J2 ! J3 ! J4 ✓ J5 –/);
    expect(html).toMatch(/aria-label="J2 shoulder pitch, Near limit 9\d%"/);
    expect(html).toContain('aria-label="J5 wrist pitch, No ratings yet"');
  });

  it('the collapsed rail shows the same signs, a cross for a gearbox that fails', () => {
    const s = defaultSession();
    s.gearboxes.J3 = { ...s.gearboxes.J3, L: 1 };
    s.wb = { ...s.wb, railCollapsed: true };
    const html = render(s, () => h(Rail));
    expect(html.match(/class="st-badge st-/g)).toHaveLength(5);
    expect(text(html)).toMatch(/J1 ✓ J2 ! J3 ✕ J4 ✓ J5 –/);
    expect(html).toMatch(/aria-label="J3 elbow pitch, pitch joint, gearbox, Over limit \d+%"/);
  });

  it('expanded rows keep the name (and the FIX mark) on the first line and the drive and status words on the second', () => {
    const html = render(defaultSession(), () => h(Rail));
    expect(html).toMatch(/<span class="rail-line1"><span class="rail-name">shoulder pitch<\/span>/);
    expect(html).not.toMatch(/class="rail-meta">[^]*?rail-fixmark[^]*?<\/span><\/span><\/button>/);
  });
});

describe('the inspector copes with odd joint ids and broken summaries', () => {
  it('a saved session with a joint whose id is an Object.prototype name loads, and every joint renders its inspector', () => {
    const s = defaultSession();
    const joints = s.arm.joints.map((j) => (j.id === 'J2' ? { ...j, id: 'constructor' } : j));
    const t0 = reconcileSession({ ...s, arm: { ...s.arm, joints }, wb: { ...s.wb, sel: 'constructor', open: { design: true } } });
    // the store loads it through normalizeSession (the arm normalizer may give the joint a new id)
    const loaded = normalizeSession(JSON.parse(JSON.stringify(t0)));
    for (const j of loaded.arm.joints) {
      const html = render(t0, () => h(Inspector, { bodies: EAGER_BODIES, sel: j.id }));
      if (j.drive === 'cycloidal') expect(text(html), j.id).toContain('Pin circle diameter');
    }
  });

  it('a summary that cannot be worked out reads as a dash instead of throwing', () => {
    const s = defaultSession();
    const x = { state: s, arm: computeArmResult(s.arm), u: makeU(s.units), advisorRun: { status: 'idle' as const, slot: null, progress: null, result: null, key: '', usedTarget: 0.85 }, solverMemo: {}, discDeg: 0 };
    const broken = { sel: 'J2', joint: s.arm.joints[1], index: 1, slot: 'J2', sm: {} as never };
    expect(() => sectionSummary('checks', broken, x)).not.toThrow();
    expect(sectionSummary('checks', broken, x)).toBe('—');
    // an id-keyed lookup with a prototype name reads nothing
    const odd = { sel: 'constructor', joint: null, index: -1, slot: 'constructor', sm: { eff: s.gearboxes.J2 } as never };
    expect(sectionSummary('solver', odd, x)).toBe('Not run yet');
  });
});
