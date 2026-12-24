// Right-hand inspector of the workbench (CLAUDE.md Addition 10): a sticky header for the selection (name, status and a
// chip bar that jumps to each section), then what kind of joint it is, a status card that answers "is it strong enough?"
// in plain words with the most useful next step, and collapsible sections: the essentials first, the specialist tools in
// a "More tools" group. A closed section says what it is for and shows its value; the open state is remembered.
import { createContext, Suspense, useContext, useEffect, useId, useRef, type ReactNode } from 'react';
import { ADVISOR_ZP_RANGE, MOTION_LABEL, analyzeJointMotor, jointLabel, type ArmJoint, type Fix, type FixReport } from '../../calc';
import { useArmProblem, type ArmProblemInfo } from '../components/ArmProblem';
import { FixBadge, fixCostText } from '../components/FixChips';
import { oneFix, solves, useApplyFix, useFixes } from '../fixes';
import { motorChip, shortWord } from '../motorUi';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { Icon } from '../components/Icon';
import { InfoTip } from '../components/InfoTip';
import { refocus, useFocusAfter } from '../components/refocus';
import { Button, StatusChip, type StatusKind } from '../components/primitives';
import { util } from '../format';
import { HELP } from '../help';
import { fixPhrase, howClose, partName, plainName } from '../plain';
import { isOneValue, plainError } from '../plainError';
import { patchJoint } from '../armEdit';
import { CUSTOM, type Slot } from '../session';
import { useStore } from '../store';
import { useSlotModel, type SlotModel } from '../screens/GearboxScreen';
import { useDiscThetaOptional } from './discTheta';
import { useOpenJoint } from './openJoint';
import { LAZY_BODIES, sectionSummary, type SectionBodies, type SectionCtx } from './sections';
import { armStatus, gearboxStatus, plainMotor, plainStatus, type JointStatus } from './status';
import { useJointStatuses } from './useStatuses';
import {
  ARM_SECTIONS, CUSTOM_SECTIONS, CYCLOIDAL_SECTIONS, SERVO_SECTIONS, inMore, sectionMeta, sectionOfError, type SectionId, type SectionMeta,
} from './wbState';

const ForceOpen = createContext(false);
/** The last openSection request the inspector has scrolled to */
let handledJump = 0;

/** Event the rail fires to put the cursor in the inspector's name field ("Rename"). */
export const RENAME_EVENT = 'cgd-rename-joint';

/**
 * The inspector of the current selection. `sel` and `forceOpen` exist for rendering one selection with every section
 * open (tests, print); the app passes neither.
 */
export function Inspector({ bodies = LAZY_BODIES, sel: selProp, forceOpen = false }: { bodies?: SectionBodies; sel?: string; forceOpen?: boolean }) {
  const { state } = useStore();
  const sel = selProp ?? state.wb.sel;
  const index = state.arm.joints.findIndex((j) => j.id === sel);
  const joint = index >= 0 ? state.arm.joints[index] : null;
  let body: ReactNode;
  if (sel === 'arm' || (sel !== CUSTOM && !joint)) body = <ArmInspector bodies={bodies} />;
  else if (sel === CUSTOM) body = <GearInspector key="custom" slot={CUSTOM} joint={null} index={-1} bodies={bodies} />;
  else if (joint!.drive === 'servo') body = <ServoInspector key={`s-${sel}`} joint={joint!} index={index} bodies={bodies} />;
  else body = <GearInspector key={`g-${sel}`} slot={sel} joint={joint} index={index} bodies={bodies} />;
  return <ForceOpen.Provider value={forceOpen}><div className="insp-inner">{body}</div></ForceOpen.Provider>;
}

// ---------------------------------------------------------------------------
// Per kind of selection
// ---------------------------------------------------------------------------

/** The card on top of a joint: it takes the focus when the button that was pressed in it goes away. */
const statusCard = () => document.querySelector<HTMLElement>('.insp-status-card');

