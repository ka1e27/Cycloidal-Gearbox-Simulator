// Undo and redo of the design (src/ui/history.ts, wired up in store.tsx): one step per change, the view stays out of it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GearboxInputs } from '../../calc';
import { addJoint, moveJoint, patchJoint, removeJoint } from '../armEdit';
import { Header, undoKey } from '../components/Header';
import { toastTime } from '../components/Toasts';
import { JOIN_MS, MAX_STEPS, changes, describeStep, designOf, nextStep, startTimeline, type Timeline } from '../history';
import { CUSTOM, defaultSession } from '../session';
import { StoreProvider, timelineReducer } from '../store';

type Act = Extract<Parameters<typeof timelineReducer>[1], { type: 'do' }>['action'];
const start = () => startTimeline(defaultSession());
/** Runs actions one after another, `gap` ms apart */
const run = (t: Timeline, acts: Act[], gap = 10_000, at = 1000): Timeline => acts.reduce((x, action, i) => timelineReducer(x, { type: 'do', action, at: at + i * gap }), t);
const undo = (t: Timeline) => timelineReducer(t, { type: 'undo', dxf: undefined });
const redo = (t: Timeline) => timelineReducer(t, { type: 'redo', dxf: undefined });
const gear = (slot: string, patch: Partial<GearboxInputs>): Act => ({ type: 'gearbox', slot, fn: (g) => ({ ...g, ...patch }) });
const what = (t: Timeline) => nextStep(t, 'undo')?.text;

