import type { ReactNode } from 'react';
import { jointPos } from '../../calc';
import { armErrorJoint, jointArmError, plainError } from '../plainError';
import { waitsForArm, type Slot } from '../session';
import { useStore } from '../store';
import { Button, Notice } from './primitives';

export interface ArmProblemInfo {
  /** What is wrong, as a full sentence */
  text: string;
  /** Words of the button that leads there */
  label: string;
  go: () => void;
}

/**
 * The value of the arm that stops everything else, in words, and the way to the joint (or the arm settings) that holds it.
 * `here` is the joint the text is shown for: its own error comes first, and its button does not say "Go to J2" on J2.
 */
export function useArmProblem(errors: string[], here = -1): ArmProblemInfo | null {
  const { state, u, openSection } = useStore();
  const own = here >= 0 ? jointArmError(errors, here) : null;
  const msg = own ?? errors[0];
  if (!msg) return null;
  const i = armErrorJoint(msg);
  const j = i == null ? undefined : state.arm.joints[i];
  return {
    text: u.text(plainError(msg)),
    label: own ? 'Show me what to change' : j ? `Go to ${jointPos(i!)}` : 'Go to the arm settings',
    go: () => (j ? openSection('joint', j.id) : openSection('armSettings', 'arm')),
  };
}

/** The arm's error as a notice, for the views that show nothing without the arm (3D view, Summary). */
export function ArmProblem({ title, errors, children }: { title: string; errors: string[]; children?: ReactNode }) {
  const p = useArmProblem(errors);
  if (!p) return null;
  return (
    <Notice kind="error" title={title} actions={<Button size="sm" variant="primary" onClick={p.go}>{p.label}</Button>}>
      {p.text} {children}
    </Notice>
  );
}

/** One quiet line in place of a result that needs the arm's torques (or above one that still uses older ones). */
export function WaitForArm({ joint, children }: { joint: string; children: ReactNode }) {
  const { state, arm } = useStore();
  const p = useArmProblem(arm.errors, state.arm.joints.findIndex((j) => j.id === joint));
  if (!p) return null;
  return <p className="section-note arm-wait">{children} <button type="button" className="linkish" onClick={p.go}>{p.label}</button></p>;
}

/** Above a view that is mostly shape, so it stays up while the arm has an error: its forces come from the stored torque. */
export function OldTorqueNote({ slot }: { slot: Slot }) {
  const { state, arm } = useStore();
  if (!waitsForArm(state, slot, arm)) return null;
  return <WaitForArm joint={slot}>The torque on this joint is not known right now, so the forces here come from an older one.</WaitForArm>;
}
