// The detailed 3D model of the arm (src/ui/arm3d) behind the overlay of the 3D view. three.js and the model's code load on
// demand; until they are there, and in a browser without WebGL, the view shows its simple drawing instead.
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createGearboxModel, type GearboxInputs } from '../../calc';
import { bodyFrames, gearLook, planArm, type ArmPlan, type GearLook } from '../arm3d/plan';
import type { ArmScene, Look, TurnRing } from '../arm3d/scene';
import { gearboxOf } from '../session';
import { useStore } from '../store';
import type { Frame } from './view3d';

// ---------------------------------------------------------------------------
// One renderer for the page, kept while the user looks at other tabs
// ---------------------------------------------------------------------------

/** 'off': not possible here, or it failed (the simple drawing stays) */
export type ModelPhase = 'idle' | 'loading' | 'ready' | 'off';
export const canShowModel = (): boolean => typeof document !== 'undefined' && typeof WebGL2RenderingContext !== 'undefined';

let phase: ModelPhase = 'idle';
let scene: ArmScene | null = null; // set while the phase is 'ready'
let built: ArmPlan | null = null; // the arm the scene holds
let losses = 0;
const listeners = new Set<() => void>();
const go = (p: ModelPhase) => { phase = p; listeners.forEach((f) => f()); };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/** Load the model and set up the graphics (again, after it failed). */
export async function loadArmModel(): Promise<void> {
  if (phase === 'loading' || phase === 'ready' || !canShowModel()) return;
  go('loading');
  try {
    const { ArmScene } = await import('../arm3d/scene');
    const s = new ArmScene();
    let lost = false;
    s.onLost = () => {
      // the browser took the graphics away (a driver reset, too many open pages): draw simply, and try again a few times
      lost = true;
      s.dispose();
      scene = null;
      built = null;
      go('off');
      if (losses++ < 3) window.setTimeout(() => void loadArmModel(), 2000);
    };
    await s.warmUp();
    if (lost) return;
    scene = s;
    go('ready');
  } catch {
    go('off');
  }
}

/** The state of the model. It loads once `on` is true. */
export function useArmModel(on: boolean): ModelPhase {
  const p = useSyncExternalStore(subscribe, () => (canShowModel() ? phase : 'off'), () => 'off' as const);
  useEffect(() => { if (on) void loadArmModel(); }, [on]);
  return p;
}

// ---------------------------------------------------------------------------
// What to draw
// ---------------------------------------------------------------------------

const looks = new Map<string, GearLook | null>();
/** What a gearbox looks like. Its torques change nothing about that, so one that waits for its loads is drawn too. */
function lookOf(inputs: GearboxInputs): GearLook | null {
  const q = { ...inputs, Treq: 1, Tdes: 1 };
  const key = JSON.stringify(q);
  const hit = looks.get(key);
  if (hit !== undefined) return hit;
  const look = gearLook(createGearboxModel(q));
  looks.set(key, look);
  if (looks.size > 24) looks.delete(looks.keys().next().value as string);
  return look;
}

/** The parts of the user's arm, or null when `on` is false. The same object as long as nothing about the parts changes. */
export function useArmPlan(on: boolean): ArmPlan | null {
  const { arm, gearboxes, presetBase } = useStore().state;
  const last = useRef<{ key: string; plan: ArmPlan } | null>(null);
  return useMemo(() => {
    if (!on) return null;
    const boxes = arm.joints.map((j) => (j.drive === 'cycloidal' ? gearboxOf({ gearboxes, presetBase }, j.id) : null));
    const plan = planArm(arm, boxes.map((g) => g && lookOf(g)), boxes.map((g) => g && g.D / 2 + 6));
    const key = JSON.stringify(plan);
    if (last.current?.key !== key) last.current = { key, plan };
    return last.current.plan;
  }, [on, arm, gearboxes, presetBase]);
}

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

/** Draws the model in the frame of the overlay, in the same commit, so the two never come apart. */
export function ArmModel({ plan, angles, look, ring, frame, W, H }: {
  plan: ArmPlan; angles: number[]; look: Look; ring: TurnRing | null; frame: Frame; W: number; H: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const drawn = useRef<{ plan?: ArmPlan; angles?: number[]; look?: Look; view?: string }>({});
  useLayoutEffect(() => {
    const s = scene;
    if (!s) return;
    host.current?.appendChild(s.canvas);
    drawn.current = {};
    return () => { s.canvas.remove(); };
  }, []);
  useLayoutEffect(() => {
    const s = scene;
    if (!s) return;
    if (built !== plan) { s.setArm(plan); built = plan; drawn.current = {}; }
    const was = drawn.current;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const view = JSON.stringify([frame, ring, W, H, ratio]);
    if (was.angles === angles && was.look === look && was.view === view) return; // the same picture
    if (was.angles !== angles) s.setPose(bodyFrames(plan, angles), angles);
    if (was.look !== look) s.setLook(look);
    drawn.current = { plan, angles, look, view };
    s.setRing(ring);
    s.render(frame, W, H, ratio);
  });
  return <div ref={host} className="pz-model" aria-hidden="true" />;
}
