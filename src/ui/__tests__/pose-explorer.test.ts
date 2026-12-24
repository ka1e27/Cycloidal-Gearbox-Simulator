// Pose explorer (CLAUDE.md Addition 9): display-only session state, the 3D projection helper, and the card on the
// Arm & Loads page for chains of 1 to 8 joints in metric and imperial.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { VIEW_MIGRATED_KEY, defaultPoseView, defaultSession, exportSession, importSession, loadSession, normalizePoseView, normalizeSession, STORAGE_KEY, type PoseViewState, type Session } from '../session';
import { IMPERIAL, METRIC } from '../units';
import { StoreProvider } from '../store';
import { Stage } from '../workbench/Stage';
import { PoseExplorer } from './workbenchScreens';
import { placePoseLabels, labelWidth } from '../viz/poseLabels';
import {
  NO_ZOOM, VIEW_PRESETS, ZOOM_MAX, ZOOM_MIN, add, applyZoomPan, basis, clampCamera, cylinderExit, dot, fitAbout, fitFrame, knobDir, len, lerpCamera, lerpFrame, planeAngle, prism, project, scl, sub,
  viewNameOf, zoomAbout, zoomPanFor, type V3,
} from '../viz/view3d';
import { hit } from '../viz/armLayout';
import { SEG_S, sweepAngles, sweepPoses } from '../workbench/poseLive';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
function render(session: Session, Screen: () => unknown = PoseExplorer): string {
  g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(session) : null), setItem: () => {}, removeItem: () => {} } };
  return renderToStaticMarkup(createElement(StoreProvider, null, createElement(Screen as never)));
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('pose view session state', () => {
  it('old sessions load without it; garbage is cleaned; it is never exported; import keeps the current one', () => {
    const old = defaultSession() as Partial<Session>;
    delete old.poseView;
    const s = normalizeSession(JSON.parse(JSON.stringify(old)));
    // the first look is three-quarter, so the arm reads as 3D, and without the weight arrows
    expect(s.poseView).toEqual({ angles: {}, az: -38, el: 26, weights: false, zoom: 1, px: 0, py: 0 });
    expect(viewNameOf(s.poseView)).toBe('iso');
    expect(normalizePoseView({ angles: { J2: 400, J3: NaN, J4: 'x', J5: -30 }, az: 999, el: -5, weights: 'no', zoom: 50, px: NaN, py: 1e9 }))
      .toEqual({ angles: { J2: 180, J5: -30 }, az: 180, el: 0, weights: false, zoom: 8, px: 0, py: 1e5 });
    expect(normalizePoseView({ zoom: 0.01, px: 12.5, py: -40 })).toMatchObject({ zoom: 0.25, px: 12.5, py: -40 });
    expect(normalizePoseView(null)).toEqual(defaultPoseView());
    const mine = { ...defaultSession(), poseView: { angles: { J2: 12 }, az: 30, el: 20, weights: false, zoom: 2.5, px: 30, py: -12 } };
    expect(exportSession(mine)).not.toContain('poseView');
    const imp = importSession(exportSession(defaultSession()), mine);
    expect(imp.ok && imp.session.poseView).toEqual(mine.poseView);
  });

  it('a saved view nobody touched moves to the three-quarter view once; a view the user set stays', () => {
    const load = (view: Partial<PoseViewState>, store: Record<string, string> = {}) => {
      store[STORAGE_KEY] = JSON.stringify({ ...defaultSession(), poseView: { angles: { J2: 12 }, az: 0, el: 0, weights: true, zoom: 1, px: 0, py: 0, ...view } });
      g.window = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } } };
      return { view: loadSession().poseView, store };
    };
    const first = load({});
    expect(first.view).toEqual({ ...defaultPoseView(), angles: { J2: 12 } }); // the pose itself is kept
    expect(first.store[VIEW_MIGRATED_KEY]).toBe('1');
    // picking the side view afterwards is a choice: it survives the next load
    expect(load({}, first.store).view).toMatchObject({ az: 0, el: 0, weights: true });
    for (const own of [{ az: 15 }, { el: 90 }, { weights: false }, { zoom: 2 }, { px: 40 }]) expect(load(own).view).toMatchObject({ az: 0, el: 0, ...own });
  });
});

