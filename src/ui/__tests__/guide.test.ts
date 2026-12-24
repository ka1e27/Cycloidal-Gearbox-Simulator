// First-visit guidance: the start guide under the header (four steps, the next one marked, gone once used or closed), the
// joint its "fix" step opens, and the Help dialog with the gearbox you can turn by hand.
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { PRESETS } from '../../calc';
import { HelpPanel, HowItWorks } from '../components/HelpPanel';
import { GUIDE_HINT, GUIDE_STEPS, StartGuide, guideKey, weakJoints, weakestJoint } from '../components/StartGuide';
import { STORAGE_KEY, defaultSession, type Session } from '../session';
import { StoreProvider } from '../store';
import type { JointStatus } from '../workbench/status';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
function render(C: ComponentType, hints: Record<string, boolean> = {}, change: (s: Session) => Session = (s) => s): string {
  const s: Session = change({ ...defaultSession(), hintsSeen: hints });
  g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(s) : null), setItem: () => {}, removeItem: () => {} } };
  return renderToStaticMarkup(createElement(StoreProvider, null, createElement(C)));
}

describe('the start guide', () => {
  it('a first visit shows the four steps in order, the first one marked as next', () => {
    const html = render(StartGuide);
    const at = GUIDE_STEPS.map((s, i) => html.indexOf(`aria-label="Step ${i + 1}: ${s.text}`));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html.match(/guide-step is-next/g)).toHaveLength(1);
    expect(html.indexOf('is-next')).toBeLessThan(at[0]);
    expect(html).toContain('aria-label="Close the start guide"');
  });
  it('an opened step says so and the next one is marked, whatever the order', () => {
    const html = render(StartGuide, { [guideKey('arm')]: true, [guideKey('parts')]: true });
    expect(html).toContain('aria-label="Step 1: Describe your arm (opened)"');
    expect(html).toContain('aria-label="Step 4: Export the parts (opened)"');
    expect(html).toMatch(/guide-step is-next"[^>]*aria-label="Step 2: See which joints hold"/);
  });
  it('the fix step counts the weak joints and is the next step until none is left, however often it was opened', () => {
    const three = { [guideKey('arm')]: true, [guideKey('results')]: true, [guideKey('fix')]: true };
    // the starting arm: J2 and J3 are near their limits
    const html = render(StartGuide, three);
    expect(html).toMatch(/guide-step is-next"[^>]*aria-label="Step 3: Fix the weak ones \(2 joints\)"/);
    expect(html).toContain('Fix the weak ones (2)</span>');
    expect(html.match(/✓/g)).toHaveLength(2);
    // a light payload and no safety margin: every gearbox holds with room to spare, so the next step is the export
    const fixed = render(StartGuide, three, (s) => ({ ...s, arm: { ...s.arm, SF: 1, payload_g: 20 } }));
    expect(fixed).toContain('aria-label="Step 3: Fix the weak ones (done)"');
    expect(fixed).toContain('title="No joint is over or near its limit any more."');
    expect(fixed).toMatch(/guide-step is-next"[^>]*aria-label="Step 4: Export the parts"/);
    // a payload that cannot be: nothing is checked, so nothing is counted or ticked
    const broken = render(StartGuide, three, (s) => ({ ...s, arm: { ...s.arm, payload_g: -5 } }));
    expect(broken).toMatch(/guide-step is-next"[^>]*aria-label="Step 3: Fix the weak ones"/);
  });
  it('weak means over or near a limit, or a motor that falls short; not a current limit or a servo without ratings', () => {
    const st = (kind: JointStatus['kind'], word: string, fromMotor?: boolean): JointStatus => ({ kind, word, text: '', fromMotor });
    expect(weakJoints([st('fail', 'FAIL'), st('marginal', 'MARGINAL'), st('fail', 'TOO WEAK', true), st('fail', 'SERVO TOO SLOW')])).toBe(4);
    expect(weakJoints([st('ok', 'PASS'), st('marginal', 'LIMIT CURRENT', true), st('neutral', 'NO SERVO DATA')])).toBe(0);
    expect(weakJoints([st('marginal', 'MARGINAL'), st('neutral', 'ARM INPUT')])).toBe(null);
    expect(weakJoints([undefined])).toBe(null);
    expect(weakJoints([])).toBe(0);
  });
  it('closing it hides it (Help brings it back)', () => {
    expect(render(StartGuide, { [GUIDE_HINT]: true })).toBe('');
  });
  it('the fix step opens the joint that needs it most: over its limit first, then the highest load', () => {
    const st = (kind: JointStatus['kind'], util?: number): JointStatus => ({ kind, word: '', text: '', util });
    expect(weakestJoint([st('ok', 0.6), st('marginal', 0.95), st('marginal', 0.97), st('ok', 0.8)])).toBe(2);
    expect(weakestJoint([st('marginal', 0.99), st('fail', 1.02), st('fail')])).toBe(1);
    expect(weakestJoint([st('ok', 0.3), st('ok', 0.7), st('neutral')])).toBe(2); // a servo without ratings needs them
    expect(weakestJoint([st('ok', 0.3), st('ok', 0.7)])).toBe(1);
    expect(weakestJoint([undefined, undefined])).toBe(-1);
    expect(weakestJoint([])).toBe(-1);
  });
});

describe('Help', () => {
  it('is a closed dialog until it is opened, with nothing computed for it', () => {
    const html = render(HelpPanel);
    expect(html).toMatch(/<dialog[^>]*id="help"/);
    expect(html).not.toContain('<svg viewBox="-');
    expect(html).not.toContain('Words you will see');
  });
  it('the gearbox to turn by hand is the J2 preset: a pin per Zp, the right ratio, finite coordinates', () => {
    const html = render(HowItWorks);
    const Zp = PRESETS.J2.Zp;
    expect(html.match(/class="disc-pin"/g)).toHaveLength(Zp);
    expect(html.replace(/<[^>]+>/g, '')).toContain(`Here ${Zp} pins and ${Zp - 1} lobes make a ratio of ${Zp - 1}:1.`);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    // one motor turn moves the joint 360 / ratio degrees: the slider starts at 0.15 turns
    expect(html).toContain(`aria-valuetext="0.1 motor turns move the joint ${((0.15 / (Zp - 1)) * 360).toFixed(0)} degrees"`);
  });
});
