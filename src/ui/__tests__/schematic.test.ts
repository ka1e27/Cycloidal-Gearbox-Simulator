// The Schematic on a narrow screen: every joint keeps a label and no two texts sit on top of each other, for short and
// long arms in both poses. The width is fixed here because a server render has no element to measure.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultArmInputs, type ArmInputs, type MotionType } from '../../calc';
import { addJoint } from '../armEdit';
import { STORAGE_KEY, defaultSession, type Session } from '../session';
import { StoreProvider } from '../store';
import { ArmDiagram } from '../viz/ArmDiagram';
import type { PoseMode } from '../viz/armLayout';
import { labelWidth } from '../viz/poseLabels';

const size = vi.hoisted(() => ({ w: 358 }));
vi.mock('../viz/useWidth', () => ({ useWidth: () => [{ current: null }, size.w] }));

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
function draw(arm: ArmInputs, armPose: PoseMode): string {
  const s: Session = { ...defaultSession(), arm, armPose };
  g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEY ? JSON.stringify(s) : null), setItem: () => {}, removeItem: () => {} } };
  const html = renderToStaticMarkup(createElement(StoreProvider, null, createElement(ArmDiagram, { arm })));
  return html.slice(html.indexOf('<svg width='), html.indexOf('</svg>', html.indexOf('<svg width=')));
}
const armOf = (motions: MotionType[]): ArmInputs =>
  motions.reduce<ArmInputs>((a, m) => addJoint(a, m), { ...defaultArmInputs(), joints: [] });

interface T { text: string; x1: number; x2: number; y1: number; y2: number }
/** The text boxes of the drawing: names in the text face at 12 px, everything else in the 10.5 px monospace (6.3 px a character). */
function texts(svg: string): T[] {
  return [...svg.matchAll(/<text x="(-?[\d.]+)" y="(-?[\d.]+)" text-anchor="(\w+)" class="([^"]+)">(.*?)<\/text>/g)].map((m) => {
    const text = m[5].replace(/<[^>]*>/g, '');
    const w = m[4] === 'dr-joint-name' ? labelWidth(text) - 2 : text.length * 6.3;
    const x = Number(m[1]);
    const y = Number(m[2]);
    const x1 = m[3] === 'start' ? x : m[3] === 'end' ? x - w : x - w / 2;
    return { text, x1, x2: x1 + w, y1: y - 8, y2: y + 1.5 };
  });
}
const clashes = (t: T[]) => t.flatMap((a, i) => t.slice(i + 1)
  .filter((b) => Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 1 && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 1)
  .map((b) => `${a.text} / ${b.text}`));

const ARMS: Record<string, ArmInputs> = {
  'the default arm': defaultArmInputs(),
  '3 joints': armOf(['yaw', 'pitch', 'pitch']),
  '6 joints': armOf(['yaw', 'pitch', 'pitch', 'roll', 'pitch', 'roll']),
  '8 joints': armOf(['yaw', 'pitch', 'pitch', 'roll', 'pitch', 'roll', 'pitch', 'roll']),
  'a roll first': armOf(['roll', 'yaw', 'pitch', 'yaw', 'pitch']),
};

describe('Schematic labels', () => {
  for (const [name, arm] of Object.entries(ARMS)) {
    for (const pose of ['ready', 'worst'] as const) {
      it(`${name}, ${pose} pose: no text on top of another, at phone and desktop width`, () => {
        for (const w of [358, 730]) {
          size.w = w;
          const svg = draw(arm, pose);
          const t = texts(svg);
          arm.joints.forEach((_, i) => expect(t.some((x) => x.text.startsWith(`J${i + 1}`)), `J${i + 1} at ${w} px`).toBe(true));
          expect(clashes(t), `${w} px`).toEqual([]);
          const h = Number(/^<svg width="\d+" height="(\d+)"/.exec(svg)![1]);
          for (const x of t) { expect(x.y1).toBeGreaterThan(-1); expect(x.y2).toBeLessThan(h + 1); }
        }
      });
    }
  }
  it('the phone drawing of the default arm keeps the full joint names', () => {
    size.w = 358;
    for (const pose of ['ready', 'worst'] as const) {
      const names = texts(draw(defaultArmInputs(), pose)).map((t) => t.text);
      for (const n of ['J1 base yaw', 'J2 shoulder pitch', 'J3 elbow pitch', 'J4 forearm roll', 'J5 wrist pitch']) expect(names).toContain(n);
    }
  });
});