describe('3D projection helper', () => {
  it('side view: x right, z up, depth toward the viewer at -y; front looks from +x; top looks down', () => {
    const s = basis(VIEW_PRESETS.side);
    expect(s.right).toEqual([1, 0, 0]);
    expect(s.up.map((x) => Math.round(x * 1e12) / 1e12 + 0)).toEqual([0, 0, 1]);
    expect(dot(s.toward, [0, -1, 0])).toBeCloseTo(1, 12);
    expect(basis(VIEW_PRESETS.front).toward[0]).toBeCloseTo(1, 12);
    expect(basis(VIEW_PRESETS.top).toward[2]).toBeCloseTo(1, 12);
    for (const c of [VIEW_PRESETS.iso, { az: 123, el: 45 }]) {
      const b = basis(c);
      expect(dot(b.right, b.up)).toBeCloseTo(0, 12);
      expect(dot(b.right, b.toward)).toBeCloseTo(0, 12);
      expect(dot(b.up, b.up)).toBeCloseTo(1, 12);
    }
    expect(viewNameOf({ az: 0, el: 0 })).toBe('side');
    expect(viewNameOf({ az: 10, el: 0 })).toBeNull();
    expect(clampCamera({ az: 190, el: 120 })).toEqual({ az: -170, el: 90 });
  });
  it('fitFrame keeps the points inside the canvas; the drag angle about a pitch axis in the side view is the screen angle', () => {
    const b = basis(VIEW_PRESETS.side);
    const pts: V3[] = [[0, 0, 0], [500, 0, 0], [0, 0, 300]];
    const f = fitFrame(b, pts, 600, 400, 20);
    for (const p of pts) {
      const s = project(f, p);
      expect(s.x).toBeGreaterThanOrEqual(19.99); expect(s.x).toBeLessThanOrEqual(580.01);
      expect(s.y).toBeGreaterThanOrEqual(19.99); expect(s.y).toBeLessThanOrEqual(380.01);
    }
    // pitch axis -y faces the viewer: the pointer at 45 deg up-right of the joint is +45 deg about -y
    const c = project(f, [0, 0, 0]);
    const a: V3 = [0, -1, 0];
    const p0 = planeAngle(f, [0, 0, 0], a, c.x + 50, c.y)!;
    const p1 = planeAngle(f, [0, 0, 0], a, c.x + 50, c.y - 50)!;
    expect(((p1.phi - p0.phi) * 180) / Math.PI).toBeCloseTo(45, 9);
    // a vertical yaw axis seen from the side: grabbing the front and moving right turns it +q
    expect(knobDir(f, [0, 0, 1]).x).toBeCloseTo(1, 12);
  });
});