describe('undo and redo', () => {
  it('goes back and forward through the changes, and a new change drops what could be redone', () => {
    const t0 = start();
    const D0 = t0.now.gearboxes.J2.D;
    const t = run(t0, [gear('J2', { D: 91 }), gear('J2', { L: 9.525 }), { type: 'arm', fn: (a) => ({ ...a, payload_g: 750 }) }]);
    expect(t.past).toHaveLength(3);
    const b1 = undo(t), b2 = undo(b1), b3 = undo(b2);
    expect(b1.now.arm.payload_g).toBe(t0.now.arm.payload_g);
    expect(b1.now.gearboxes.J2.L).toBe(9.525);
    expect(b2.now.gearboxes.J2).toMatchObject({ D: 91, L: t0.now.gearboxes.J2.L });
    expect(b3.now.gearboxes.J2.D).toBe(D0);
    expect(designOf(b3.now)).toEqual(designOf(t0.now));
    expect(undo(b3)).toBe(b3); // nothing left
    const f3 = redo(redo(redo(b3)));
    expect(designOf(f3.now)).toEqual(designOf(t.now));
    expect(redo(f3)).toBe(f3);
    const other = run(b2, [gear('J3', { D: 71.5 })], 0, 99_000);
    expect(other.future).toHaveLength(0);
    expect(undo(other).now.gearboxes.J2.D).toBe(91);
  });

  it('typing a number or dragging a slider is one step; another value, or a pause, starts a new one', () => {
    const typed = run(start(), [gear('J2', { D: 1 }), gear('J2', { D: 12 }), gear('J2', { D: 120 })], 200);
    expect(typed.past).toHaveLength(1);
    expect(undo(typed).now.gearboxes.J2.D).toBe(start().now.gearboxes.J2.D);
    expect(redo(undo(typed)).now.gearboxes.J2.D).toBe(120);
    expect(run(start(), [gear('J2', { D: 1 }), gear('J2', { D: 12 })], JOIN_MS + 1).past).toHaveLength(2);
    expect(run(start(), [gear('J2', { D: 90 }), gear('J3', { D: 90 }), gear('J3', { L: 5 })], 200).past).toHaveLength(3);
    // after an undo the next change is a step of its own, however quick
    const again = run(undo(typed), [gear('J2', { D: 77 })], 0, 1500);
    expect(again.past).toHaveLength(1);
    expect(undo(again).now.gearboxes.J2.D).toBe(start().now.gearboxes.J2.D);
  });

  it('a value typed back to what it was, and a change that changes nothing, leave nothing to undo', () => {
    const t0 = start();
    const D0 = t0.now.gearboxes.J2.D;
    expect(run(t0, [gear('J2', { D: 8 }), gear('J2', { D: D0 })], 100).past).toHaveLength(0);
    expect(run(t0, [gear('J2', { D: D0 }), { type: 'arm', fn: (a) => ({ ...a }) }]).past).toHaveLength(0);
  });

  it('the view is not a step, and an undo leaves it alone', () => {
    const t = run(start(), [
      gear('J2', { D: 91 }), { type: 'wbSelect', sel: 'J3' }, { type: 'wb', patch: { stage: 'disc' } }, { type: 'wbOpen', id: 'checks', open: true },
      { type: 'theme', theme: 'dark' }, { type: 'units', units: { ...start().now.units, length: 'in' } }, { type: 'hint', key: 'arm3d' },
    ]);
    expect(t.past).toHaveLength(1);
    const b = undo(t).now;
    expect(b.wb).toMatchObject({ sel: 'J3', stage: 'disc' });
    expect(b.theme).toBe('dark');
    expect(b.units.length).toBe('in');
    expect(b.hintsSeen.arm3d).toBe(true);
  });

  it('a removed joint comes back with everything that belonged to it', () => {
    const t1 = run(start(), [
      gear('J3', { D: 66 }), { type: 'useArm', joint: 'J3', value: false },
      { type: 'locks', slot: 'J3', fn: (l) => ({ ...l, on: { ...l.on, D: true } }) },
      { type: 'arm', fn: (a) => patchJoint(a, 'J3', { name: 'my elbow', mass_g: 123 }) },
    ]);
    const gone = run(t1, [{ type: 'arm', fn: (a) => removeJoint(a, 'J3') }], 0, 90_000);
    expect(gone.now.gearboxes.J3).toBeUndefined();
    expect(what(gone)).toBe('removing J3 my elbow');
    const back = undo(gone);
    expect(designOf(back.now)).toEqual(designOf(t1.now));
    expect(back.now.gearboxes.J3.D).toBe(66);
    expect(back.now.useArmLoads.J3).toBe(false);
    expect(back.now.advisorLocks.J3.on.D).toBe(true);
    // and the selection never points at a joint that is not there
    const sel = run(t1, [{ type: 'arm', fn: (a) => addJoint(a, 'roll') }], 0, 90_000);
    const id = sel.now.arm.joints[sel.now.arm.joints.length - 1].id;
    expect(undo(run(sel, [{ type: 'wbSelect', sel: id }])).now.wb.sel).toBe('arm');
  });

  it('a background fit belongs to the change that started it', () => {
    const picked = run(start(), [gear('J2', { wall: 5 })]);
    const fitted = timelineReducer(picked, { type: 'do', action: gear('J2', { gap: 0.7 }), at: 20_000, auto: true });
    expect(fitted.past).toHaveLength(1);
    expect(undo(fitted).now.gearboxes.J2).toEqual(start().now.gearboxes.J2);
    expect(redo(undo(fitted)).now.gearboxes.J2).toMatchObject({ wall: 5, gap: 0.7 });
  });

  it('a reset and an import can be undone, with the DXF export settings they replaced', () => {
    const t1 = run(start(), [gear('J2', { D: 91 })]);
    const reset = timelineReducer(t1, { type: 'do', action: { type: 'reset' }, at: 50_000, name: 'the reset', dxf: { kerf: 0.2 } });
    expect(reset.now.gearboxes.J2.D).toBe(start().now.gearboxes.J2.D);
    expect(what(reset)).toBe('the reset');
    expect(reset.past[1].dxf).toEqual({ kerf: 0.2 });
    const back = timelineReducer(reset, { type: 'undo', dxf: 'the default ones' });
    expect(back.now.gearboxes.J2.D).toBe(91);
    expect(back.future[0]).toMatchObject({ name: 'the reset', dxf: 'the default ones' });
    expect(nextStep(back, 'redo')?.text).toBe('the reset');
    // an ordinary step does not touch them
    expect('dxf' in reset.past[0]).toBe(false);
  });

  it('keeps a limited number of steps', () => {
    const many = run(start(), Array.from({ length: MAX_STEPS + 20 }, (_, i) => gear('J2', { D: 50 + i })));
    expect(many.past).toHaveLength(MAX_STEPS);
    expect(many.past[0].gearboxes.J2.D).toBe(50 + 19);
  });
});

