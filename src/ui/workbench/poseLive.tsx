// Live pose state shared by the 3D stage, the "all angles" popover and the selected joint's "Pose angle" slider in the
// inspector (CLAUDE.md Additions 9 and 10). The angles, camera, zoom/pan and weight toggle live here while the user
// works and are saved to the session (debounced) as display-only state. The gearbox checks never read them.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clampAngle, clampPose, hasLimits, lerpAngle, posePreset, randomPose, type ArmJoint, type PosePresetName } from '../../calc';
import { normalizePoseView, type PoseViewState } from '../session';
import { useStore } from '../store';
import { NO_ZOOM, VIEW_PRESETS, clampCamera, lerpCamera, type Camera, type ViewName, type ZoomPan } from '../viz/view3d';

export const SEG_S = 2.6; // sweep: seconds per preset (2.0 s move + 0.6 s hold)
export const MOVE_S = 2.0;
/** A preset pose or camera view is reached by gliding to it, so the eye can follow what moved, ms */
const POSE_MS = 480;
const VIEW_MS = 380;
export const SWEEP_KEYS: PosePresetName[] = ['ready', 'straight', 'folded', 'reachUp'];
export const PRESET_LABEL: Record<PosePresetName | 'random', string> = {
  ready: 'Ready', straight: 'Straight out (worst case)', folded: 'Folded', reachUp: 'Reach up', random: 'Random',
};
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** The poses the sweep passes through, inside the joint limits. */
export const sweepPoses = (joints: ArmJoint[]): number[][] => SWEEP_KEYS.map((k) => clampPose(joints, posePreset(joints, k)).angles);
/** Joint angles of the sweep at time t (s): from pose to pose, with every yaw and roll swinging along. */
export function sweepAngles(joints: ArmJoint[], keys: number[][], t: number): number[] {
  const cycle = SEG_S * keys.length;
  const s = Math.floor(t / SEG_S) % keys.length;
  const f = smooth((t % SEG_S) / MOVE_S);
  const A = keys[s];
  const B = keys[(s + 1) % keys.length];
  return joints.map((j, i) => {
    const v = A[i] + (B[i] - A[i]) * f;
    if (j.motion === 'yaw') return v + 55 * Math.sin((2 * Math.PI * t) / cycle);
    if (j.motion === 'roll') return v + 90 * Math.sin((2 * Math.PI * t) / (cycle / 2));
    return v;
  });
}
const listJoints = (idx: number[]) => idx.map((i) => `J${i + 1}`).join(', ');

/**
 * Run `step` once per frame with k easing from 0 to 1 over `ms`, then `done`. The returned function stops it early (`done`
 * still runs, once).
 */