describe('moving the camera', () => {
  it('lerpCamera turns the short way round and ends on the target', () => {
    expect(lerpCamera({ az: 170, el: 0 }, { az: -170, el: 40 }, 0.5)).toEqual({ az: 180, el: 20 });
    const a = { az: -38, el: 26 };
    expect(lerpCamera(a, { az: 90, el: 0 }, 0)).toEqual(a);
    expect(lerpCamera(a, { az: 90, el: 0 }, 1)).toEqual({ az: 90, el: 0 });
  });
  it('fitAbout shrinks about the fixed point just enough, never enlarges, and stops at its floor', () => {
    const b = basis(VIEW_PRESETS.side);
    const f = fitFrame(b, [[0, 0, 0], [200, 0, 200]], 600, 400, 20);
    const base: V3 = [0, 0, 0];
    const area = { x1: 20, x2: 580, y1: 20, y2: 380 };
    const at = project(f, base);
    // the arm swings far out of the picture: it all fits again and the joint has not moved on screen
    const out: V3[] = [base, [900, 0, 100], [300, 0, 500]];
    const g2 = fitAbout(f, base, out, area, 0.05);
    expect(g2.scale).toBeLessThan(f.scale);
    expect(project(g2, base).x).toBeCloseTo(at.x, 9);
    expect(project(g2, base).y).toBeCloseTo(at.y, 9);
    for (const p of out) {
      const s = project(g2, p);
      expect(s.x).toBeLessThanOrEqual(580.01); expect(s.y).toBeGreaterThanOrEqual(19.99);
    }
    expect(fitAbout(f, base, [base, [10, 0, 10]], area)).toEqual(f); // already inside: untouched
    expect(fitAbout(f, base, [[1e6, 0, 0]], area).scale).toBeCloseTo(0.35 * f.scale, 9);
  });
  it('zoomPanFor is the inverse of applyZoomPan, and lerpFrame runs from one frame to the other', () => {
    const b = basis(VIEW_PRESETS.iso);
    const f = fitFrame(b, [[0, 0, 0], [300, 40, 200]], 700, 500, 30);
    const z = { zoom: 1.7, px: 42, py: -13 };
    const back = zoomPanFor(applyZoomPan(f, z, 700, 500), f, 700, 500);
    expect(back.zoom).toBeCloseTo(z.zoom, 9); expect(back.px).toBeCloseTo(z.px, 9); expect(back.py).toBeCloseTo(z.py, 9);
    const c = applyZoomPan(f, z, 700, 500);
    expect(lerpFrame(f, c, 0)).toEqual(f);
    const end = lerpFrame(f, c, 1);
    expect(end.scale).toBeCloseTo(c.scale, 9); expect(end.ox).toBeCloseTo(c.ox, 9); expect(end.oy).toBeCloseTo(c.oy, 9);
  });
});

describe('the bodies the arm is drawn from', () => {
  it('prism: every face is flat, points outward and has its corners on the block', () => {
    const c: V3 = [10, -20, 30];
    const outline: [number, number][] = [[5, 3], [-5, 3], [-5, -3], [5, -3]];
    const faces = prism(c, [1, 0, 0], [0, 0, 1], outline, 2);
    expect(faces).toHaveLength(6);
    for (const face of faces) {
      expect(len(face.n)).toBeCloseTo(1, 12);
      const d = dot(sub(face.pts[0], c), face.n);
      expect(d).toBeGreaterThan(0); // outward
      for (const p of face.pts) expect(dot(sub(p, c), face.n)).toBeCloseTo(d, 9); // flat
    }
    // closed: the area vectors of all faces cancel
    const area = faces.reduce<V3>((sum, face) => {
      let a: V3 = [0, 0, 0];
      face.pts.forEach((p, i) => { const q = face.pts[(i + 1) % face.pts.length]; a = add(a, [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]); });
      return add(sum, scl(a, 0.5));
    }, [0, 0, 0]);
    expect(len(area)).toBeCloseTo(0, 8);
  });
  it('cylinderExit: the distance from the centre of a joint body to its surface', () => {
    const z: V3 = [0, 0, 1];
    expect(cylinderExit(z, 10, 4, [1, 0, 0])).toBeCloseTo(10, 12); // through the round side
    expect(cylinderExit(z, 10, 4, [0, 0, -1])).toBeCloseTo(4, 12); // through a cap
    expect(cylinderExit(z, 10, 4, [Math.SQRT1_2, 0, Math.SQRT1_2])).toBeCloseTo(4 * Math.SQRT2, 12); // the cap comes first
  });
});

