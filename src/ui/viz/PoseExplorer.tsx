// Pose explorer (CLAUDE.md Additions 9 and 10): a movable 3D arm with the static gravity load at the chosen pose, filling the
// workbench stage. Display only: every gearbox check keeps using the worst case (arm straight out). The arm is a detailed 3D
// model of the user's own gearboxes and links (ArmModel.tsx); labels, marks and the areas that take the pointer are an SVG on
// top of it in the same orthographic camera. Without WebGL, or when the user prefers it, the SVG draws a simple arm itself.
// The live angles, camera and toggles come from the workbench's PoseLiveProvider (shared with the inspector's slider).
import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode, type RefObject,
} from 'react';
import {
  computePose, clampPose, hasLimits, jointLabel, jointLimits, posePreset,
  type ArmInputs, type ArmResult, type PosePresetName, type PoseResult, type PoseStatus,
} from '../../calc';
import { Button, Icon, Segmented } from '../components/primitives';
import { InfoTip } from '../components/InfoTip';
import { ArmProblem } from '../components/ArmProblem';
import { JointTag } from '../components/JointTag';
import { refocus } from '../components/refocus';
import { DASH } from '../format';
import { HELP } from '../help';
import { useStore } from '../store';
import { patchJoint } from '../armEdit';
import { SEG_S, glide, sweepAngles, sweepPoses, usePoseLive } from '../workbench/poseLive';
import { plainStatus, type JointStatus } from '../workbench/status';
import { useJointStatuses } from '../workbench/useStatuses';
import { ballsAt, bodyFrames, drumsOf, type ArmPlan, type Ball } from '../arm3d/plan';
import type { Look, TurnRing } from '../arm3d/scene';
import { ArmModel, canShowModel, loadArmModel, useArmModel, useArmPlan, type ModelPhase } from './ArmModel';
import { MODEL_TOKENS, forceColor, forceStops } from './colors';
import { type Box } from './armLayout';
import { JointSlider } from './JointSlider';
import { LABEL_H, placePoseLabels, type PoseLabelReq } from './poseLabels';
import {
  ZOOM_MAX, ZOOM_MIN, add, applyZoomPan, basis, cross, cylinder, cylinderBox, cylinderExit, discEllipse, dot, fitAbout, fitFrame,
  knobDir, len, lerpFrame, perpRef, planeAngle, prism, project, projectDir, rimOf, ringPoints, scl, sub, unit, viewNameOf, zoomAbout, zoomPanFor,
  type Camera, type Cyl, type Ellipse, type Frame, type V3, type ViewName, type ZoomPan,
} from './view3d';

const RAD = Math.PI / 180;
const LINK_W = 11; // px, before the size factor
const SEG_PX = 34; // links are cut into pieces about this long on screen, each depth-sorted on its own
const LIGHT = { x: -0.5, y: -0.86 }; // screen direction toward the light (y down): tubes and housings are lit from the upper left
const LIGHT3: V3 = unit([LIGHT.x, -LIGHT.y, 0.75]); // the same light for flat faces, in view space (right, up, toward the viewer)
const PAD = 40; // px kept free around the simple arm when it is framed (from the joint centres)
const MODEL_PAD = 24; // the same around the detailed model (from its surface)
const TURN_PAD = 14; // the same while a joint is turned by hand: the arm may come closer to the edge before the view gives way
const TURN_MIN = 0.6; // and the view shrinks no further than this under the pointer; what sticks out comes back on release
const NARROW = 580; // px: a stage narrower than this keeps its toolbar on one row (view, zoom and extras go into one menu)
const FILL_OV = 0.75; // px each piece's colour fill runs past its ends
const EDGE_OV = 0.15; // px each piece's outline runs past its ends (less than the fill)
const HIT_MIN = 13; // px: a joint can always be taken hold of within this radius, however small it looks
const CLICK_PX = 4; // a press on a joint that moves less than this is a click (select), not a drag (rotate)
const PRESETS: { key: PosePresetName; label: string; title: string }[] = [
  { key: 'ready', label: 'Ready pose', title: 'Upper arm up, forearm out' },
  { key: 'straight', label: 'Straight out (worst)', title: 'The pose every gearbox is checked for' },
  { key: 'folded', label: 'Folded', title: 'Tucked in' },
  { key: 'reachUp', label: 'Reaching up', title: 'Everything points up' },
];
const VIEW_OPTIONS: { value: ViewName | 'custom'; label: string; title: string }[] = [
  { value: 'iso', label: '3D', title: 'Three-quarter view' },
  { value: 'side', label: 'Side', title: 'Looking along the pitch axes (like the schematic)' },
  { value: 'front', label: 'Front', title: 'Looking back along the arm' },
  { value: 'top', label: 'Top', title: 'Looking down' },
];
const pct = (u: number | null) => (u == null ? DASH : `${Math.round(u * 100)}%`);
const STATUS_TEXT: Record<PoseStatus, string> = { ok: 'OK', marginal: 'near its limit', fail: 'over its limit', none: 'N/A' };
const STATUS_CLASS: Record<PoseStatus, string> = { ok: 'ok', marginal: 'marginal', fail: 'fail', none: 'neutral' };
const STATUS_TOKEN = { ok: 'ok', marginal: 'warn', fail: 'bad', none: 'ink-2' } as const satisfies Record<PoseStatus, string>;

export { usePrefersReducedMotion } from '../workbench/poseLive';

type DragKind = 'orbit' | 'joint' | 'pan' | 'pinch';
type Drag =
  | { kind: 'orbit'; x: number; y: number; cam: Camera; id: number }
  | { kind: 'pan'; x: number; y: number; zp: ZoomPan; id: number }
  | { kind: 'pinch'; d0: number; mx: number; my: number; zp: ZoomPan }
  | { kind: 'joint'; i: number; jid: string; method: 'plane' | 'knob'; prevPhi: number | null; x: number; y: number; x0: number; y0: number; moved: boolean; acc: number; id: number };

/** Width and height of an element (the stage figure fills its box). */
function useSize<T extends HTMLElement>(initial: { w: number; h: number }): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      const w = Math.max(160, Math.floor(r.width));
      const h = Math.max(200, Math.floor(r.height));
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', read);
      return () => window.removeEventListener('resize', read);
    }
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

/**
 * The 3D arm filling the stage. One toolbar on top (pose and Play on the left; camera view, zoom and the "Show" menu on
 * the right), a legend strip at the bottom that explains the colours, and the per-joint loads table in a drawer under
 * the view (closed by default). The first visit also shows how to move the arm.
 */
export function PoseStage({ selectedId, onSelectJoint, anglesOpen = false }: {
  /** Joint highlighted in the view (the workbench selection) */
  selectedId?: string | null;
  /** A joint was clicked (not dragged) in the view */
  onSelectJoint?: (id: string) => void;
  /** Start with the "All angles" popover open */
  anglesOpen?: boolean;
}) {
  const { state, arm: armRes } = useStore();
  const a = state.arm;
  if (!armRes.valid || a.joints.length === 0) {
    return (
      <div className="pz-stage pz-stage-empty">
        <ArmProblem title="The arm cannot be drawn yet" errors={armRes.errors} />
      </div>
    );
  }
  return <PoseStageBody arm={a} res={armRes} selectedId={selectedId ?? null} onSelectJoint={onSelectJoint} anglesOpen={anglesOpen} />;
}

