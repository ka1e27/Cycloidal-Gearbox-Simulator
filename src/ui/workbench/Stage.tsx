// Centre stage of the workbench (CLAUDE.md Addition 10): tabs 3D arm | Schematic | Disc | Summary. Every view loads on
// demand with a skeleton. The 3D arm is the Pose Explorer filling the stage; clicking a joint in it selects that joint.
import { lazy, Suspense, useRef, type KeyboardEvent } from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { OldTorqueNote } from '../components/ArmProblem';
import { Button, Notice } from '../components/primitives';
import { plainError } from '../plainError';
import { CUSTOM, type Slot } from '../session';
import { useStore } from '../store';
import { useSlotModel } from '../screens/GearboxScreen';
import { STAGE_TABS, sectionOfError, type StageTab } from './wbState';
import { selectionLabel } from './sections';

const PoseStage = lazy(() => import('../viz/PoseExplorer').then((m) => ({ default: m.PoseStage })));
const ArmDiagram = lazy(() => import('../viz/ArmDiagram').then((m) => ({ default: m.ArmDiagram })));
const DiscAndCharts = lazy(() => import('./DiscViews').then((m) => ({ default: m.DiscAndCharts })));
const JointsSummary = lazy(() => import('../screens/JointsScreen').then((m) => ({ default: m.JointsSummary })));

/** Preload the stage views and heavy sections when the browser is idle, so switching feels instant. */
export function prefetchWorkbench(): void {
  void import('../viz/PoseExplorer').catch(() => {});
  void import('../arm3d/scene').catch(() => {});
  void import('../viz/ArmDiagram').catch(() => {});
  void import('./DiscViews').catch(() => {});
  void import('../screens/JointsScreen').catch(() => {});
  void import('../screens/AdvisorScreen').catch(() => {});
  void import('../screens/SolverPanel').catch(() => {});
  void import('../components/ExportDxfPanel').catch(() => {});
}

export function StageSkeleton({ label = 'Loading the view' }: { label?: string }) {
  return (
    <div className="stage-skel" role="status" aria-live="polite">
      <span className="visually-hidden">{label}</span>
      <div className="skel skel-stage" />
    </div>
  );
}

/** `narrow`: a phone has its own Summary tab at the bottom, so the stage leaves that one out. */
export function Stage({ showTabs = true, narrow = false }: { showTabs?: boolean; narrow?: boolean }) {
  const { state, setStage } = useStore();
  const tab = state.wb.stage;
  const tabs = narrow && tab !== 'summary' ? STAGE_TABS.filter((t) => t.id !== 'summary') : STAGE_TABS;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === tab);
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = tabs.length - 1;
    if (n < 0) return;
    e.preventDefault();
    setStage(tabs[n].id);
    refs.current[n]?.focus();
  };
  return (
    <section className="stage" aria-label="Stage">
      {showTabs && (
        <div className="stage-tabs" role="tablist" aria-label="Stage view" onKeyDown={onKey}>
          {tabs.map((t, i) => (
            <button key={t.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`stage-tab-${t.id}`}
              aria-selected={tab === t.id} aria-controls="stage-panel" tabIndex={tab === t.id ? 0 : -1}
              className={`stage-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => setStage(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div className={`stage-panel stage-${tab}`} id="stage-panel" role="tabpanel" aria-labelledby={`stage-tab-${tab}`}>
        <ErrorBoundary key={tab}>
          <Suspense fallback={<StageSkeleton />}>
            <StageView tab={tab} />
          </Suspense>
        </ErrorBoundary>
      </div>
    </section>
  );
}

function StageView({ tab }: { tab: StageTab }) {
  const { state, selectItem, setStage } = useStore();
  const sel = state.wb.sel;
  if (tab === '3d') return <PoseStage selectedId={sel} onSelectJoint={(id) => selectItem(id)} />;
  if (tab === 'schematic') {
    return (
      <div className="stage-scroll stage-schematic-inner">
        <ArmDiagram arm={state.arm} />
      </div>
    );
  }
  if (tab === 'summary') return <div className="stage-scroll"><JointsSummary /></div>;
  // disc: the selected cycloidal joint or Custom
  const joint = state.arm.joints.find((j) => j.id === sel);
  const slot: Slot | null = sel === CUSTOM ? CUSTOM : joint && joint.drive === 'cycloidal' ? joint.id : null;
  if (!slot) {
    return (
      <div className="stage-msg">
        <p className="stage-msg-title">No disc to show for {selectionLabel(state, sel)}</p>
        <p className="muted">{joint ? 'A servo drives this joint directly, so it has no gearbox and no disc.' : 'The arm settings have no gearbox of their own.'} Pick a joint with a gearbox to see its disc turn.</p>
        <p><Button size="sm" variant="secondary" onClick={() => setStage('3d')}>Show the 3D arm</Button></p>
      </div>
    );
  }
  return <DiscStage slot={slot} />;
}

function DiscStage({ slot }: { slot: Slot }) {
  const { state, u, openSection } = useStore();
  const { model } = useSlotModel(slot);
  if (!model.result.valid) {
    const msg = model.result.errors[0] ?? 'Some values are missing.';
    return (
      <div className="stage-msg is-error">
        <Notice kind="error" title="The disc cannot be drawn yet"
          actions={<Button size="sm" variant="primary" onClick={() => openSection(sectionOfError(msg, slot), slot)}>Show me what to change</Button>}>
          {u.text(plainError(msg))}
        </Notice>
      </div>
    );
  }
  return (
    <div className="stage-scroll">
      <h2 className="stage-caption">{selectionLabel(state, slot)}: disc and charts</h2>
      <OldTorqueNote slot={slot} />
      <DiscAndCharts model={model} layout="stage" />
    </div>
  );
}