describe('the sweep', () => {
  it('starts and ends each leg on a preset pose, with yaw and roll swinging along', () => {
    const joints = defaultSession().arm.joints;
    const keys = sweepPoses(joints);
    expect(keys).toHaveLength(4);
    const cycle = SEG_S * keys.length;
    const at0 = sweepAngles(joints, keys, 0);
    at0.forEach((v, i) => expect(v).toBeCloseTo(keys[0][i], 9));
    const next = sweepAngles(joints, keys, SEG_S - 1e-6);
    joints.forEach((j, i) => { if (j.motion === 'pitch') expect(next[i]).toBeCloseTo(keys[1][i], 6); });
    const quarter = sweepAngles(joints, keys, cycle / 4);
    joints.forEach((j, i) => { if (j.motion === 'yaw') expect(Math.abs(quarter[i] - keys[1][i])).toBeCloseTo(55, 6); });
    sweepAngles(joints, keys, cycle).forEach((v, i) => expect(v).toBeCloseTo(at0[i], 6)); // and repeats
  });
});

describe('the 3D arm in the workbench stage', () => {
  it('the stage loads the 3D view lazily: tabs and a light placeholder in the static render', () => {
    const html = render(defaultSession(), () => createElement(Stage));
    const t = text(html);
    for (const tab of ['3D arm', 'Schematic', 'Disc', 'Summary']) expect(t).toContain(tab);
    expect(html).toMatch(/role="tab" id="stage-tab-3d" aria-selected="true"/);
    expect(t).toContain('Loading the view');
  });
  const chains: Record<string, ('yaw' | 'pitch' | 'roll')[]> = {
    '1 joint': ['pitch'],
    '3-DOF': ['yaw', 'pitch', 'pitch'],
    '7-DOF': ['yaw', 'pitch', 'pitch', 'roll', 'pitch', 'roll', 'pitch'],
    '8-DOF': ['yaw', 'pitch', 'pitch', 'roll', 'pitch', 'roll', 'pitch', 'roll'],
    'no pitch': ['yaw', 'roll', 'yaw'],
  };
  for (const [name, motions] of Object.entries(chains)) {
    for (const units of [METRIC, IMPERIAL]) {
      it(`${name} / ${units.torque}: a joint symbol and a slider per joint, the readout table, finite coordinates`, () => {
        const base = defaultSession();
        const joints = motions.map((motion, i) => ({ ...base.arm.joints[Math.min(i, 4)], id: `J${i + 1}`, motion, drive: 'cycloidal' as const }));
        const s = normalizeSession({ ...base, arm: { ...base.arm, joints }, units, wb: { ...base.wb, drawer: true }, poseView: { angles: { J2: 33 }, az: -38, el: 26, weights: true, zoom: 1.5, px: 10, py: 0 } });
        const html = render(s);
        const card = html;
        expect(card).not.toMatch(/NaN|Infinity|undefined/);
        expect(card.match(/class="pz-jgrp"/g)).toHaveLength(motions.length);
        expect(card.match(/type="range"/g)).toHaveLength(motions.length);
        const t = text(card);
        for (const s2 of ['Loads in this pose', 'In this pose', 'Worst pose', 'Of its design torque', 'Tip reach', 'Joint angles (display only)']) expect(t).toContain(s2);
        if (units === IMPERIAL) expect(t).not.toMatch(/\d\s?(N·m|mm)\b/);
        for (const m of card.matchAll(/ (?:x|y|cx|cy|x1|y1|x2|y2)="(-?[\d.e+-]+)"/g)) expect(Number.isFinite(Number(m[1]))).toBe(true);
      });
    }
  }
  it('every joint tells its load in this pose, and its gearbox check when that is near or over a limit', () => {
    const says = text(render(defaultSession())).split(' Click for its details, drag to turn it.').slice(0, 5).map((x) => x.trim());
    const of = (j: string) => says.find((x) => x.startsWith(j))!;
    expect(of('J2')).toMatch(/^J2 shoulder pitch: 2\.05 N·m in this pose, 23% of its design torque \(8\.81 N·m\)\. Gearbox: near limit 95%\.$/);
    expect(of('J1')).toMatch(/0% of its design torque \(1\.05 N·m\)\.$/); // its gearbox is fine: nothing to add
    expect(of('J5')).not.toContain('Gearbox'); // a servo has none
  });
  it('an invalid arm says which value to fix, with the way to it, instead of the view', () => {
    const s = defaultSession();
    s.arm.joints[2].length_mm = -5;
    const j = text(render(s));
    expect(j).toContain('The arm cannot be drawn yet The link length of J3 cannot be negative. Go to J3');
    s.arm = { ...defaultSession().arm, payload_g: -5 };
    const t = text(render(s));
    expect(t).toContain('The arm cannot be drawn yet The payload cannot be negative. Go to the arm settings');
  });
  it('joint limits: the slider range follows them and a stored angle outside is shown clamped', () => {
    const s = defaultSession();
    s.arm = { ...s.arm, joints: s.arm.joints.map((j) => (j.id === 'J2' ? { ...j, limits: { min: -30, max: 60 } } : j)) };
    s.poseView = { angles: { J2: 90 }, az: 0, el: 0, weights: true, zoom: 1, px: 0, py: 0 };
    s.wb = { ...s.wb, drawer: true };
    const html = render(normalizeSession(JSON.parse(JSON.stringify(s))));
    expect(html).toMatch(/type="range" min="-30" max="60" step="1"[^>]*value="60"/);
    expect(text(html)).toContain('Limits -30° … 60°');
    expect(text(html)).toMatch(/J2 shoulder pitch 60°/); // the table shows the clamped angle
  });
});