describe('what a step is called', () => {
  const t0 = start();
  const name = (...acts: Act[]) => { const t = run(t0, acts); return describeStep(t.past[0], t.now); };
  it('names the value and the joint, in words', () => {
    expect(name(gear('J2', { D: 91 }))).toEqual({ text: 'the pin circle of J2 shoulder pitch', item: 'J2' });
    expect(name(gear('J2', { Zp: 17, e: 1.7 })).text).toBe('the number of outer pins and the eccentricity of J2 shoulder pitch');
    expect(name(gear('J2', { D: 91, e: 1.7, L: 5, Zw: 7 })).text).toBe('4 values of J2 shoulder pitch');
    expect(name(gear(CUSTOM, { L: 5 }))).toEqual({ text: 'the disc thickness of the Custom gearbox', item: CUSTOM });
    expect(name({ type: 'arm', fn: (a) => ({ ...a, payload_g: 1 }) })).toEqual({ text: 'the payload', item: 'arm' });
    expect(name({ type: 'arm', fn: (a) => patchJoint(a, 'J3', { length_mm: 1 }) }).text).toBe('the link length of J3 elbow pitch');
    expect(name({ type: 'arm', fn: (a) => moveJoint(a, 'J3', -1) }).text).toBe('the order of the joints');
    expect(name({ type: 'arm', fn: (a) => removeJoint(a, 'J3') })).toEqual({ text: 'removing J3 elbow pitch', item: 'J3' });
    expect(name({ type: 'arm', fn: (a) => addJoint(a, 'roll') }).text).toMatch(/^adding J6/);
    expect(name({ type: 'useArm', joint: 'J2', value: false }).text).toBe('the source of the torque of J2 shoulder pitch');
    expect(name({ type: 'advisorOpts', patch: { target: 0.9 } })).toEqual({ text: 'the search settings of the Design Advisor', item: null });
  });

  it('has a word for every value of a gearbox and of a joint', () => {
    // a value without a name reads "the last change to …": fine in a pinch, but every field of today has one
    for (const k of Object.keys(t0.now.gearboxes.J2) as (keyof GearboxInputs)[]) {
      expect(name(gear('J2', { [k]: 'x' } as unknown as Partial<GearboxInputs>)).text, k).toMatch(/^the .+ of J2 shoulder pitch$/);
    }
    const j = t0.now.arm.joints[1];
    for (const k of Object.keys(j).filter((x) => x !== 'id')) {
      const t = run(t0, [{ type: 'arm', fn: (a) => ({ ...a, joints: a.joints.map((x) => (x.id === j.id ? { ...x, [k]: 'x' } : x)) }) } as Act]);
      expect(describeStep(t.past[0], t.now).text, k).toMatch(/^the .+ of J2/);
    }
  });

  it('finds the values that differ, by joint id', () => {
    const a = designOf(t0.now);
    expect(changes(a, a)).toEqual([]);
    expect(changes(a, designOf(run(t0, [{ type: 'arm', fn: (x) => patchJoint(x, 'J4', { mass_g: 1 }) }]).now))).toEqual([['arm', 'joints', 'J4', 'mass_g']]);
    expect(changes({ x: [1, 2] }, { x: [1, 3] })).toEqual([['x']]);
    expect(changes({ x: [1, 2] }, { x: [1, 2], y: undefined })).toEqual([]);
  });
});

describe('the Undo and Redo controls', () => {
  it('the header has both, switched off until there is something to undo', () => {
    const html = renderToStaticMarkup(createElement(StoreProvider, null, createElement(Header)));
    expect(html).toMatch(/<button[^>]*aria-label="Undo"[^>]*disabled=""[^>]*title="Nothing to undo"/);
    expect(html).toMatch(/<button[^>]*aria-label="Redo"[^>]*disabled=""/);
  });

  it('uses the usual keys', () => {
    const key = (k: string, m: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => undoKey({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...m });
    expect(key('z', { ctrlKey: true })).toBe('undo');
    expect(key('z', { metaKey: true })).toBe('undo');
    expect(key('Z', { ctrlKey: true, shiftKey: true })).toBe('redo');
    expect(key('Z', { metaKey: true, shiftKey: true })).toBe('redo');
    expect(key('y', { ctrlKey: true })).toBe('redo');
    expect(key('z')).toBeNull();
    expect(key('y')).toBeNull();
    expect(key('z', { ctrlKey: true, altKey: true })).toBeNull();
    expect(key('a', { ctrlKey: true })).toBeNull();
  });

  it('a message stays long enough to read it, and longer when it has a button', () => {
    expect(toastTime({ kind: 'info', text: 'Session imported.' })).toBe(5000);
    expect(toastTime({ kind: 'info', text: 'x'.repeat(130) })).toBeGreaterThan(10_000);
    expect(toastTime({ kind: 'success', text: 'Done', action: { label: 'Undo', run: () => undefined } })).toBeGreaterThanOrEqual(15_000);
    expect(toastTime({ kind: 'error', text: 'No' })).toBeGreaterThanOrEqual(15_000);
  });
});
