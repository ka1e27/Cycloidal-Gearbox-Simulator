// The four steps of a first visit, as one line of buttons under the header: each step opens the place where it happens.
// A tick means the step has been opened; the fix step gets its tick when no joint is weak any more, and counts them until then.
// The guide goes away with the × (or once every step has been opened); the Help dialog brings it back.
import { useEffect, useRef } from 'react';
import { CUSTOM } from '../session';
import { useStore } from '../store';
import type { JointStatus } from '../workbench/status';
import { useJointStatuses } from '../workbench/useStatuses';
import { Icon } from './Icon';
import { refocus } from './refocus';

/** Seen / dismissed flag of the whole guide (also set in sessions from before it, which had a one-line hint instead). */
export const GUIDE_HINT = 'workbench';
export type GuideStep = 'arm' | 'results' | 'fix' | 'parts';
export const GUIDE_STEPS: readonly { id: GuideStep; text: string; short: string; title: string }[] = [
  { id: 'arm', text: 'Describe your arm', short: 'Arm', title: 'Enter the payload, then the link lengths and masses of each joint. They set the torque every joint must carry.' },
  { id: 'results', text: 'See which joints hold', short: 'Results', title: 'Every joint side by side: OK, near its limit or too weak.' },
  { id: 'fix', text: 'Fix the weak ones', short: 'Fixes', title: 'Opens the joint that needs it most. Apply the suggested change, or let the Design Advisor find a gearbox.' },
  { id: 'parts', text: 'Export the parts', short: 'Parts', title: 'Download DXF drawings of the gearbox parts, ready for a laser cutter or a CNC shop.' },
];
export const guideKey = (id: GuideStep): string => `guide.${id}`;

const RANK: Record<JointStatus['kind'], number> = { fail: 3, marginal: 2, neutral: 1, ok: 0 };
/** Index of the joint that needs attention most: over its limit before near it, then the most used one. -1 without joints. */
export function weakestJoint(statuses: readonly (JointStatus | undefined)[]): number {
  let best = -1;
  statuses.forEach((s, i) => {
    if (!s) return;
    const b = best >= 0 ? statuses[best]! : null;
    if (!b || RANK[s.kind] > RANK[b.kind] || (s.kind === b.kind && (s.util ?? -1) > (b.util ?? -1))) best = i;
  });
  return best;
}

/**
 * Joints the fix step still has to deal with: over or near a limit, or with a motor or servo that falls short. A motor that
 * only needs a current limit and a servo without ratings are not weak. null while a wrong arm value keeps joints unchecked.
 */
export function weakJoints(statuses: readonly (JointStatus | undefined)[]): number | null {
  if (statuses.some((s) => !s || s.word === 'ARM INPUT')) return null;
  return statuses.filter((s) => s!.kind === 'fail' || (s!.kind === 'marginal' && !s!.fromMotor)).length;
}

export function StartGuide() {
  const { state, dispatch, selectItem, openSection, patchWb } = useStore();
  const statuses = useJointStatuses();
  const seen = state.hintsSeen;
  const opened = (id: GuideStep) => !!seen[guideKey(id)];
  const weak = weakJoints(statuses);
  const done = (id: GuideStep) => (id === 'fix' ? weak === 0 : opened(id));
  // every step opened on an earlier visit: the guide has done its job
  const allDone = useRef(GUIDE_STEPS.every((s) => opened(s.id)));
  useEffect(() => { if (allDone.current) dispatch({ type: 'hint', key: GUIDE_HINT }); }, [dispatch]);
  if (seen[GUIDE_HINT]) return null;

  const joints = state.arm.joints;
  const go = (id: GuideStep) => {
    dispatch({ type: 'hint', key: guideKey(id) });
    if (id === 'arm') openSection('armSettings', 'arm');
    else if (id === 'results') patchWb({ stage: 'summary', mobile: 'summary' });
    else if (id === 'fix') {
      const j = joints[weakestJoint(statuses)];
      if (j) selectItem(j.id);
      patchWb({ mobile: 'details' });
      // its verdict and the suggested change are at the top of the inspector
      window.setTimeout(() => document.querySelector('.wb-insp, .wbn-details')?.scrollTo({ top: 0 }), 0);
    } else {
      const cur = joints.find((j) => j.id === state.wb.sel && j.drive === 'cycloidal') ?? joints.find((j) => j.drive === 'cycloidal');
      openSection('dxf', state.wb.sel === CUSTOM ? CUSTOM : cur?.id ?? CUSTOM);
    }
  };
  const next = GUIDE_STEPS.find((s) => !done(s.id))?.id;
  return (
    <nav className="guide" aria-label="Getting started">
      <span className="guide-lead">Start here</span>
      <ol className="guide-steps">
        {GUIDE_STEPS.map((s, i) => {
          const left = s.id === 'fix' && weak ? weak : null;
          const note = left != null ? ` (${left} ${left === 1 ? 'joint' : 'joints'})` : !done(s.id) ? '' : s.id === 'fix' ? ' (done)' : ' (opened)';
          return (
            <li key={s.id}>
              <button type="button" className={`guide-step${done(s.id) ? ' is-done' : s.id === next ? ' is-next' : ''}`} onClick={() => go(s.id)}
                title={s.id === 'fix' && weak === 0 ? 'No joint is over or near its limit any more.' : s.title} aria-label={`Step ${i + 1}: ${s.text}${note}`}>
                <span className="guide-num" aria-hidden="true">{done(s.id) ? '✓' : i + 1}</span>
                <span className="guide-full" aria-hidden="true">{s.text}{left != null ? ` (${left})` : ''}</span>
                <span className="guide-short" aria-hidden="true">{s.short}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <button type="button" className="icon-btn guide-close" aria-label="Close the start guide" title="Close the start guide (Help can show it again)"
        onClick={() => { dispatch({ type: 'hint', key: GUIDE_HINT }); refocus(() => document.querySelector<HTMLElement>('.tb-help')); }}>
        <Icon name="x" size={14} />
      </button>
    </nav>
  );
}