describe('zoom and pan', () => {
  it('zoomAbout keeps the pointer fixed, clamps to 0.25..8, and applyZoomPan maps it', () => {
    const b = basis(VIEW_PRESETS.side);
    const f0 = fitFrame(b, [[0, 0, 0], [400, 0, 300]], 600, 400, 20);
    const pt: V3 = [123, 0, 77];
    const s0 = project(f0, pt);
    let z = zoomAbout(NO_ZOOM, 2.5, s0.x, s0.y, 600, 400);
    const s1 = project(applyZoomPan(f0, z, 600, 400), pt);
    expect(s1.x).toBeCloseTo(s0.x, 9);
    expect(s1.y).toBeCloseTo(s0.y, 9);
    expect(z.zoom).toBe(2.5);
    for (let k = 0; k < 20; k++) z = zoomAbout(z, 2, 10, 10, 600, 400);
    expect(z.zoom).toBe(ZOOM_MAX);
    for (let k = 0; k < 40; k++) z = zoomAbout(z, 0.5, 10, 10, 600, 400);
    expect(z.zoom).toBe(ZOOM_MIN);
    expect(applyZoomPan(f0, NO_ZOOM, 600, 400)).toEqual(f0);
  });
});

describe('label placement', () => {
  const crowd = (n: number, spread: number) => Array.from({ length: n }, (_, i) => ({
    key: i, ax: 100 + (i % 3) * spread, ay: 50 + Math.floor(i / 3) * spread, r: 10,
    full: `J${i + 1} 12.34 N·m · ${10 + i}%`, short: `J${i + 1} ${10 + i}%`, importance: i, keepFull: i === 5,
  }));
  it('labels never overlap each other when there is room, and the worst one keeps its full text', () => {
    const out = placePoseLabels(crowd(8, 70), [], { W: 700, H: 500 });
    expect(out).toHaveLength(8);
    for (let a = 0; a < out.length; a++) for (let c = a + 1; c < out.length; c++) expect(hit(out[a].box, out[c].box, 0)).toBe(false);
    expect(out.every((o) => !o.short)).toBe(true);
    for (const o of out) expect(o.box.x2 - o.box.x1).toBeCloseTo(labelWidth(o.text), 6);
  });
  it('a tight canvas shortens the less important labels first, never the worst one', () => {
    const out = placePoseLabels(crowd(8, 8), [], { W: 230, H: 120 }).map((o) => o);
    expect(out.find((o) => o.key === 5)!.short).toBe(false);
    expect(out.find((o) => o.key === 5)!.text).toContain('N·m');
    expect(out.some((o) => o.short)).toBe(true);
    for (const o of out) { expect(o.box.x1).toBeGreaterThanOrEqual(0); expect(o.box.x2).toBeLessThanOrEqual(230); }
  });
});
