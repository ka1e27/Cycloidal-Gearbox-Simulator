// While a value of the arm is impossible, a joint that takes its torque from the arm has no torque to be checked with. The
// engine falls back on the torques stored with the gearbox (its own tests need that); the screen must not show a result
// made from them, and must lead to the value to fix.
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { computeArmResult, defaultSession, STORAGE_KEY, waitsForArm, type Session } from '../session';
import { StoreProvider } from '../store';
import { Inspector } from '../workbench/Inspector';
import { EAGER_BODIES } from '../workbench/eager';
import { jointStatus, plainStatus } from '../workbench/status';
import { sectionOfError } from '../workbench/wbState';
import { JointsScreen } from './workbenchScreens';
import { DiscThetaProvider } from '../workbench/discTheta';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
function render(session: Session, el: () => ReturnType<typeof h>): string {
  g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(session) : null), setItem: () => {}, removeItem: () => {} } };
  const C = () => el();
  const html = renderToStaticMarkup(h(StoreProvider, null, h(C)));
  return html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
}
const joint = (s: Session, sel: string, open = true) => render(s, () => h(DiscThetaProvider, null, h(Inspector, { bodies: EAGER_BODIES, sel, forceOpen: open })));

/** J2's link has an impossible length. */
const broken = (change?: (s: Session) => void): Session => {
  const s = defaultSession();
  s.arm.joints[1].length_mm = -5;
  s.gearboxes.J3 = { ...s.gearboxes.J3, Tdes: 77, Treq: 55 }; // older torques stored with the gearbox
  change?.(s);
  return s;
};
const WRONG = 'The link length of J2 cannot be negative.';

describe('while the arm has an impossible value', () => {
  it('the joint list marks the joint that holds it; the others wait, except a gearbox with torques of its own', () => {
    const s = broken((x) => { x.useArmLoads.J4 = false; });
    const arm = computeArmResult(s.arm);
    expect(s.arm.joints.map((j, i) => plainStatus(jointStatus(s, arm, j, i))))
      .toEqual(['Not checked yet', 'Check its values', 'Not checked yet', expect.stringMatching(/^(OK|Near limit) \d+%$/), 'Not checked yet']);
    expect(['J1', 'J2', 'J3', 'J4', 'custom'].map((k) => waitsForArm(s, k, arm))).toEqual([true, true, true, false, false]);
    // without the error nothing waits
    const ok = defaultSession();
    const okArm = computeArmResult(ok.arm);
    expect(ok.arm.joints.some((j) => waitsForArm(ok, j.id, okArm))).toBe(false);
  });

  it('a joint that waits shows no verdict and no torque, says why, and leads to J2', () => {
    const t = joint(broken(), 'J3');
    expect(t).toContain(`Waiting for the arm ${WRONG}`);
    expect(t).toContain('Go to J2');
    expect(t).toContain('The torques show here once the arm can be computed.');
    expect(t).toContain('The checks show here once the torque on the joint is known.');
    expect(t).toContain('The advisor can look for a gearbox once the torque on the joint is known.');
    expect(t).toContain('The solver can look for a size once the torque on the joint is known.');
    expect(t).toContain('the forces here come from an older one');
    expect(t).not.toMatch(/Strong enough|Near its limit|Not strong enough|typed by you|typed torques|Run advisor/i);
    expect(t).not.toMatch(/77\.0|55\.0/); // the stored torques stay out of sight
    expect(t).not.toMatch(/NaN|Infinity|undefined/);
    // the closed sections say the same
    const closed = joint(broken(), 'J3', false);
    expect(closed).toMatch(/The torque this gearbox must carry Not known yet/);
    expect(closed).toMatch(/Is every part strong enough\? Not checked yet/);
    expect(closed).not.toMatch(/typed by you|\d+%/);
  });

  it('the joint with the wrong value says so, and its button does not send you to where you are', () => {
    const t = joint(broken(), 'J2');
    expect(t).toContain(`A value needs fixing ${WRONG}`);
    expect(t).toContain('Show me what to change');
    expect(t).not.toContain('Go to J2');
  });

  it('a gearbox with typed torques keeps its fields and its result', () => {
    const t = joint(broken((x) => { x.useArmLoads.J3 = false; x.gearboxes.J3 = { ...x.gearboxes.J3, Tdes: 3.4, Treq: 2.2 }; }), 'J3');
    expect(t).toContain('Off: you type the torques yourself.');
    expect(t).toContain('What the arm would ask for shows here once the arm can be computed.');
    expect(t).toMatch(/The (hardest-working part|weakest point) is/);
    expect(t).toMatch(/Finds the smallest housing that carries .* \(typed by you\)/);
  });

  it('a servo and the arm settings say it too', () => {
    const servo = joint(broken(), 'J5');
    expect(servo).toContain(`Waiting for the arm ${WRONG}`);
    expect(servo).toContain('Go to J2');
    const arm = joint(broken(), 'arm');
    expect(arm).toContain(`A value needs fixing ${WRONG}`);
    expect(arm).not.toMatch(/\d OK/);
  });

  it('the Summary has no result for them, and counts only the gearboxes it did check', () => {
    const all = render(broken(), JointsScreen as never);
    expect(all).toContain(WRONG);
    expect(all.match(/Not checked yet/g)).toHaveLength(4); // J1, J3, J4 and the servo J5
    expect(all).toContain('Check its values');
    expect(all).not.toMatch(/strong enough|too weak|near (its|their) limit|typed by hand|77\.0|\d+% /i); // none of the older results
    const one = render(broken((x) => { x.useArmLoads.J4 = false; }), JointsScreen as never);
    expect(one).toContain('Of 4 gearboxes, 3 wait for the arm.');
    expect(one).toContain('typed by hand');
  });

  it('"Show me what to change" opens the section that has the value (the Custom gearbox has no Loads section)', () => {
    expect(sectionOfError('T_des must be > 0 N*m', 'J1')).toBe('loads');
    expect(sectionOfError('T_des must be > 0 N*m', 'custom')).toBe('design');
    expect(sectionOfError('D must be > 0 mm', 'J1')).toBe('design');
  });
});