/** "Apply this fix" goes away once the new checks are in, so the focus then moves to the card with the new answer. */
function ApplyFixButton({ title, onClick }: { title: string; onClick: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  useFocusAfter(btn, () => statusCard);
  return <Button ref={btn} size="sm" variant="primary" className="is-fix" onClick={onClick} title={title}>Apply this fix</Button>;
}

const armFix = (p: ArmProblemInfo) => <Button size="sm" variant="primary" onClick={p.go}>{p.label}</Button>;

function GearInspector({ slot, joint, index, bodies }: { slot: Slot; joint: ArmJoint | null; index: number; bodies: SectionBodies }) {
  const { state, arm, openSection, runAdvisor, u } = useStore();
  const applyFix = useApplyFix();
  const fx = useFixes(slot);
  const sm = useSlotModel(slot);
  const ctx: SectionCtx = { sel: slot, joint, index, slot, sm };
  const r = sm.model.result;
  const sections = joint ? CYCLOIDAL_SECTIONS : CUSTOM_SECTIONS;
  // a motor that cannot drive (or can overload) this gearbox is flagged next to the verdict; it never changes the verdict
  const problem = useArmProblem(arm.errors, index);
  const armSt = joint ? armStatus(state, arm, joint, index) : null;
  const motor = joint?.motor && !armSt ? analyzeJointMotor(joint, { Treq: sm.eff.Treq, Tdes: sm.eff.Tdes }, sm.eff.Zp) : null;
  const chip = motor ? motorChip(motor) : null;
  const motorFlag = chip && (chip.kind === 'fail' || chip.kind === 'marginal') ? chip : null;
  // its torque or speed falls short: then the card also says what helps the motor
  const short = motor?.check.status === 'short';
  const noRatio = short && motor?.recommendation?.Zp == null;
  const status: JointStatus = armSt ?? gearboxStatus(r.verdict, r.maxUtilization, r.governing ? plainName(r.governing) : null);
  // while the next search runs, what it found before stays on the card, unless the motor changed what it is about
  const found = fx.report && (fx.report.motorUtil ?? 0) > 1 === short ? fx.report : null;
  const best = oneFix(found);
  const design = () => { openSection('advisor', slot); runAdvisor(slot); };
  const part = r.governing ? `${partName(r.governing)}, ${howClose(r.governing)}` : 'not known yet';
  /** `way`: what to do about it */
  let title = '', text: ReactNode = null, way: ReactNode = null, actions: ReactNode = null;
  if (armSt && problem) {
    title = armSt.kind === 'fail' ? 'A value needs fixing' : 'Waiting for the arm';
    text = <>{problem.text}{armSt.kind === 'fail' ? '' : ' Until then the torque on this joint is not known, so its gearbox is not checked.'}</>;
    actions = armFix(problem);
  } else if (r.verdict === 'invalid') {
    const msg = r.errors[0] ?? 'Some values are missing.';
    title = isOneValue(msg) ? 'A value needs fixing' : 'These numbers do not work together yet';
    text = <>{u.text(plainError(msg))}</>;
    actions = <Button size="sm" variant="primary" onClick={() => openSection(sectionOfError(msg, slot), slot)}>Show me what to change</Button>;
  } else {
    const pass = r.verdict === 'pass';
    if (pass) title = short ? 'The gearbox is strong enough' : 'Strong enough';
    else if (r.verdict === 'marginal') title = short ? 'The gearbox works, but near its limit' : 'Works, but near its limit';
    else title = 'Not strong enough';
    text = <>The {pass ? 'hardest-working part' : 'weakest point'} is {part}.</>;
    if (!pass || short) {
      if (best) way = <>One change is enough: <strong>{u.text(fixPhrase(best))}</strong>. {short ? <>Then nothing is above {util(best.newMaxUtil)} of its limit.</> : <>That brings it to {util(best.gearboxUtil)}.</>}</>;
      else if (noRatio) {
        way = motor?.recommendation?.infeasibleBy === 'range' ? `No gear ratio up to ${ADVISOR_ZP_RANGE.max - 1}:1 is enough for this motor.`
          : 'No gear ratio gives this joint both the torque and the speed it needs with this motor.';
      } else if (found) way = 'No single change is enough: it needs two or more, and the Design Advisor can find them.';
      else if (fx.pending) way = 'Looking for the smallest change that fixes it…';
    }
    const first = best ? <ApplyFixButton title={`${fixCostText(best, u)} You can undo it.`} onClick={() => applyFix(slot, best)} />
      : noRatio ? <Button size="sm" variant="primary" onClick={() => openSection('motor', slot)}>Choose another motor</Button> : null;
    actions = (
      <>
        {first}
        {pass && (!short || noRatio)
          ? <Button size="sm" variant="secondary" onClick={design} title="Open the Design Advisor and search for the smallest gearbox that still passes">Look for a smaller design</Button>
          : <Button size="sm" variant={first ? 'secondary' : 'primary'} onClick={design} title="Open the Design Advisor and let it find the smallest gearbox that passes">Design it for me</Button>}
      </>
    );
  }
  return (
    <InspectorFrame ctx={ctx} sections={sections} bodies={bodies} status={status}
      header={joint ? <JointTitle joint={joint} index={index} /> : <PlainTitle title="Custom gearbox" />}
      intro={(
        <>
          {joint ? <JointType joint={joint} /> : <p className="insp-type">A gearbox on its own, with your own geometry and torques.</p>}
          <StatusCard kind={status.kind} title={title} pending={sm.pending} actions={actions}>
            {text}{way && !short && <> {way}</>}
            {motorFlag && (
              <span className="insp-motorflag" title={motorFlag.kind === 'fail' ? undefined : u.text(motorFlag.title)}>
                <StatusChip kind={motorFlag.kind}>{motorFlag.kind === 'fail' ? plainMotor(motorFlag.word) : 'The motor can overload this gearbox'}</StatusChip>
                {motorFlag.kind === 'fail' && <span>{u.text(motorFlag.title)}</span>}
                {!noRatio && <button type="button" className="linkish" onClick={() => openSection('motor', slot)}>Open Motor &amp; ratio</button>}
              </span>
            )}
            {way && short && <span className="insp-way">{way}</span>}
          </StatusCard>
        </>
      )} />
  );
}

function ServoInspector({ joint, index, bodies }: { joint: ArmJoint; index: number; bodies: SectionBodies }) {
  const { arm, u, openSection, updateArm, undoable } = useStore();
  const statuses = useJointStatuses();
  const st = statuses[index];
  const l = arm.joints[index];
  const problem = useArmProblem(arm.errors, index);
  const ctx: SectionCtx = { sel: joint.id, joint, index, slot: null, sm: null };
  const T = (x: number) => u.fu('torque', x, { fixed: true });
  const c = !problem && l ? analyzeJointMotor(joint, { Treq: l.Treq, Tdes: l.Tdes }, null)?.check : null;
  const toRatings = (label: string) => <Button size="sm" variant="primary" onClick={() => openSection('motor', joint.id)}>{label}</Button>;
  const useGearbox = () => {
    undoable(`${jointLabel(joint, index)} now has a cycloidal gearbox.`, () => updateArm((x) => patchJoint(x, joint.id, { drive: 'cycloidal' })));
    refocus(statusCard); // the joint has another page now
  };
  const needs = l && <>A direct-drive servo needs {T(l.Treq)} continuous and {T(l.Tdes)} peak here.</>;
  let title = 'Add its ratings to check it', text: ReactNode = needs, actions: ReactNode = toRatings('Enter the servo’s ratings');
  if (problem) {
    const own = st?.kind === 'fail';
    title = own ? 'A value needs fixing' : 'Waiting for the arm';
    text = <>{problem.text}{own ? '' : ' Until then the torque this servo needs is not known.'}</>;
    actions = armFix(problem);
  } else if (c?.status === 'invalid') {
    title = 'A value needs fixing';
    text = u.text(plainError(c.errors[0] ?? 'The servo values need fixing.'));
    actions = toRatings('Show me what to change');
  } else if (c?.status === 'short') {
    const slow = c.speedOk === false;
    const onlySlow = shortWord(c) === 'too slow';
    title = onlySlow ? 'Not fast enough' : 'Not strong enough';
    text = u.text(c.problems.join(' '));
    actions = (
      <>
        {toRatings(onlySlow ? 'Choose a faster servo' : slow ? 'Choose another servo' : 'Choose a stronger servo')}
        {/* a gearbox makes the joint stronger but slower, so it does not help a servo that is too slow */}
        {!slow && <Button size="sm" variant="secondary" onClick={useGearbox} title="A gearbox multiplies the torque of the motor. You can undo it.">Use a gearbox instead</Button>}
      </>
    );
  } else if (c?.status === 'ok') {
    title = 'Strong enough';
    text = <>{needs}{joint.motor?.Tpeak_Nm != null && <> This one gives {T(joint.motor.Tpeak_Nm)} at its peak.</>}</>;
    actions = null;
  }
  return (
    <InspectorFrame ctx={ctx} sections={SERVO_SECTIONS} bodies={bodies} status={st ?? null}
      header={<JointTitle joint={joint} index={index} />}
      intro={(
        <>
          <JointType joint={joint} />
          <StatusCard kind={st?.kind ?? 'neutral'} title={title} actions={actions}>{text}</StatusCard>
        </>
      )} />
  );
}

function ArmInspector({ bodies }: { bodies: SectionBodies }) {
  const { state, arm } = useStore();
  const openJoint = useOpenJoint();
  const problem = useArmProblem(arm.errors);
  const statuses = useJointStatuses();
  const joints = state.arm.joints;
  const n = joints.length;
  const count = (k: StatusKind) => statuses.filter((s) => s.kind === k).length;
  const worst: StatusKind = count('fail') ? 'fail' : count('marginal') ? 'marginal' : count('ok') ? 'ok' : 'neutral';
  const ctx: SectionCtx = { sel: 'arm', joint: null, index: -1, slot: null, sm: null };
  const attention = joints.map((j, i) => ({ j, i, st: statuses[i] })).filter((x) => x.st && (x.st.kind === 'fail' || x.st.kind === 'marginal'));
  const title = worst === 'ok' ? 'Every joint checked is strong enough' : count('fail') ? 'Some joints need a change' : count('marginal') ? 'Some joints are near their limits' : 'No joint checked yet';
  return (
    <InspectorFrame ctx={ctx} sections={ARM_SECTIONS} bodies={bodies} status={null}
      header={<PlainTitle title="Arm settings" />}
      intro={(
        <>
          <p className="insp-type">{n} joint{n === 1 ? '' : 's'}, from the base to the tip. What you set here applies to all of them.</p>
          {problem ? (
            <StatusCard kind="fail" title="A value needs fixing" actions={armFix(problem)}>
              {problem.text} Until then the joints that take their torque from the arm are not checked.
            </StatusCard>
          ) : (
          <StatusCard kind={worst} title={title}>
            {[`${count('ok')} OK`, count('marginal') && `${count('marginal')} near ${count('marginal') === 1 ? 'its' : 'their'} limit`, count('fail') && `${count('fail')} need${count('fail') === 1 ? 's' : ''} a change`].filter(Boolean).join(', ')}.
            {attention.length > 0 && (
              <span className="insp-attention">
                {attention.map(({ j, i, st }) => (
                  <button key={j.id} type="button" className="linkish" onClick={() => openJoint(j.id)} title={st!.text}>
                    J{i + 1} {j.name.trim() || MOTION_LABEL[j.motion].toLowerCase()} ({plainStatus(st).toLowerCase()})
                  </button>
                ))}
              </span>
            )}
          </StatusCard>
          )}
        </>
      )} />
  );
}

// ---------------------------------------------------------------------------
// Frame: sticky header, chip bar, sections
// ---------------------------------------------------------------------------

function InspectorFrame({ ctx, sections, bodies, header, status, intro }: {
  ctx: SectionCtx; sections: readonly SectionId[]; bodies: SectionBodies; header: ReactNode; status: JointStatus | null; intro: ReactNode;
}) {
  const { state, arm, u, advisorRun, solverMemo, openSection, setSectionOpen, jump, patchWb } = useStore();
  const forceOpen = useContext(ForceOpen);
  const theta = useDiscThetaOptional();
  const chipsRef = useRef<HTMLElement>(null);
  const uid = useId().replace(/:/g, '');
  const sumIn = { state, arm, u, advisorRun, solverMemo, discDeg: theta?.deg ?? 0 };
  // fix counts: Gearbox design holds every field a fix changes; Motor & ratio holds the ratio, when that is what helps its motor
  const fx = useFixes(ctx.slot);
  const fixList = fx.report?.fixes ?? [];
  // a tighter machining process (tolerance Kc on) lives in Tolerances & backlash
  const fixesIn = (id: SectionId): Fix[] => (id === 'design' ? fixList.filter((f) => f.field !== 'tolerance')
    : id === 'motor' ? fixList.filter((f) => f.field === 'Zp' && solves(f, fx.report!))
      : id === 'tolerance' ? fixList.filter((f) => f.field === 'tolerance') : []);
  const main = sections.filter((id) => !inMore(id, sections));
  const extra = sections.filter((id) => inMore(id, sections));
  const showMore = forceOpen || state.wb.more;
  const moreId = `${uid}-more`;

  // bring a requested section into view and focus its header (openSection from a chip, a link or another panel)
  // (module-level, so a request that also changed the selection is handled by the newly mounted inspector)
  useEffect(() => {
    if (!jump || jump.n <= handledJump) return;
    if (!sections.includes(jump.id)) return;
    const n = jump.n;
    const id = `${uid}-sec-${jump.id}`;
    const bring = (focus: boolean) => {
      const el = document.getElementById(id);
      if (!el) return;
      // scroll the inspector column itself (not the page) so the section starts just under the sticky header
      const sc = el.closest<HTMLElement>('.wb-insp, .wbn-details');
      if (sc) {
        const head = sc.querySelector<HTMLElement>('.insp-head');
        const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - (head?.offsetHeight ?? 0) - 6;
        sc.scrollTop = Math.max(0, top);
      }
      if (focus) el.querySelector<HTMLButtonElement>('.insp-sec-toggle')?.focus({ preventScroll: true });
    };
    // once the section has opened, and again after a lazy body has loaded above it
    const t1 = window.setTimeout(() => { handledJump = n; bring(true); }, 30);
    const t2 = window.setTimeout(() => bring(false), 350);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [jump, sections, uid]);

  const meta = (id: SectionId) => sectionMeta(id, sections);
  const chip = (id: SectionId) => (
    <button key={id} type="button" className={`insp-chip${state.wb.open[id] ? ' is-open' : ''}`}
      aria-controls={`${uid}-sec-${id}`} onClick={() => openSection(id)} title={`Go to ${meta(id).title}: ${meta(id).desc.charAt(0).toLowerCase()}${meta(id).desc.slice(1)}`}>
      {meta(id).chip}
    </button>
  );
  const section = (id: SectionId) => (
    <InspectorSection key={id} id={id} meta={meta(id)} domId={`${uid}-sec-${id}`} open={forceOpen || !!state.wb.open[id]} onToggle={(o) => setSectionOpen(id, o)}
      summary={sectionSummary(id, ctx, sumIn)} body={bodies[id]} ctx={ctx} fixes={fixesIn(id)} report={fx.report} />
  );
  const label = ctx.joint ? `J${ctx.index + 1} ${ctx.joint.name}`.trim() : ctx.sel === 'arm' ? 'Arm settings' : 'Custom gearbox';
  return (
    <div className={`insp-frame${fx.pending ? ' is-searching' : ''}`} role="group" aria-label={label} tabIndex={-1}>
      <header className="insp-head">
        <div className="insp-headline">
          {header}
          {status && <span className={`insp-status st st-${status.kind}`} role="status" aria-live="polite"><i className="st-sq" aria-hidden="true" />{plainStatus(status)}</span>}
        </div>
        <nav className="insp-chips" aria-label="Jump to section" ref={chipsRef}>
          {main.map(chip)}
          {extra.length > 0 && (showMore ? extra.map(chip) : (
            <button type="button" className="insp-chip is-more" aria-controls={moreId}
              onClick={() => {
                patchWb({ more: true });
                window.setTimeout(() => document.getElementById(moreId)?.scrollIntoView({ block: 'nearest' }), 40);
                refocus(() => chipsRef.current?.querySelectorAll('button')[main.length]);
              }}
              title={`Show ${extra.map((id) => meta(id).title).join(', ')}`}>More…</button>
          ))}
        </nav>
      </header>
      <div className="insp-intro">{intro}</div>
      <div className="insp-sections">
        {main.map(section)}
        {extra.length > 0 && (
          <div className={`insp-more${showMore ? ' is-open' : ''}`} id={moreId}>
            <button type="button" className="insp-more-toggle" aria-expanded={showMore} aria-controls={`${moreId}-body`} onClick={() => patchWb({ more: !state.wb.more })}>
              <Icon name="chevron" size={14} className="insp-sec-chev" />
              <span className="insp-more-title">More tools</span>
              {!showMore && <span className="insp-more-list">{extra.map((id) => meta(id).title).join(', ')}</span>}
            </button>
            {showMore && <div id={`${moreId}-body`}>{extra.map(section)}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function InspectorSection({ id, meta, domId, open, onToggle, summary, body: Body, ctx, fixes, report }: {
  id: SectionId; meta: SectionMeta; domId: string; open: boolean; onToggle: (open: boolean) => void; summary: ReactNode;
  body: SectionBodies[SectionId]; ctx: SectionCtx; fixes: Fix[]; report: FixReport | null;
}) {
  const bodyId = `${domId}-body`;
  return (
    <section className={`insp-sec${open ? ' is-open' : ''}`} id={domId} aria-labelledby={`${domId}-h`} data-section={id}>
      <h3 className="insp-sec-h" id={`${domId}-h`}>
        <button type="button" className="insp-sec-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => onToggle(!open)}>
          <Icon name="chevron" size={14} className="insp-sec-chev" />
          <span className="insp-sec-text">
            <span className="insp-sec-line">
              <span className="insp-sec-title">{meta.title}</span>
              {fixes.length > 0 && <FixBadge fixes={fixes} report={report} invite={!open} />}
            </span>
            {!open && <span className="insp-sec-desc">{meta.desc}</span>}
          </span>
          {!open && summary != null && <span className="insp-sec-sum">{summary}</span>}
        </button>
        <InfoTip help={meta.help} label={meta.title} />
      </h3>
      {open && (
        <div className="insp-sec-body" id={bodyId}>
          <ErrorBoundary>
            <Suspense fallback={<SectionSkeleton />}>
              <Body {...ctx} />
            </Suspense>
          </ErrorBoundary>
        </div>
      )}
    </section>
  );
}

export function SectionSkeleton() {
  return (
    <div className="insp-skel" role="status" aria-live="polite">
      <span className="visually-hidden">Loading</span>
      <div className="skel skel-line" />
      <div className="skel skel-line is-short" />
      <div className="skel skel-block" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Header pieces
// ---------------------------------------------------------------------------

function PlainTitle({ title }: { title: string }) {
  return <h2 className="insp-title">{title}</h2>;
}

/** "J2" and the editable joint name. */
function JointTitle({ joint: j, index: i }: { joint: ArmJoint; index: number }) {
  const { updateArm } = useStore();
  const nameRef = useRef<HTMLInputElement>(null);
  const label = `J${i + 1}`;
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id !== j.id) return;
      window.setTimeout(() => { nameRef.current?.focus(); nameRef.current?.select(); }, 40);
    };
    window.addEventListener(RENAME_EVENT, on);
    return () => window.removeEventListener(RENAME_EVENT, on);
  }, [j.id]);
  return (
    <h2 className="insp-title">
      <span className="insp-jpos">{label}</span>
      <input ref={nameRef} id={`insp-name-${j.id}`} className="insp-name" type="text" value={j.name} maxLength={40} autoComplete="off" spellCheck={false}
        placeholder={MOTION_LABEL[j.motion].toLowerCase()} aria-label={`Name of ${label}`} title="Click to rename this joint"
        onChange={(e) => updateArm((x) => patchJoint(x, j.id, { name: e.target.value }))}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }} />
      <InfoTip help={HELP.jointName} label="Joint name" />
    </h2>
  );
}

/** What kind of joint it is, in words, with a way to change it (the choices sit in Joint & link). */
function JointType({ joint: j }: { joint: ArmJoint }) {
  const { openSection } = useStore();
  const does = j.motion === 'yaw' ? 'turns around a vertical axis' : j.motion === 'pitch' ? 'swings up and down' : 'twists along the link';
  return (
    <p className="insp-type">
      {MOTION_LABEL[j.motion]} joint: it {does}, driven by {j.drive === 'servo' ? 'a servo' : 'a cycloidal gearbox'}.{' '}
      <button type="button" className="linkish" onClick={() => openSection('joint', j.id)}>Change</button>
    </p>
  );
}

/** The answer to "is it strong enough?" in plain words, with the most useful next step. */
function StatusCard({ kind, title, children, actions, pending }: { kind: StatusKind; title: string; children: ReactNode; actions?: ReactNode; pending?: boolean }) {
  return (
    <div className={`insp-status-card insp-badge-${kind}${pending ? ' is-pending' : ''}`} role="status" aria-live="polite" tabIndex={-1}>
      <strong className="insp-status-title">{title}</strong>
      <p className="insp-status-text">{children}</p>
      {actions && <div className="insp-status-actions">{actions}</div>}
    </div>
  );
}

export type { SlotModel };