export function glide(ms: number, step: (k: number) => void, done: () => void): () => void {
  let raf = 0;
  let live = true;
  const t0 = performance.now();
  const end = () => {
    if (!live) return;
    live = false;
    cancelAnimationFrame(raf);
    done();
  };
  const tick = (now: number) => {
    if (!live) return;
    const k = Math.min(1, Math.max(0, (now - t0) / ms)); // a frame timestamp can precede t0
    step(smooth(k));
    if (k >= 1) end();
    else raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return end;
}

export function usePrefersReducedMotion(): boolean {
  const [r, setR] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const m = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setR(!!m.matches);
    on();
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return r;
}

export interface PoseLive {
  joints: ArmJoint[];
  /** Angle of every joint in arm order, degrees, always inside the joint limits */
  angles: number[];
  setOne: (i: number, deg: number) => void;
  /** Glide to a preset pose (jump with reduced motion) */
  applyPreset: (key: PosePresetName | 'random') => void;
  /** The preset pose being glided to, so the pose list shows it at once */
  poseTarget: PosePresetName | null;
  cam: Camera;
  setCam: (c: Camera) => void;
  /** Glide to a standard view (null: keep the direction) with the whole arm in it (jump with reduced motion) */
  showView: (v: ViewName | null) => void;
  /** The view being glided to, so the view switch shows it at once */
  viewTarget: ViewName | null;
  /** Stop any glide where it is: the user has taken hold of the arm or the view */
  holdStill: () => void;
  zp: ZoomPan;
  setZp: (z: ZoomPan | ((z: ZoomPan) => ZoomPan)) => void;
  weights: boolean;
  setWeights: (v: boolean) => void;
  /** The simple drawing instead of the detailed 3D model */
  plain: boolean;
  setPlain: (v: boolean) => void;
  /** See into the gearboxes */
  inside: boolean;
  setInside: (v: boolean) => void;
  playing: boolean;
  setPlaying: (v: boolean | ((p: boolean) => boolean)) => void;
  /** A joint dragged against one of its limits */
  stop: { i: number; side: 'min' | 'max' } | null;
  setStop: (s: { i: number; side: 'min' | 'max' } | null) => void;
  /** One-line note (a preset was clamped) */
  note: string | null;
  setNote: (n: string | null) => void;
  reduced: boolean;
  /** Pause saving while a joint drag is in progress */
  setHold: (v: boolean) => void;
}

const Ctx = createContext<PoseLive | null>(null);

export function usePoseLive(): PoseLive {
  const v = useContext(Ctx);
  if (!v) throw new Error('PoseLiveProvider missing');
  return v;
}

/** The live pose, or null outside the workbench (a panel rendered on its own). */
export function usePoseLiveOptional(): PoseLive | null {
  return useContext(Ctx);
}

export function PoseLiveProvider({ children }: { children: ReactNode }) {
  const { state, dispatch } = useStore();
  const joints = state.arm.joints;
  const stored = state.poseView;
  const reduced = usePrefersReducedMotion();

  const init = useMemo(() => normalizePoseView(stored), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [angleMap, setAngleMap] = useState<Record<string, number>>(init.angles);
  const [cam, setCamRaw] = useState<Camera>(clampCamera({ az: init.az, el: init.el }));
  const [zp, setZpRaw] = useState<ZoomPan>({ zoom: init.zoom, px: init.px, py: init.py });
  const [weights, setWeights] = useState(init.weights);
  const [plain, setPlain] = useState(!!init.plain);
  const [inside, setInside] = useState(!!init.inside);
  const [playing, setPlaying] = useState(false);
  const [stop, setStop] = useState<{ i: number; side: 'min' | 'max' } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [hold, setHold] = useState(false);
  const [poseTarget, setPoseTarget] = useState<PosePresetName | null>(null);
  const [viewTarget, setViewTarget] = useState<ViewName | null>(null);
  const lastSaved = useRef<PoseViewState>(stored);
  // the running glides; calling one stops it
  const poseGlide = useRef<(() => void) | null>(null);
  const viewGlide = useRef<(() => void) | null>(null);
  const holdStill = useCallback(() => { poseGlide.current?.(); viewGlide.current?.(); }, []);
  useEffect(() => holdStill, [holdStill]);
  // turning, zooming or panning by hand takes over from a glide
  const setCam = useCallback((c: Camera) => { viewGlide.current?.(); setCamRaw(clampCamera(c)); }, []);
  const setZp = useCallback((z: ZoomPan | ((z: ZoomPan) => ZoomPan)) => { viewGlide.current?.(); setZpRaw(z); }, []);
  const eye = useRef({ cam, zp });
  eye.current = { cam, zp };
  const showView = useCallback((name: ViewName | null) => {
    viewGlide.current?.();
    const from = eye.current;
    const to = name ? VIEW_PRESETS[name] : from.cam;
    if (reduced) { setCamRaw({ ...to }); setZpRaw(NO_ZOOM); return; }
    setViewTarget(name);
    viewGlide.current = glide(VIEW_MS, (k) => {
      setCamRaw(k < 1 ? clampCamera(lerpCamera(from.cam, to, k)) : { ...to });
      setZpRaw(k < 1 ? { zoom: from.zp.zoom ** (1 - k), px: from.zp.px * (1 - k), py: from.zp.py * (1 - k) } : NO_ZOOM);
    }, () => { viewGlide.current = null; setViewTarget(null); });
  }, [reduced]);

  // the store changed under us (reset, import): take its state
  useEffect(() => {
    if (stored === lastSaved.current) return;
    lastSaved.current = stored;
    holdStill();
    const v = normalizePoseView(stored);
    setAngleMap(v.angles);
    setCamRaw(clampCamera({ az: v.az, el: v.el }));
    setWeights(v.weights);
    setPlain(!!v.plain);
    setInside(!!v.inside);
    setZpRaw({ zoom: v.zoom, px: v.px, py: v.py });
  }, [stored, holdStill]);
  useEffect(() => {
    if (playing || hold) return;
    const t = window.setTimeout(() => {
      const v: PoseViewState = {
        angles: angleMap, az: cam.az, el: cam.el, weights, ...(plain ? { plain } : {}), ...(inside ? { inside } : {}), zoom: zp.zoom, px: zp.px, py: zp.py,
      };
      lastSaved.current = v;
      dispatch({ type: 'poseView', value: v });
    }, 400);
    return () => window.clearTimeout(t);
  }, [angleMap, cam, weights, plain, inside, zp, playing, hold, dispatch]);

  const ready = useMemo(() => posePreset(joints, 'ready'), [joints]);
  // what is shown is always inside the joint limits (a limit tightened after the angle was set clamps it)
  const angleKey = joints.map((j, i) => {
    const v = angleMap[j.id];
    return clampAngle(j, typeof v === 'number' && Number.isFinite(v) ? v : ready[i]);
  });
  const key = angleKey.join(',');
  const angles = useMemo(() => angleKey, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const anglesRef = useRef(angles);
  anglesRef.current = angles;

  const setAll = useCallback((list: number[]) => {
    const c = clampPose(joints, list);
    const m: Record<string, number> = {};
    joints.forEach((j, i) => { m[j.id] = c.angles[i]; });
    setAngleMap(m);
  }, [joints]);
  const setOne = useCallback((i: number, deg: number) => {
    const j = joints[i];
    if (!j) return;
    poseGlide.current?.();
    setAngleMap((p) => ({ ...p, [j.id]: clampAngle(j, deg) }));
  }, [joints]);

  const applyPreset = useCallback((k: PosePresetName | 'random') => {
    setPlaying(false);
    poseGlide.current?.();
    const { angles: to, clamped } = clampPose(joints, k === 'random' ? randomPose(joints) : posePreset(joints, k));
    setNote(k !== 'random' && clamped.length ? `${PRESET_LABEL[k]} was clamped to the joint limits at ${listJoints(clamped)}.` : null);
    const from = anglesRef.current;
    if (reduced || from.length !== to.length) { setAll(to); return; }
    setPoseTarget(k === 'random' ? null : k);
    poseGlide.current = glide(POSE_MS, (t) => {
      setAll(t < 1 ? joints.map((j, i) => (hasLimits(j) ? from[i] + (to[i] - from[i]) * t : lerpAngle(from[i], to[i], t))) : to);
    }, () => { poseGlide.current = null; setPoseTarget(null); });
  }, [joints, setAll, reduced]);
  // the arm was edited while it glided: the glide belongs to the old arm
  useEffect(() => () => { poseGlide.current?.(); }, [joints]);

  // ---- sweep ----
  const sweepRef = useRef({ joints, setAll });
  sweepRef.current = { joints, setAll };
  useEffect(() => {
    if (!playing) return;
    poseGlide.current?.();
    const { joints: js, setAll: set } = sweepRef.current;
    const keys = sweepPoses(js);
    setNote(null);
    if (reduced) {
      // reduced motion: no tweening, step through the presets
      let s = 0;
      set(keys[0]);
      const h = window.setInterval(() => { s = (s + 1) % keys.length; set(keys[s]); }, SEG_S * 1000);
      return () => window.clearInterval(h);
    }
    const start = anglesRef.current.slice();
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.max(0, (now - t0) / 1000); // a frame timestamp can precede t0
      const blend = smooth(t / 0.7); // ease in from the pose it starts at
      const v = sweepAngles(js, keys, t);
      set(blend >= 1 ? v : js.map((j, i) => (hasLimits(j) ? start[i] + (v[i] - start[i]) * blend : lerpAngle(start[i], v[i], blend)))); // clamped to the limits
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, reduced]);

  const value = useMemo<PoseLive>(() => ({
    joints, angles, setOne, applyPreset, poseTarget, cam, setCam, showView, viewTarget, holdStill, zp, setZp, weights, setWeights, plain, setPlain,
    inside, setInside, playing, setPlaying, stop, setStop, note, setNote, reduced, setHold,
  }), [joints, angles, setOne, applyPreset, poseTarget, cam, setCam, showView, viewTarget, holdStill, zp, setZp, weights, plain, inside, playing, stop, note, reduced]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