function PoseStageBody({ arm, res, selectedId, onSelectJoint, anglesOpen }: {
  arm: ArmInputs; res: ArmResult; selectedId: string | null; onSelectJoint?: (id: string) => void; anglesOpen: boolean;
}) {
  const { resolvedTheme, state, patchWb, updateArm, dispatch } = useStore();
  const live = usePoseLive();
  const {
    angles, cam, setCam, showView, viewTarget, zp, setZp, weights, setWeights, plain, setPlain, inside, setInside, playing, setPlaying, stop, setStop,
    note, setNote, reduced, setOne, applyPreset, poseTarget, holdStill,
  } = live;
  const phase = useArmModel(!plain);
  const plan = useArmPlan(!plain && phase !== 'off');
  const statuses = useJointStatuses();
  const joints = arm.joints;
  const uid = useId().replace(/:/g, '');
  const [dragging, setDragging] = useState<DragKind | null>(null);
  const [showAngles, setShowAngles] = useState(anglesOpen);
  const [showMenu, setShowMenu] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const drawer = state.wb.drawer;

  const pose = useMemo(() => computePose(arm, angles, res), [arm, res, angles]);
  const [figRef, size] = useSize<HTMLDivElement>({ w: 720, h: 520 });
  const W = size.w;
  const H = size.h;
  // room kept for the overlay controls, measured (they wrap to more rows on a narrow stage)
  const trRef = useRef<HTMLDivElement>(null);
  const blRef = useRef<HTMLDivElement>(null);
  const [insets, setInsets] = useState({ top: 50, bottom: 40 });
  useLayoutEffect(() => {
    const read = () => {
      const top = (trRef.current?.offsetHeight ?? 32) + 16;
      const bottom = (blRef.current?.offsetHeight ?? 30) + 16;
      setInsets((v) => (v.top === top && v.bottom === bottom ? v : { top, bottom }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    if (trRef.current) ro.observe(trRef.current);
    if (blRef.current) ro.observe(blRef.current);
    return () => ro.disconnect();
  }, []);
  // the arm's on-screen bounds at the current pose, written by the drawing on every render
  const armBox = useRef<{ x1: number; x2: number; y1: number; y2: number } | null>(null);
  /** +/- zoom about the arm's on-screen centre (the view centre when the arm is off-screen), so it never drifts out. */
  const zoomBy = (k: number) => setZp((z) => {
    const bx = armBox.current;
    const cx = bx ? (bx.x1 + bx.x2) / 2 : W / 2;
    const cy = bx ? (bx.y1 + bx.y2) / 2 : H / 2;
    const on = bx && cx >= 0 && cx <= W && cy >= 0 && cy <= H;
    return zoomAbout(z, k, on ? cx : W / 2, on ? cy : H / 2, W, H);
  });
  /** Fit: back to the frame that always holds the whole arm (the camera direction stays). */
  const fit = () => showView(null);

  const worst = pose.worstJoint;
  const worstUtil = worst >= 0 ? pose.joints[worst].util ?? 0 : 0;
  const worstText = worstUtil >= 0.005 ? `Highest: J${worst + 1}, at ${pct(worstUtil)} of its design torque` : 'Almost none: the arm is balanced over its joints';
  // the pose shown right now, when it is one of the presets (within half a degree)
  const presetNow: PosePresetName | 'own' = poseTarget ?? PRESETS.find((q) => {
    const want = clampPose(joints, posePreset(joints, q.key)).angles;
    return want.every((v, i) => Math.abs(v - angles[i]) < 0.5);
  })?.key ?? 'own';
  const viewNow: ViewName | 'custom' = viewTarget ?? viewNameOf(cam) ?? 'custom';
  const pickView = (v: ViewName | 'custom') => { if (v !== 'custom') showView(v); };
  const narrow = W < NARROW;
  // the first turn of a joint or of the view answers the "how to move it" line, so it goes away by itself
  const moved = () => { if (!state.hintsSeen.arm3d) dispatch({ type: 'hint', key: 'arm3d' }); };
  const selIndex = selectedId ? joints.findIndex((j) => j.id === selectedId) : -1;
  const drawerId = `${uid}-drawer`;
  const anglesId = `${uid}-angles`;

  // the angle sliders open from the menu, so the focus goes to the first one, and back to the menu button when they close
  const toAngles = (open: boolean) => {
    setShowAngles(open);
    refocus(() => (open ? document.getElementById(anglesId)?.querySelector<HTMLElement>('input[type="range"]') : null) ?? menuBtn.current);
  };
  // Escape closes the angles popover
  useEffect(() => {
    if (!showAngles) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setShowAngles(false); refocus(() => menuBtn.current); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showAngles]);

  return (
    <div className="pz-stage">
      <div className="pz-figwrap" ref={figRef}>
        <PoseSvg
          arm={arm} pose={pose} cam={cam} zp={zp} W={W} H={H} uid={uid} theme={resolvedTheme} weights={weights} dragging={dragging}
          playing={playing} stop={stop} armBox={armBox} selected={selIndex} statuses={statuses}
          insets={insets} reduced={reduced} plan={plan} ready={phase === 'ready'} inside={inside} angles={angles}
          onOrbit={(c) => { moved(); setCam(c); }}
          onZoomPan={setZp}
          onJoint={(i, deg) => {
            moved();
            const L = jointLimits(joints[i]);
            const lim = hasLimits(joints[i]);
            setOne(i, deg);
            setStop(lim && deg < L.min - 1e-9 ? { i, side: 'min' } : lim && deg > L.max + 1e-9 ? { i, side: 'max' } : null);
          }}
          onClickJoint={(i) => { const j = joints[i]; if (j) onSelectJoint?.(j.id); }}
          onDragState={(d) => { setDragging(d); if (d) { setPlaying(false); holdStill(); } if (!d) setStop(null); if (d === 'joint') setNote(null); }}
        />

        <div className="pz-bar" ref={trRef}>
          <div className="pz-bar-l">
            <label className="pz-pose">
              <span className="sf-box">
                <select className="sf-select" aria-label="Arm pose" value={presetNow} onChange={(e) => applyPreset(e.target.value as PosePresetName | 'random')} title="Show the arm in a typical pose">
                  {PRESETS.map((q) => <option key={q.key} value={q.key} title={q.title}>{q.label}</option>)}
                  <option value="random">Random pose</option>
                  {presetNow === 'own' && <option value="own" disabled>Your own pose</option>}
                </select>
                <Icon name="chevron" size={14} className="sf-chevron" />
              </span>
            </label>
            <Button size="sm" variant="secondary" icon={playing ? 'pause' : 'play'} aria-pressed={playing}
              aria-label={playing ? 'Pause the animation' : 'Animate the arm through its poses'}
              title={playing ? 'Pause' : reduced ? 'Step through the poses (reduced motion is on)' : 'Move the arm smoothly through its poses'}
              onClick={() => { if (!playing) fit(); setPlaying((x) => !x); }} />
          </div>
          <div className="pz-bar-r">
            {!narrow && (
              <Segmented<ViewName | 'custom'> value={viewNow} onChange={pickView} label="Camera view" size="sm" options={VIEW_OPTIONS} />
            )}
            {!narrow && <ZoomButtons zoom={zp.zoom} zoomBy={zoomBy} fit={fit} />}
            <ViewMenu open={showMenu} setOpen={setShowMenu} trigger={menuBtn} label={narrow ? 'View' : 'Show'} weights={weights} setWeights={setWeights}
              angles={showAngles} setAngles={toAngles} anglesId={anglesId} phase={phase} plain={plain} setPlain={setPlain} inside={inside} setInside={setInside}
              onReset={() => { showView('iso'); applyPreset('ready'); }}>
              {narrow && (
                <div className="pz-menu-cam">
                  <Segmented<ViewName | 'custom'> value={viewNow} onChange={pickView} label="Camera view" size="sm" fullWidth options={VIEW_OPTIONS} />
                  <ZoomButtons zoom={zp.zoom} zoomBy={zoomBy} fit={fit} />
                </div>
              )}
            </ViewMenu>
            <InfoTip help={HELP.view3d} label="the 3D view" />
          </div>
        </div>

        <div className="pz-foot" ref={blRef}>
          {!state.hintsSeen.arm3d && <p className="pz-howto" role="note">Drag a joint to turn it. Drag the background to look around.</p>}
          <StageLegend theme={resolvedTheme} weights={weights} flagged={statuses.some(needsWork)} />
          {note && <p className="pz-note small" role="status">{note}</p>}
        </div>

        {showAngles && (
          <div className="pz-angles popover" id={anglesId} role="dialog" aria-label="All joint angles"
            style={{ bottom: insets.bottom, maxHeight: Math.max(160, H - insets.bottom - insets.top) }}>
            <div className="pz-angles-head">
              <strong className="small">Joint angles <span className="muted">(display only)</span></strong>
              <button type="button" className="icon-btn" aria-label="Close joint angles" onClick={() => toAngles(false)}>×</button>
            </div>
            <div className="pz-sliders">
              {joints.map((j, i) => (
                <JointSlider key={j.id} joint={j} index={i} uid={uid} angle={angles[i]} atStop={stop?.i === i ? stop.side : null}
                  onAngle={(d) => { setPlaying(false); setOne(i, d); }}
                  onLimits={(lim) => updateArm((x) => patchJoint(x, j.id, { limits: lim }))} />
              ))}
            </div>
          </div>
        )}
      </div>

      <section className={`pz-drawer${drawer ? ' is-open' : ''}`} aria-label="Pose loads">
        <h3 className="pz-drawer-h">
          <button type="button" className="pz-drawer-toggle" aria-expanded={drawer} aria-controls={drawerId} onClick={() => patchWb({ drawer: !drawer })}>
            <span className="pz-drawer-title">Loads in this pose</span>
            <span className={`pz-drawer-sum st st-${worst >= 0 ? STATUS_CLASS[pose.joints[worst].status] : 'neutral'}`}>
              <i className="st-sq" aria-hidden="true" /><span>{worstText}</span>
            </span>
            <span className="pz-drawer-chev" aria-hidden="true">{drawer ? '▾' : '▴'}</span>
          </button>
        </h3>
        {drawer && (
          <div className="pz-drawer-body" id={drawerId}>
            <PoseTable arm={arm} res={res} pose={pose} angles={angles} />
            <FigLegend pose={pose} theme={resolvedTheme} />
            <p className="card-foot muted small">
              This is only the weight of the arm in the pose you see. The gearbox checks always use the worst pose, whatever the joint limits, and
              add the torque it takes to speed the joint up (α·I). A positive torque pushes in the joint’s + direction, which lifts the link of a pitch joint.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

/** A joint whose gearbox (or servo) is near or over its limit: it gets a "!" in the view. */
const needsWork = (st: JointStatus | undefined): boolean => !!st && (st.kind === 'marginal' || st.kind === 'fail');

function ZoomButtons({ zoom, zoomBy, fit }: { zoom: number; zoomBy: (k: number) => void; fit: () => void }) {
  return (
    <div className="pz-zoom" role="group" aria-label="Zoom">
      <button type="button" className="icon-btn pz-zbtn" onClick={() => zoomBy(1 / 1.25)} disabled={zoom <= ZOOM_MIN + 1e-9} aria-label="Zoom out" title="Zoom out">−</button>
      <button type="button" className="icon-btn pz-zbtn" onClick={() => zoomBy(1.25)} disabled={zoom >= ZOOM_MAX - 1e-9} aria-label="Zoom in" title="Zoom in">+</button>
      <button type="button" className="icon-btn pz-zbtn" onClick={fit} aria-label="Fit the arm in view" title="Fit the arm in view"><Icon name="fit" size={15} /></button>
    </div>
  );
}

/**
 * Menu of the 3D view: the extras that would crowd the picture by default (weight arrows, joint sliders, reset). On a
 * narrow stage it also holds the camera view and the zoom (`children`), so the toolbar stays on one row.
 */
function ViewMenu({
  open, setOpen, trigger, label, weights, setWeights, angles, setAngles, anglesId, phase, plain, setPlain, inside, setInside, onReset, children,
}: {
  open: boolean; setOpen: (o: boolean) => void; trigger: RefObject<HTMLButtonElement | null>; label: string; weights: boolean; setWeights: (v: boolean) => void;
  angles: boolean; setAngles: (v: boolean) => void; anglesId: string; phase: ModelPhase; plain: boolean; setPlain: (v: boolean) => void;
  inside: boolean; setInside: (v: boolean) => void; onReset: () => void; children?: ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // like the other menus: opening it moves the focus in, the arrow keys go through the entries, Escape goes back
  const step = (e: RKeyboardEvent) => {
    if (e.defaultPrevented || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const list = Array.from(box.current?.querySelectorAll<HTMLButtonElement>('.menu-item') ?? []);
    const k = list.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    list[(k + (e.key === 'ArrowDown' ? 1 : k < 0 ? 0 : -1) + list.length) % list.length]?.focus();
  };
  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => box.current?.querySelector<HTMLElement>('button:not(:disabled):not([tabindex="-1"])')?.focus(), 0);
    const onDown = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, setOpen, trigger]);
  const item = (text: string, on: boolean, act: () => void, extra?: { 'aria-controls'?: string }, note?: string) => (
    <button type="button" aria-pressed={on} className="menu-item" onClick={act} {...extra}>
      <span className={`pz-check${on ? ' is-on' : ''}`} aria-hidden="true">{on ? '✓' : ''}</span><span>{text}{note && <small>{note}</small>}</span>
    </button>
  );
  const failed = !plain && phase === 'off';
  return (
    <div className="pz-show" ref={wrap} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={trigger} type="button" className="btn btn-secondary btn-sm" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)} title={children ? 'Camera view, zoom, see inside, arrows, joint sliders' : 'See inside the gearboxes, arrows, joint sliders'}>
        {label} <Icon name="chevron" size={12} />
      </button>
      {open && (
        <div id={menuId} ref={box} className="popover menu pz-show-menu" role="dialog" aria-label="3D view options" onKeyDown={step}>
          {children}
          {canShowModel() && item('Detailed 3D model', !plain && !failed, () => (failed ? void loadArmModel() : setPlain(!plain)), undefined,
            failed ? 'It could not be loaded. Select it to try again.' : undefined)}
          {!plain && phase === 'ready' && item('See inside the gearboxes', inside, () => setInside(!inside))}
          {item('Weight and torque arrows', weights, () => setWeights(!weights))}
          {item('Joint angle sliders', angles, () => { setAngles(!angles); setOpen(false); }, { 'aria-controls': anglesId })}
          <div className="menu-sep" role="separator" />
          <button type="button" className="menu-item" onClick={() => { onReset(); setOpen(false); refocus(() => trigger.current); }}>
            <span className="pz-check" aria-hidden="true" />Reset the view and pose
          </button>
        </div>
      )}
    </div>
  );
}

/** One line that says what the colours in the 3D view mean. */
function StageLegend({ theme, weights, flagged }: { theme: 'light' | 'dark'; weights: boolean; flagged: boolean }) {
  const stops = forceStops(theme);
  return (
    <div className="pz-key-strip">
      <span className="pz-key-group">
        <span className="pz-key-name">Load in this pose</span>
        <span className="pz-key"><i className="st-sq pz-key-ok" />OK</span>
        <span className="pz-key"><i className="st-sq pz-key-marginal" />near</span>
        <span className="pz-key"><i className="st-sq pz-key-fail" />over</span>
      </span>
      <span className="pz-key-group">
        <span className="pz-key-name">Bending</span>
        <span className="muted">low</span>
        <span className="legend-bar" style={{ background: `linear-gradient(90deg, ${stops.join(', ')})` }} />
        <span className="muted">high</span>
      </span>
      {flagged && <span className="pz-key-group"><b className="pz-key-flag" aria-hidden="true">!</b><span>check this joint</span></span>}
      {weights && <span className="pz-key-group"><span aria-hidden="true">↓</span>weight</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The 3D drawing
// ---------------------------------------------------------------------------

interface SvgProps {
  arm: ArmInputs; pose: PoseResult; cam: Camera; zp: ZoomPan; W: number; H: number; uid: string; theme: 'light' | 'dark';
  /** Weight arrows at the masses and the direction each joint pushes */
  weights: boolean;
  dragging: DragKind | null;
  /** The sweep is running: the whole sweep is framed, so the picture stands still under it */
  playing: boolean;
  /** Receives the arm's on-screen bounds (joints, link ends, tip) every render */
  armBox: { current: { x1: number; x2: number; y1: number; y2: number } | null };
  /** A joint being dragged against one of its limits */
  stop: { i: number; side: 'min' | 'max' } | null;
  /** Index of the selected joint (ringed), or -1 */
  selected: number;
  /** Gearbox / servo status of each joint: one that needs work gets a "!" */
  statuses: JointStatus[];
  /** Screen space kept clear for the overlay controls when framing the arm, px */
  insets?: { top: number; bottom: number };
  /** Reduced motion: the frame jumps instead of gliding */
  reduced: boolean;
  /** Sizes of the detailed model, or null for the simple drawing */
  plan: ArmPlan | null;
  /** The detailed model is ready to be shown (until then the simple drawing stands in, with the model's sizes) */
  ready: boolean;
  /** The covers of the gearboxes are see-through */
  inside: boolean;
  /** Joint angles the pose was computed from */
  angles: number[];
  /** A joint was pressed and released without moving (a click) */
  onClickJoint: (i: number) => void;
  onOrbit: (c: Camera) => void;
  onZoomPan: (z: ZoomPan) => void;
  onJoint: (i: number, deg: number) => void;
  onDragState: (d: DragKind | null) => void;
}

const clean = (x: number) => (Number.isFinite(x) && x > 0 ? Math.min(x, 1e7) : 0);
/** Bending moment of a link at a fraction t of its length, N*m */
const bendingAt = (lk: PoseResult['links'][number], t: number): number =>
  (t <= 0.5 ? lk.Mroot_Nm + (lk.Mmid_Nm - lk.Mroot_Nm) * (t / 0.5) : lk.Mmid_Nm + (lk.Mend_Nm - lk.Mmid_Nm) * ((t - 0.5) / 0.5));
const pts2 = (list: { x: number; y: number }[]) => list.map((q) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`).join(' ');

function PoseSvg({
  arm, pose, cam, zp, W, H, uid, theme, weights, dragging, playing, stop, armBox, selected, statuses, insets, reduced, plan, ready, inside, angles,
  onOrbit, onZoomPan, onJoint, onClickJoint, onDragState,
}: SvgProps) {
  const { u } = useStore();
  const svgRef = useRef<SVGSVGElement>(null);
  const joints = arm.joints;
  const b = useMemo(() => basis(cam), [cam]);
  // the joint under the mouse, and the joint being pressed or turned: its link lights up and a ring shows how it turns
  const [hover, setHover] = useState(-1);
  const [grab, setGrab] = useState(-1);
  const hot = grab >= 0 ? grab : hover;

  // ---- sizes (world mm) ----
  const L = joints.map((j) => clean(j.length_mm));
  const total = L.reduce((s, x) => s + x, 0);
  const S = Math.max(total, 100);
  const p = joints.findIndex((j) => j.motion === 'pitch');
  const colH = p < 0 ? total : L.slice(0, p).reduce((s, x) => s + x, 0);
  const R = p < 0 ? 0 : total - colH;
  const yawBase = joints[0].motion === 'yaw';
  const baseR = 0.07 * S;
  const turnH = yawBase ? 0.035 * S : 0;
  // The turntable is drawn a little below joint 1, on its own vertical axis (where a joint sits along its axis changes no
  // torque), so a shoulder right above the base is not buried in it; a bracket carries the shoulder. A riser needs none.
  const standH = !plan && yawBase && joints.length > 1 ? Math.max(0, 0.055 * S - L[0]) : 0;
  const plateH = plan ? plan.base.plate : 0.02 * S;
  const pedestal = yawBase ? 0 : 0.06 * S;
  const zG = plan ? plan.base.z : -(standH + turnH + plateH + pedestal);
  const plateR = plan ? plan.base.half * 1.2 : baseR * 1.35;
  const model = ready ? plan : null; // the detailed model is on screen
  /** The first joint turns the whole arm about a vertical axis: its housing lies flat above the ground plate. */
  const flatBase = plan ? plan.joints[0].kind === 'inline' : yawBase;
  const G = Math.max(R, 0.35 * S, plateR * 1.6) * 1.25;
  // grid step: a nice number in the display unit, about 8 cells across
  const gridStep = useMemo(() => {
    const raw = u.toDisplay('length', (2 * G) / 8);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const m = raw / mag;
    const nice = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * mag;
    return u.fromDisplay('length', nice);
  }, [G, u]);
  const Gr = Math.ceil(G / gridStep) * gridStep;

  // Framing. Normally: the base, the ready pose and the current pose, so the arm fills the view. While a joint is turned
  // by hand, the frame it started with, shrunk a little about that joint when the arm swings out of it, so the link stays under
  // the pointer. During the sweep: everything the sweep reaches. A change of mode glides. Zoom and pan sit on top of it.
  const point = (c: V3): Ball => ({ c, r: 0 });
  const baseBalls = useMemo<Ball[]>(() => (plan ? [] : ([[0, 0, zG], [plateR, 0, zG], [-plateR, 0, zG], [0, plateR, zG], [0, -plateR, zG], [0, 0, colH]] as V3[]).map(point)), [plan, zG, plateR, colH]);
  const reachOf = (at: number[]): Ball[] => {
    if (plan) return ballsAt(plan, bodyFrames(plan, at));
    const q = computePose(arm, at);
    return [...q.joints.map((j) => point(j.pos_mm as V3)), point(q.tip_mm as V3)];
  };
  const readyBalls = useMemo(() => reachOf(clampPose(joints, posePreset(joints, 'ready')).angles), [arm, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const sweepBalls = useMemo(() => {
    if (!playing) return [];
    const keys = sweepPoses(joints);
    return Array.from({ length: 48 }, (_, k) => reachOf(clampPose(joints, sweepAngles(joints, keys, (k / 48) * SEG_S * keys.length)).angles)).flat();
  }, [playing, arm, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const poseBalls = useMemo(() => reachOf(angles), [arm, plan, angles]); // eslint-disable-line react-hooks/exhaustive-deps
  const rims = (list: Ball[]): V3[] => list.flatMap((q) => rimOf(b, q.c, q.r));
  const it = insets ?? { top: 0, bottom: 0 };
  const availH = Math.max(120, H - it.top - it.bottom);
  const lower = (q: Frame): Frame => ({ ...q, oy: q.oy + it.top });
  const fitted = lower(fitFrame(b, rims([...baseBalls, ...(playing ? sweepBalls : readyBalls), ...poseBalls]), W, availH, plan ? MODEL_PAD : PAD));
  const mode = grab >= 0 ? 'turn' : playing ? 'sweep' : 'rest';
  const lastMode = useRef(mode);
  const shown = useRef<Frame | null>(null); // the frame drawn last, before zoom and pan
  const turnFrom = useRef<Frame | null>(null); // the frame when the joint was grabbed
  const move = useRef<{ from: Frame; k: number } | null>(null);
  const stay = useRef(false); // the view was put back by hand (see onUp): nothing to glide
  const [, redraw] = useState(0);
  if (lastMode.current !== mode) {
    lastMode.current = mode;
    turnFrom.current = mode === 'turn' ? shown.current ?? fitted : null;
    move.current = mode === 'turn' || reduced || stay.current || !shown.current ? null : { from: shown.current, k: 0 };
    stay.current = false;
  }
  /** Where the housing of a joint sits: the first one lies below its joint centre, along its own axis. */
  const centreOf = (i: number): V3 => {
    const pj = pose.joints[i];
    if (plan) return add(pj.pos_mm as V3, scl(pj.axis as V3, plan.joints[i].shift));
    return i === 0 && yawBase ? [0, 0, -standH - turnH / 2] : (pj.pos_mm as V3);
  };
  let base = fitted;
  if (turnFrom.current && pose.joints[grab]) {
    base = fitAbout({ ...turnFrom.current, b }, centreOf(grab), rims(poseBalls), { x1: TURN_PAD, x2: W - TURN_PAD, y1: it.top + TURN_PAD, y2: it.top + availH - TURN_PAD }, TURN_MIN);
  } else if (move.current) base = lerpFrame(move.current.from, fitted, move.current.k);
  shown.current = base;
  const fittedRef = useRef(fitted);
  fittedRef.current = fitted;
  useEffect(() => {
    const m = move.current;
    if (!m) return;
    return glide(320, (k) => { m.k = k; redraw((n) => n + 1); }, () => { if (move.current === m) move.current = null; });
  }, [mode]);
  const f: Frame = applyZoomPan(base, zp, W, H);
  const frameRef = useRef(f);
  frameRef.current = f;
  const poseRef = useRef(pose);
  poseRef.current = pose;
  {
    // the arm's on-screen bounds for the zoom buttons and Fit: joints (with their symbol radius) and the tip
    let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
    pose.joints.forEach((pj) => { const q = project(f, pj.pos_mm as V3); x1 = Math.min(x1, q.x - 16); x2 = Math.max(x2, q.x + 16); y1 = Math.min(y1, q.y - 16); y2 = Math.max(y2, q.y + 16); });
    const t = project(f, pose.tip_mm as V3);
    x1 = Math.min(x1, t.x - 12); x2 = Math.max(x2, t.x + 12); y1 = Math.min(y1, t.y - 12); y2 = Math.max(y2, t.y + 12);
    armBox.current = Number.isFinite(x1) ? { x1, x2, y1, y2 } : null;
  }
  const zpRef = useRef(zp);
  zpRef.current = zp;

  // Joints, links and arrows are drawn in screen px. They grow with the stage and (more slowly) with the zoom, so a large
  // screen does not show a spindly arm. A joint's radius also grows a little with its mass.
  const K = Math.max(0.9, Math.min(1.35, Math.min(W, H) / 560)) * Math.sqrt(Math.max(0.5, Math.min(4, zp.zoom)));
  /** Width of link i on screen */
  const linkW = (i: number) => (plan ? Math.max(1.5, plan.links[i].d * f.scale) : LINK_W * K);
  const jm = joints.map((j) => clean(j.mass_g));
  const maxM = Math.max(1, ...jm);
  const rJ = jm.map((m) => (11 + 7 * Math.sqrt(m / maxM)) * K);
  /** px to mm and mm to px on screen */
  const mm = (n: number) => n / f.scale;
  const toPx = (n: number) => n * f.scale;

  // the housing of each joint: a cylinder about its axis (centre in the world, radius and half length in px)
  const Z: V3 = [0, 0, 1];
  const house = pose.joints.map((pj, i) => {
    const m = joints[i].motion;
    const c = centreOf(i);
    const a = pj.axis as V3;
    if (plan) return { c, a, r: Math.max(2, toPx(plan.joints[i].R)), h: Math.max(1, toPx(plan.joints[i].half)) };
    if (i === 0 && m === 'yaw') return { c, a: Z, r: Math.max(6, toPx(baseR)), h: Math.max(1.5, toPx(turnH / 2)) };
    if (m === 'pitch') return { c, a, r: rJ[i], h: rJ[i] * 0.6 };
    if (m === 'yaw') return { c, a, r: rJ[i], h: rJ[i] * 0.4 };
    return { c, a, r: Math.max(7.5 * K, rJ[i] * 0.8), h: 4 * K };
  });
  const houseRef = useRef(house);
  houseRef.current = house;

  // ---- pointer handling: orbit, pan, joint drag, two-finger pinch ----
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const toSvg = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return { x: 0, y: 0 };
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const capture = (e: RPointerEvent) => {
    try { svgRef.current?.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
  };
  const pinchState = () => {
    const pts = [...pointers.current.values()];
    const [a, c] = pts;
    return { d: Math.max(1, Math.hypot(c.x - a.x, c.y - a.y)), mx: (a.x + c.x) / 2, my: (a.y + c.y) / 2 };
  };
  /** Register a pointer; a second one turns any gesture into a pinch. Returns true when a pinch started. */
  const addPointer = (e: RPointerEvent) => {
    pointers.current.set(e.pointerId, toSvg(e));
    capture(e);
    if (pointers.current.size === 2) {
      const ps = pinchState();
      drag.current = { kind: 'pinch', d0: ps.d, mx: ps.mx, my: ps.my, zp: zpRef.current };
      setGrab(-1);
      onDragState('pinch');
      return true;
    }
    return false;
  };
  const startPan = (e: RPointerEvent) => {
    const { x, y } = toSvg(e);
    drag.current = { kind: 'pan', x, y, zp: zpRef.current, id: e.pointerId };
    onDragState('pan');
  };
  const startBackground = (e: RPointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    if (addPointer(e)) return;
    if (e.button === 1 || e.shiftKey) { startPan(e); return; }
    const { x, y } = toSvg(e);
    drag.current = { kind: 'orbit', x, y, cam, id: e.pointerId };
    onDragState('orbit');
  };
  const startJoint = (i: number) => (e: RPointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    e.stopPropagation();
    e.preventDefault();
    if (addPointer(e)) return;
    if (e.button === 1) { startPan(e); return; }
    const pj = poseRef.current.joints[i];
    const hs = houseRef.current[i];
    if (!pj || !hs) return;
    const fr = frameRef.current;
    const { x, y } = toSvg(e);
    const method = Math.abs(dot(pj.axis as V3, fr.b.toward)) >= 0.3 ? 'plane' : 'knob';
    let prevPhi: number | null = null;
    if (method === 'plane') {
      const pa = planeAngle(fr, hs.c, pj.axis as V3, x, y);
      prevPhi = pa && pa.radiusPx >= 12 ? pa.phi : null;
    }
    drag.current = { kind: 'joint', i, jid: joints[i].id, method, prevPhi, x, y, x0: x, y0: y, moved: false, acc: pj.angleDeg, id: e.pointerId };
    setGrab(i);
    onDragState('joint');
  };
  /** The joint whose housing or link is under the mouse (a touch has no hover). */
  const readHover = (e: RPointerEvent) => {
    const el = e.pointerType === 'mouse' ? (e.target as Element | null)?.closest?.('[data-joint]') : null;
    const i = el ? Number(el.getAttribute('data-joint')) : -1;
    setHover((h) => (h === i ? h : i));
  };
  const onMove = (e: RPointerEvent) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, toSvg(e));
    const d = drag.current;
    if (!d) { readHover(e); return; }
    if (d.kind === 'pinch') {
      if (pointers.current.size < 2) return;
      const ps = pinchState();
      const z1 = zoomAbout(d.zp, ps.d / d.d0, d.mx, d.my, W, H);
      onZoomPan({ ...z1, px: z1.px + (ps.mx - d.mx), py: z1.py + (ps.my - d.my) });
      return;
    }
    if (d.id !== e.pointerId) return;
    const { x, y } = toSvg(e);
    if (d.kind === 'orbit') { onOrbit({ az: d.cam.az - (x - d.x) * 0.5, el: d.cam.el + (y - d.y) * 0.5 }); return; }
    if (d.kind === 'pan') { onZoomPan({ ...d.zp, px: d.zp.px + (x - d.x), py: d.zp.py + (y - d.y) }); return; }
    // a press that has not moved past the threshold is still a click: the joint does not turn yet
    if (!d.moved) {
      if (Math.hypot(x - d.x0, y - d.y0) < CLICK_PX) return;
      d.moved = true;
    }
    const pj = poseRef.current.joints[d.i];
    const hs = houseRef.current[d.i];
    if (!pj || !hs) return;
    const fr = frameRef.current;
    let dq = 0;
    if (d.method === 'plane') {
      const pa = planeAngle(fr, hs.c, pj.axis as V3, x, y);
      if (!pa || pa.radiusPx < 12) { d.prevPhi = null; return; }
      if (d.prevPhi != null) {
        let dp = pa.phi - d.prevPhi;
        if (dp > Math.PI) dp -= 2 * Math.PI;
        if (dp < -Math.PI) dp += 2 * Math.PI;
        dq = dp / RAD;
      }
      d.prevPhi = pa.phi;
    } else {
      const k = knobDir(fr, pj.axis as V3);
      dq = (((x - d.x) * k.x + (y - d.y) * k.y) / 60) / RAD;
      d.x = x; d.y = y;
    }
    if (dq === 0) return;
    const want = d.acc + dq;
    const j = joints[d.i];
    if (hasLimits(j)) {
      // the drag stops at a limit, and turning back moves at once (the accumulator does not run past the stop)
      const Lm = jointLimits(j);
      d.acc = Math.min(Lm.max, Math.max(Lm.min, want));
      onJoint(d.i, e.shiftKey ? Math.round(want / 15) * 15 : want);
    } else {
      d.acc = want;
      onJoint(d.i, e.shiftKey ? Math.round(d.acc / 15) * 15 : d.acc);
    }
  };
  const onUp = (e: RPointerEvent) => {
    pointers.current.delete(e.pointerId);
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pinch') {
      if (pointers.current.size < 2) { drag.current = null; onDragState(null); }
      return;
    }
    if (d.id === e.pointerId) {
      drag.current = null;
      if (d.kind === 'joint' && d.moved) {
        // someone who has zoomed in keeps looking at the same spot: the new frame goes into the zoom and pan instead of moving the view
        const z = zpRef.current;
        if (z.zoom !== 1 || z.px !== 0 || z.py !== 0) { stay.current = true; onZoomPan(zoomPanFor(frameRef.current, fittedRef.current, W, H)); }
      }
      setGrab(-1);
      onDragState(null);
      if (d.kind === 'joint' && !d.moved && e.type === 'pointerup') onClickJoint(d.i);
    }
  };

  // the wheel (and a trackpad pinch, which arrives as ctrl + wheel) zooms about the pointer: the view fills the stage, which does not scroll
  const onWheelRef = useRef<(e: WheelEvent) => void>(() => {});
  onWheelRef.current = (e: WheelEvent) => {
    e.preventDefault();
    const { x, y } = toSvg(e);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const z = zoomAbout(zpRef.current, Math.exp(-dy * 0.0022), x, y, W, H);
    zpRef.current = z; // several wheel events can arrive before the next render
    onZoomPan(z);
  };
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const h = (e: WheelEvent) => onWheelRef.current(e);
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, []);

  // ---- drawing: every primitive is depth-sorted on its own (link pieces, joints, payload, weight arrows) ----
  const items: { depth: number; key: string; node: ReactNode }[] = [];
  const shades: ReactNode[] = [];
  const P = (v: V3) => project(f, v);
  const tor = b.toward;
  const ell = (e: Ellipse, cls: string, fill?: string) => (
    <ellipse className={cls} cx={e.cx} cy={e.cy} rx={e.rx} ry={e.ry} transform={`rotate(${e.rot} ${e.cx} ${e.cy})`} fill={fill} />
  );
  const paint = (id: string) => `url(#${uid}-${id})`;
  /** The far end of a cylinder: all the viewer sees of it is the curved edge of its side, so it is shaded like the side. */
  const farEnd = (id: string, e: Ellipse) => {
    // a path, not a rotated ellipse: a rotation would turn the shading too
    const [dx, dy] = [e.rx * Math.cos(e.rot * RAD), e.rx * Math.sin(e.rot * RAD)];
    const half = (x: number, y: number) => `A${e.rx} ${e.ry} ${e.rot} 0 1 ${x} ${y}`;
    return <path className="pz-far" d={`M${e.cx - dx} ${e.cy - dy} ${half(e.cx + dx, e.cy + dy)} ${half(e.cx - dx, e.cy - dy)} Z`} fill={paint(id)} />;
  };
  /** Side of a cylinder with its two outline edges, lighter toward the light. The colour comes from the class (currentColor). */
  const side = (id: string, c: Cyl, cls: string) => {
    const [n1, m1, m2, n2] = c.side; // +n edge (front, back), -n edge (back, front)
    const lit = (n1[0] - n2[0]) * LIGHT.x + (n1[1] - n2[1]) * LIGHT.y >= 0;
    const [p1, p2] = lit ? [n1, n2] : [n2, n1];
    shades.push(
      <linearGradient key={id} id={`${uid}-${id}`} className={cls} gradientUnits="userSpaceOnUse" x1={p1[0]} y1={p1[1]} x2={p2[0]} y2={p2[1]}>
        <stop className="pz-g0" offset="0.08" /><stop className="pz-g1" offset="0.5" /><stop className="pz-g2" offset="1" />
      </linearGradient>,
    );
    return (
      <>
        <polygon className="pz-side" points={c.side.map((q) => q.join(',')).join(' ')} fill={paint(id)} />
        <line className="pz-edge" x1={n1[0]} y1={n1[1]} x2={m1[0]} y2={m1[1]} />
        <line className="pz-edge" x1={n2[0]} y1={n2[1]} x2={m2[0]} y2={m2[1]} />
      </>
    );
  };
  /** The faces of a solid the viewer sees, lighter the more they face the light. */
  const solid = (faces: { n: V3; pts: V3[] }[]) => faces.filter((fc) => dot(fc.n, tor) > 1e-6).map((fc, k) => {
    const lit = Math.max(0, Math.min(1, 0.45 + 0.6 * dot([dot(fc.n, b.right), dot(fc.n, b.up), dot(fc.n, tor)], LIGHT3)));
    return <polygon key={k} className="pz-face" points={pts2(fc.pts.map(P))} style={{ fill: `color-mix(in srgb, var(--face-lit) ${(lit * 100).toFixed(1)}%, var(--face-dark))` }} />;
  });

  // ground plane, grid and the shadow of the arm (always behind: the camera never looks from below)
  const gridLines: ReactNode[] = [];
  const nCells = Math.round((2 * Gr) / gridStep);
  for (let k = 0; !model && k <= nCells && nCells <= 60; k++) {
    const c = -Gr + k * gridStep;
    const a1 = P([c, -Gr, zG]); const a2 = P([c, Gr, zG]);
    const b1 = P([-Gr, c, zG]); const b2 = P([Gr, c, zG]);
    gridLines.push(<line key={`gx${k}`} x1={a1.x} y1={a1.y} x2={a2.x} y2={a2.y} />, <line key={`gy${k}`} x1={b1.x} y1={b1.y} x2={b2.x} y2={b2.y} />);
  }
  const flat = Math.abs(tor[2]) > 0.08;
  const onGround = (v: V3): V3 => [v[0], v[1], zG];
  const shadow: ReactNode = flat && !model ? (
    <g className="pz-shadow" pointerEvents="none">
      {pose.links.map((lk, i) => {
        // only what is above the ground throws a shadow on it
        let [v1, v2] = [lk.from_mm as V3, lk.to_mm as V3];
        if (lk.length_mm <= 0 || Math.max(v1[2], v2[2]) <= zG) return null;
        const cut = (lo: V3, hi: V3) => add(lo, scl(sub(hi, lo), (zG - lo[2]) / (hi[2] - lo[2])));
        if (v1[2] < zG) v1 = cut(v1, v2);
        else if (v2[2] < zG) v2 = cut(v2, v1);
        const q1 = P(onGround(v1)); const q2 = P(onGround(v2));
        return <line key={`s${i}`} x1={q1.x} y1={q1.y} x2={q2.x} y2={q2.y} strokeWidth={linkW(i)} />;
      })}
      {pose.joints.map((pj, i) => {
        if (pj.pos_mm[2] < zG) return null;
        const q = P(onGround(pj.pos_mm as V3));
        const r = (plan ? house[i].r : rJ[i]) * 1.1;
        return <ellipse key={`sj${i}`} cx={q.x} cy={q.y} rx={r} ry={r * Math.abs(tor[2])} />;
      })}
    </g>
  ) : null;

  // the base: a plate on the ground, and the pedestal of a first joint that is not a yaw
  const cylNode = (id: string, c: Cyl) => <g className="pz-base">{farEnd(id, c.back)}{side(id, c, 'pz-neutral')}{ell(c.front, 'pz-cap')}</g>;
  if (!model) items.push({ depth: -1e12, key: 'plate', node: cylNode('plate', cylinder(f, [0, 0, zG + plateH / 2], Z, Math.max(3, toPx(plateR)), Math.max(1, toPx(plateH / 2)))) });
  if (!model && (plan || !yawBase)) {
    const top = plan ? (flatBase ? plan.joints[0].shift - plan.joints[0].half : 0) : 0;
    const c: V3 = [0, 0, (zG + plateH + top) / 2];
    const r = plan ? plan.joints[0].R * 0.5 : baseR * 0.45;
    items.push({ depth: P(c).depth, key: 'ped', node: cylNode('ped', cylinder(f, c, Z, Math.max(3, toPx(r)), Math.max(1, toPx((top - zG - plateH) / 2)))) });
  }

  const depthAt = house.map((h) => P(h.c).depth);

  // the bracket that carries a shoulder sitting right above the turntable (it turns with the turntable)
  if (standH > 0) {
    const onNext = joints[1].motion === 'pitch' && toPx(L[0]) < 4;
    const a = onNext ? house[1].a : ([0, 1, 0] as V3);
    const w = mm(onNext ? house[1].r : linkW(0));
    const foot = Math.max(w * 0.9, baseR * 0.62);
    const faces = prism([0, 0, 0], unit(cross(Z, a)), Z, [[-foot, -standH], [foot, -standH], [w * 0.72, 0], [-w * 0.72, 0]], mm(onNext ? house[1].h * 0.62 : linkW(0) * 0.6));
    const table = P([0, 0, -standH]).depth; // the turntable's top, which it stands on
    items.push({
      // its top is inside the shoulder's housing, so the housing is drawn over it; on its own, at its own depth
      depth: Math.max(table + 2e-9, onNext ? depthAt[1] - mm(house[1].h) * Math.abs(dot(a, tor)) - 1e-6 : P([0, 0, -standH / 2]).depth), key: 'stand',
      node: <g className="pz-stand" onPointerDown={startJoint(0)} data-joint={0}>{solid(faces)}</g>,
    });
  }

  // links: tubes coloured by their bending moment (one colour ramp along the whole link), cut into pieces that each have
  // their own depth. A link starts and ends at the surface of the housings it joins, and at the payload.
  const Mref = pose.Mref_Nm > 0 ? pose.Mref_Nm : 1;
  const payload = clean(arm.payload_g);
  const boxPx = 8.5 * K; // half size of the payload block
  const linkObstacles: Box[] = [];
  const segPx = SEG_PX * Math.max(1, K);
  pose.links.forEach((lk, i) => {
    const full = toPx(lk.length_mm);
    if (full <= 0) return;
    const wide = linkW(i);
    const A3 = lk.from_mm as V3;
    const B3 = lk.to_mm as V3;
    const dir = lk.dir as V3;
    const at = (t: number): V3 => add(A3, scl(sub(B3, A3), t));
    const into = 3 * K; // px each end reaches into its housing
    const hA = house[i];
    const hB = house[i + 1];
    const cutA = i === 0 && flatBase ? 0 : Math.max(0, cylinderExit(hA.a, hA.r, hA.h, dir) - into);
    const cutB = hB ? Math.max(0, cylinderExit(hB.a, hB.r, hB.h, dir) - into) : payload > 0 ? boxPx * 0.3 : 0;
    const tA = cutA / full;
    const tB = 1 - cutB / full;
    if (tB - tA < 1e-3) return; // the two housings touch
    const A = P(at(tA));
    const B = P(at(tB));
    const lenPx = Math.hypot(B.x - A.x, B.y - A.y);
    // where labels must not go: boxes along the tube
    const nb = Math.max(1, Math.ceil(lenPx / 16));
    for (let k = 0; k < nb; k++) {
      const a1 = { x: A.x + ((B.x - A.x) * k) / nb, y: A.y + ((B.y - A.y) * k) / nb };
      const a2 = { x: A.x + ((B.x - A.x) * (k + 1)) / nb, y: A.y + ((B.y - A.y) * (k + 1)) / nb };
      linkObstacles.push({
        x1: Math.min(a1.x, a2.x) - wide / 2, x2: Math.max(a1.x, a2.x) + wide / 2, y1: Math.min(a1.y, a2.y) - wide / 2, y2: Math.max(a1.y, a2.y) + wide / 2,
      });
    }
    const n = Math.max(1, Math.min(24, Math.ceil(lenPx / segPx)));
    if (model) {
      // the model shows the link: only the areas that take the pointer are left to draw
      for (let k = 0; k < n; k++) {
        const s0 = P(at(tA + ((tB - tA) * k) / n));
        const s1 = P(at(tA + ((tB - tA) * (k + 1)) / n));
        items.push({
          depth: (s0.depth + s1.depth) / 2, key: `l${i}-${k}`,
          node: <line className="pz-link pz-link-hit" x1={s0.x} y1={s0.y} x2={s1.x} y2={s1.y} strokeWidth={Math.max(22, wide)} onPointerDown={startJoint(i)} data-joint={i} />,
        });
      }
      return;
    }
    const colorAt = (k: number) => forceColor(bendingAt(lk, tA + (tB - tA) * k) / Mref, theme); // k 0..1 from A to B
    const ramp = `l${i}`;
    shades.push(
      <linearGradient key={ramp} id={`${uid}-${ramp}`} gradientUnits="userSpaceOnUse" x1={A.x} y1={A.y} x2={B.x} y2={B.y}>
        {[0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map((k) => <stop key={k} offset={k} stopColor={colorAt(k)} />)}
      </linearGradient>,
    );
    // along the link on screen, and the side of the tube that faces the light (one side for the whole link)
    const ux = lenPx > 1e-9 ? (B.x - A.x) / lenPx : 0;
    const uy = lenPx > 1e-9 ? (B.y - A.y) / lenPx : 0;
    const s = -uy * LIGHT.x + ux * LIGHT.y >= 0 ? 1 : -1;
    const [nx, ny] = [-uy * s, ux * s];
    const EW = wide + 2.5;
    const freeTip = i === joints.length - 1 && payload <= 0 && dot(dir, tor) > 0; // an open tube end that faces the viewer
    for (let k = 0; k < n; k++) {
      const t0 = tA + ((tB - tA) * k) / n;
      const t1 = tA + ((tB - tA) * (k + 1)) / n;
      const s0 = P(at(t0));
      const s1 = P(at(t1));
      const mid = at((t0 + t1) / 2);
      // Neighbouring pieces overlap a little in screen space so no hairline shows between them at any zoom. The colour fill
      // overlaps more than the outline, so whichever neighbour is drawn last, its fill covers the other's outline end.
      const band = (o: number, w: number, cls: string) => (
        <line className={cls} x1={s0.x + nx * o - ux * FILL_OV} y1={s0.y + ny * o - uy * FILL_OV} x2={s1.x + nx * o + ux * FILL_OV} y2={s1.y + ny * o + uy * FILL_OV} strokeWidth={w} />
      );
      // the round end of the tube, drawn under it: only the curve where it enters its housing shows
      const end = (t: number, k2: number) => ell(discEllipse(f, at(t), dir, wide / 2), 'pz-link-cap', colorAt(k2));
      items.push({
        depth: P(mid).depth, key: `l${i}-${k}`,
        node: (
          <g className={`pz-link${hot === i ? ' is-hot' : ''}`} onPointerDown={startJoint(i)} data-joint={i}>
            <line className="pz-link-hit" x1={s0.x} y1={s0.y} x2={s1.x} y2={s1.y} strokeWidth={Math.max(22, wide * 2)} />
            {k === 0 && end(t0, 0)}
            {k === n - 1 && end(t1, 1)}
            <line className="pz-link-edge" x1={s0.x - ux * EDGE_OV} y1={s0.y - uy * EDGE_OV} x2={s1.x + ux * EDGE_OV} y2={s1.y + uy * EDGE_OV} strokeWidth={EW} />
            <line x1={s0.x - ux * FILL_OV} y1={s0.y - uy * FILL_OV} x2={s1.x + ux * FILL_OV} y2={s1.y + uy * FILL_OV} stroke={lenPx > 1 ? paint(ramp) : colorAt(0)} strokeWidth={wide} />
            {lenPx > 1 && band(wide * 0.2, wide * 0.22, 'pz-link-hl')}
            {lenPx > 1 && band(-wide * 0.34, wide * 0.32, 'pz-link-sh')}
            {freeTip && k === n - 1 && end(t1, 1)}
          </g>
        ),
      });
    }
  });

  /** The direction across an axis that points up on screen. */
  const upOf = (a: V3): V3 => {
    const e = sub(b.up, scl(a, dot(b.up, a)));
    return len(e) > 0.2 ? unit(e) : perpRef(a);
  };
  /** Points of an arc about joint i's axis, `gap` px outside its housing, centred on the screen-up side; `off` mm along the axis. */
  const arcPts = (i: number, gap: number, spanDeg: number, off = 0, n = 28): V3[] => {
    const h = house[i];
    const half = (spanDeg / 2) * RAD;
    return ringPoints(add(h.c, scl(h.a, off)), h.a, mm(h.r + gap), upOf(h.a), -half, half, n);
  };
  /** Arrowhead at the end of a projected polyline, or nothing when the end points at the viewer. */
  const arrow = (list: { x: number; y: number }[], cls: string, size = K) => {
    const end = list[list.length - 1];
    const prev = list[list.length - 3];
    const [dx, dy] = [end.x - prev.x, end.y - prev.y];
    if (Math.hypot(dx, dy) <= 0.6) return null;
    return <path className={cls} d="M0 0 L-7 -3.4 L-7 3.4 Z" transform={`translate(${end.x} ${end.y}) rotate(${Math.atan2(dy, dx) / RAD}) scale(${size})`} />;
  };

  // joints
  const labelReqs: PoseLabelReq[] = [];
  const plateC = P([0, 0, zG + plateH / 2]);
  const plateRx = toPx(plateR);
  const plateRy = plateRx * Math.abs(tor[2]) + toPx(plateH / 2) * Math.sqrt(Math.max(0, 1 - tor[2] ** 2));
  const obstacles: Box[] = [{ x1: plateC.x - plateRx, x2: plateC.x + plateRx, y1: plateC.y - plateRy, y2: plateC.y + plateRy }];
  const marks: ReactNode[] = [];
  let turnRing = null as TurnRing | null; // drawn by the model
  pose.joints.forEach((pj, i) => {
    const j = joints[i];
    const h = house[i];
    const st = `pz-joint pz-st-${STATUS_CLASS[pj.status]}`;
    const cy = cylinder(f, h.c, h.a, h.r, h.h);
    const capOff = scl(h.a, (cy.frontSign * h.h) / f.scale);
    const cs = P(h.c);
    const isHot = hot === i;
    // the gearbox face: a ring of bolts and the output hub
    const fc = cy.front;
    const ring = (k: number, cls: string) => <ellipse className={cls} cx={fc.cx} cy={fc.cy} rx={fc.rx * k} ry={fc.ry * k} transform={`rotate(${fc.rot} ${fc.cx} ${fc.cy})`} />;
    const face = Math.min(fc.rx, fc.ry) > 3 ? <>{ring(0.68, 'pz-boltring')}{ring(0.26, 'pz-hub')}</> : null;

    // with the weights on: the direction the joint pushes, longer the closer it is to its worst case
    let arc: ReactNode = null;
    const share = pj.Tstatic_Nm > 1e-12 ? Math.min(1, pj.absTau_Nm / pj.Tstatic_Nm) : 0;
    if (weights && pj.absTau_Nm > 1e-9 && share > 0.005) {
      const off = j.motion === 'pitch' ? cy.frontSign * mm(h.h * 0.9) : 0;
      const list = arcPts(i, (selected === i ? 13 : 6) * K, 50 + 230 * share, off);
      if (pj.tau_Nm < 0) list.reverse();
      const s2 = list.map(P);
      arc = (
        <g className={`pz-arc${model ? ' is-over' : ''}`} aria-hidden="true">
          {model && <polyline className="pz-halo" points={pts2(s2)} />}
          <polyline className="dr-motion" points={pts2(s2)} />{arrow(s2, 'dr-motion-head')}
        </g>
      );
    }
    // the joint under the pointer: a ring with two arrowheads that shows how it turns (it passes behind the arm)
    if (isHot && model) {
      turnRing = { c: h.c, a: h.a, mid: upOf(h.a), r: mm(h.r + 13 * K), w: mm(2.4), color: MODEL_TOKENS[theme].accent };
    } else if (isHot) {
      const list = arcPts(i, 13 * K, 290, 0, 36);
      const s2 = list.map(P);
      for (let k = 0; k + 1 < list.length; k++) {
        const d = (s2[k].depth + s2[k + 1].depth) / 2;
        items.push({ depth: d, key: `tr${i}-${k}`, node: <line className="pz-turn" pointerEvents="none" x1={s2[k].x} y1={s2[k].y} x2={s2[k + 1].x} y2={s2[k + 1].y} /> });
      }
      items.push({ depth: s2[s2.length - 1].depth, key: `trb${i}`, node: <g pointerEvents="none">{arrow(s2, 'pz-turn-head')}</g> });
      items.push({ depth: s2[0].depth, key: `tra${i}`, node: <g pointerEvents="none">{arrow([...s2].reverse(), 'pz-turn-head')}</g> });
    }

    const atStop = stop?.i === i;
    const status = statuses[i];
    const flagged = needsWork(status);
    const press = startJoint(i);
    const title = (
      <title>{`J${i + 1}${j.name.trim() ? ` ${j.name.trim()}` : ''}: ${u.fu('torque', pj.absTau_Nm, { fixed: true })} in this pose, ${pct(pj.util)} of its design torque (${u.fu('torque', pj.Tdes_Nm, { fixed: true })}).${flagged ? ` ${j.drive === 'servo' ? 'Servo' : 'Gearbox'}: ${plainStatus(status).toLowerCase()}.` : ''} Click for its details, drag to turn it.`}</title>
    );
    const stopRing = atStop ? <circle className="pz-stop" cx={cs.x} cy={cs.y} r={h.r + 4} /> : null;
    if (model) {
      // the model shows the joint: only the areas that take the pointer are left to draw (its housing and its motor)
      const drums = drumsOf(model.joints[i]).map((d) => cylinder(f, add(h.c, scl(h.a, (d.z0 + d.z1) / 2)), h.a, Math.max(HIT_MIN, toPx(d.r)), toPx((d.z1 - d.z0) / 2)));
      items.push({
        depth: depthAt[i], key: `j${i}`,
        node: (
          <g className="pz-jgrp" onPointerDown={press} data-joint={i}>
            {title}
            {drums.map((c, k) => <g key={k}>{ell(c.back, 'pz-hit')}<polygon className="pz-hit" points={c.side.map((q) => q.join(',')).join(' ')} />{ell(c.front, 'pz-hit')}</g>)}
          </g>
        ),
      });
      obstacles.push(...drums.map(cylinderBox));
      if (arc) marks.push(<g key={`arc${i}`}>{arc}</g>);
      if (stopRing) marks.push(<g key={`stop${i}`}>{stopRing}</g>);
    } else {
      // Three depth-sorted parts, so a joint interleaves correctly with an overlapping neighbour: the back cap at the back
      // cap's depth, the side at the centre, the front cap (bolts, torque arc, stop ring) at the front cap's depth.
      items.push({
        depth: P(sub(h.c, capOff)).depth, key: `j${i}b`,
        node: <g className={`pz-jpart ${st}${isHot ? ' is-hot' : ''}`} onPointerDown={press} data-joint={i}>{farEnd(`j${i}`, cy.back)}</g>,
      });
      items.push({
        depth: depthAt[i], key: `j${i}s`,
        node: <g className={`pz-jpart ${st}${isHot ? ' is-hot' : ''}`} onPointerDown={press} data-joint={i}>{side(`j${i}`, cy, st)}</g>,
      });
      items.push({
        depth: P(add(h.c, capOff)).depth + 1e-9, key: `j${i}f`,
        node: (
          <g className={`pz-jgrp${atStop ? ' is-stop' : ''}${isHot ? ' is-hot' : ''}`} onPointerDown={press} data-joint={i}>
            {title}
            <g className={st}>{ell(cy.front, 'pz-cap')}{face}</g>
            {arc}
            {stopRing}
          </g>
        ),
      });
    }

    // marks on top of the arm: the selection halo, and a "!" on a joint whose gearbox (or servo) needs work
    const atBase = i === 0 && flatBase;
    const tall = atBase ? h.r * Math.abs(tor[2]) + h.h * Math.sqrt(Math.max(0, 1 - tor[2] ** 2)) : h.r; // half height of the housing on screen
    if (selected === i && !isHot) marks.push(<ellipse key={`sel${i}`} className="pz-selring" cx={cs.x} cy={cs.y} rx={h.r + 7} ry={Math.min(h.r, tall) + 7} />);
    const flagR = 7.5 * Math.min(1.2, K);
    const fx = cs.x + h.r * 0.78;
    const fy = cs.y - tall * 0.78;
    if (flagged) {
      marks.push(
        <g key={`fl${i}`} className={`pz-flag pz-flag-${status.kind}`}>
          <circle cx={fx} cy={fy} r={flagR} />
          <text x={fx} y={fy} textAnchor="middle" dominantBaseline="central" fontSize={flagR * 1.6}>!</text>
        </g>,
      );
      obstacles.push({ x1: fx - flagR - 1, x2: fx + flagR + 1, y1: fy - flagR - 1, y2: fy + flagR + 1 });
    }
    if (!model) obstacles.push({ x1: cs.x - h.r - 3, x2: cs.x + h.r + 3, y1: cs.y - tall - 3, y2: cs.y + tall + 3 });

    // its label: the share of its design torque; its name too when it is selected or under the pointer; its angle while it turns
    const named = (selected === i || isHot) && j.name.trim() ? ` ${j.name.trim()}` : '';
    const text = grab === i ? `J${i + 1} ${Math.round(pj.angleDeg)}°${atStop ? ' limit' : ''}, ${pct(pj.util)}` : `J${i + 1}${named} ${pct(pj.util)}`;
    // a joint zoomed or panned out of the view gets no label
    if (cs.x >= 0 && cs.x <= W && cs.y >= 0 && cs.y <= H) labelReqs.push({
      key: i, ax: cs.x, ay: cs.y, r: atBase ? plateRx : h.r + (selected === i && !isHot ? 9 : isHot ? 14 * K : 3), full: text, short: grab === i ? text : `J${i + 1} ${pct(pj.util)}`,
      importance: isHot ? 2e9 : selected === i ? 1e9 : pj.util ?? -1, keepFull: isHot || selected === i,
      prefer: atBase ? ['E', 'W', 'SE', 'SW', 'S', 'NE', 'NW', 'N'] : undefined,
    });
  });

  // the payload: a block held at the tip, turning with the tool
  const TIP = joints.length;
  const tip = pose.tip_mm as V3;
  {
    const dir = pose.links[TIP - 1].dir as V3;
    const axis = pose.joints[TIP - 1].axis as V3;
    const e2 = Math.abs(dot(axis, dir)) < 0.9 ? unit(sub(axis, scl(dir, dot(axis, dir)))) : perpRef(dir);
    const hs = mm(boxPx);
    const c = model ? tip : add(tip, scl(dir, hs * 0.7)); // the simple tool ends just inside the block
    const ps = P(c);
    // half width of the tool on screen
    const rt = plan ? Math.max(8, toPx(plan.tool.open + 1.5 * plan.tool.finger.t)) : 13 * K;
    if (payload > 0 && !model) {
      items.push({
        depth: ps.depth + 1e-6, key: 'payload',
        node: <g className="pz-payload">{solid(prism(c, dir, e2, [[-hs, -hs], [hs, -hs], [hs, hs], [-hs, hs]], hs))}</g>,
      });
    }
    if (model) {
      const { palmFace, palm, finger } = model.tool;
      obstacles.push(cylinderBox(cylinder(f, add(tip, scl(dir, (finger.past - palmFace - palm) / 2)), dir, rt, toPx((finger.past + palmFace + palm) / 2))));
    } else obstacles.push({ x1: ps.x - rt, x2: ps.x + rt, y1: ps.y - rt, y2: ps.y + rt });
    if (ps.x >= 0 && ps.x <= W && ps.y >= 0 && ps.y <= H) {
      const name = payload > 0 ? 'Payload' : 'Tool tip';
      labelReqs.push({
        key: TIP, ax: ps.x, ay: ps.y, r: rt, full: payload > 0 ? `${name} ${u.fu('mass', payload, { trim: true })}` : name, short: name,
        importance: -2, keepFull: false, maxLead: 45,
      });
    }
  }

  // weight arrows: depth-sorted with everything else, just in front of their mass
  if (weights) {
    const mmax = Math.max(1e-9, ...pose.masses.map((m) => m.mass_g));
    const down = projectDir(f, [0, 0, -1]);
    const dl = Math.hypot(down.x, down.y) / f.scale; // 1 = the down direction lies in the screen
    pose.masses.forEach((m, k) => {
      if (!(m.mass_g > 0)) return;
      const s0 = P(m.pos_mm as V3);
      // over the model an arrow reaches past the housing (or the tool) it starts in, so it can be read
      const past = model ? (m.kind === 'joint' ? house[m.index].r * 0.92 : m.kind === 'payload' ? toPx(model.tool.payload) : 0) : 0;
      const Lpx = past + (10 + 34 * (m.mass_g / mmax)) * K;
      let node: ReactNode;
      if (dl < 0.15) {
        node = <g className="pz-weight" pointerEvents="none"><circle cx={s0.x} cy={s0.y} r={4} /><path d={`M${s0.x - 2.6} ${s0.y - 2.6} l5.2 5.2 m0 -5.2 l-5.2 5.2`} /></g>;
      } else {
        const ex = s0.x + (down.x / f.scale) * Lpx; // foreshortened with the view
        const ey = s0.y + (down.y / f.scale) * Lpx;
        const ang = Math.atan2(ey - s0.y, ex - s0.x) / RAD;
        node = (
          <g className={`pz-weight${model ? ' is-over' : ''}`} pointerEvents="none">
            {model && <line className="pz-halo" x1={s0.x} y1={s0.y} x2={ex} y2={ey} />}
            <line x1={s0.x} y1={s0.y} x2={ex} y2={ey} />
            <path d="M0 0 L-6 -2.8 L-6 2.8 Z" transform={`translate(${ex} ${ey}) rotate(${ang})${model ? ' scale(1.35)' : ''}`} />
          </g>
        );
      }
      items.push({ depth: s0.depth + 2e-6, key: `w${k}`, node });
    });
  }

  items.sort((p1, p2) => p1.depth - p2.depth);

  // labels: placed in screen space around everything drawn
  const capY = H - 8 - it.bottom;
  const captionBox: Box = { x1: 0, x2: 110, y1: capY - 14, y2: capY + 8, text: true };
  // the overlay controls cover the top and bottom strips: keep labels out of them
  const overlayBoxes: Box[] = it.top > 0 || it.bottom > 0
    ? [{ x1: 0, x2: W, y1: 0, y2: it.top }, { x1: 0, x2: W, y1: H - it.bottom, y2: H }]
    : [];
  const placed = placePoseLabels(labelReqs, [...obstacles, ...linkObstacles, captionBox, ...overlayBoxes], { W, H });
  const worst = pose.worstJoint;
  const aria = `Arm in 3D at the chosen pose. ${pose.joints.map((pj, i) => `J${i + 1} ${Math.round(pj.angleDeg)} degrees, ${u.fu('torque', pj.absTau_Nm, { fixed: true })}, ${pct(pj.util)} of its design torque`).join('; ')}.${worst >= 0 ? ` Highest: J${worst + 1}.` : ''}`;

  // what the model is painted with: the load of each joint in this pose and the bending along each link
  const look = useMemo<Look | null>(() => {
    if (!model) return null;
    const t = MODEL_TOKENS[theme];
    return {
      theme, hot, inside, joints: pose.joints.map((pj) => t[STATUS_TOKEN[pj.status]]),
      link: (i, k) => forceColor(bendingAt(pose.links[i], k) / Mref, theme), grid: { step: gridStep, half: Gr, line: t.rule },
    };
  }, [model, theme, hot, inside, pose, Mref, gridStep, Gr]);

  const drawing = (
    <svg ref={svgRef} className={`pz-svg${dragging ? ` is-${dragging}` : ''}`} width={W} height={H} viewBox={`0 0 ${W} ${H}`}
      role="img" aria-label={aria}
      onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onLostPointerCapture={onUp} onPointerLeave={() => setHover(-1)}
      onAuxClick={(e) => e.preventDefault()}>
      <defs>{shades}</defs>
      <rect className="pz-bg" x={0} y={0} width={W} height={H} onPointerDown={startBackground} />
      <g className={plan && !model ? 'pz-standin' : undefined}>
        <g className="pz-ground" pointerEvents="none">
          <g className="pz-grid">{gridLines}</g>
          {shadow}
        </g>
        {items.map((it) => <g key={it.key}>{it.node}</g>)}
      </g>
      <g pointerEvents="none">{marks}</g>
      <g className="dr-labels pz-labels" pointerEvents="none">
        {placed.map((pl) => (
          <g key={pl.key}>
            {pl.lead && <line className="dr-lead" x1={pl.lead[0]} y1={pl.lead[1]} x2={pl.lead[2]} y2={pl.lead[3]} />}
            <text x={pl.box.x1 + 1} y={pl.box.y1 + LABEL_H - 3} className={`pz-label${pl.key === selected ? ' is-sel' : pl.key === TIP ? ' is-tip' : ''}`}>{pl.text}</text>
          </g>
        ))}
      </g>
      <text className="pz-caption" x={8} y={capY}>{`Grid ${u.fu('length', gridStep, { dp: 0, trim: true })}`}</text>
    </svg>
  );
  return (
    <>
      {model && look && <ArmModel plan={model} angles={angles} look={look} ring={turnRing} frame={f} W={W} H={H} />}
      {drawing}
    </>
  );
}

function FigLegend({ pose, theme }: { pose: PoseResult; theme: 'light' | 'dark' }) {
  const { u } = useStore();
  const stops = forceStops(theme);
  return (
    <div className="pz-legend legend">
      <div className="legend-row">
        <span className="pz-key"><i className="st-sq pz-key-ok" />≤ 85%</span>
        <span className="pz-key"><i className="st-sq pz-key-marginal" />≤ 100%</span>
        <span className="pz-key"><i className="st-sq pz-key-fail" />over 100%</span>
        <span className="muted">of its design torque (T_des), from gravity in this pose</span>
      </div>
      <div className="legend-ramp">
        <span>0</span>
        <span className="legend-bar" style={{ background: `linear-gradient(90deg, ${stops.join(', ')})` }} />
        <span>{u.fu('torque', pose.Mref_Nm, { fixed: true })}</span>
      </div>
      <div className="legend-note">Links: how hard each one is bent (its bending moment), up to the most it ever sees. With the arrows on (Show menu), the arcs show which way each joint pushes. A dashed ring means the joint is at its limit.</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Readout table
// ---------------------------------------------------------------------------

function PoseTable({ arm, res, pose, angles }: { arm: ArmInputs; res: ArmResult; pose: PoseResult; angles: number[] }) {
  const { u } = useStore();
  const nm = u.sym('torque');
  const T = (x: number) => u.f('torque', x, { fixed: true });
  const worst = pose.worstJoint;
  return (
    <div className="pz-table">
      <table className="ctable">
        <caption className="visually-hidden">Gravity load on each joint in this pose, {nm}</caption>
        <thead>
          <tr>
            <th scope="col">Joint</th>
            <th scope="col">Angle</th>
            <th scope="col">In this pose<small>{nm}</small></th>
            <th scope="col">Worst pose<small>{nm}</small></th>
            <th scope="col">Of its design torque<small>T_des, {nm}</small></th>
          </tr>
        </thead>
        <tbody>
          {pose.joints.map((pj, i) => (
            <tr key={pj.id} className={i === worst ? 'is-main' : undefined}>
              <th scope="row"><JointTag joint={arm.joints[i]} index={i} /></th>
              <td>{Math.round(angles[i])}°</td>
              <td>{T(pj.tau_Nm)}</td>
              <td>{T(res.joints[i]?.TstaticModel ?? 0)}</td>
              <td>
                <span className={`st st-${STATUS_CLASS[pj.status]}`}><i className="st-sq" aria-hidden="true" />{pct(pj.util)}</span>
                <span className="visually-hidden"> {STATUS_TEXT[pj.status]}</span>
                <small>of {T(pj.Tdes_Nm)}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="card-foot small">
        Tip reach <strong className="mono">{u.fu('length', pose.reach_mm, { dp: 1 })}</strong> from the base axis, height{' '}
        <strong className="mono">{u.fu('length', pose.height_mm, { dp: 1 })}</strong> above {jointLabel(arm.joints[0], 0).split(' ')[0]}.
        Largest link bending here {u.fu('torque', pose.Mmax_Nm, { fixed: true })} (worst case {u.fu('torque', pose.Mref_Nm, { fixed: true })}).
      </p>
    </div>
  );
}
