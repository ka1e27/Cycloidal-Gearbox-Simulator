// Joint labels of the pose explorer (pure, no React): greedy placement in screen space after projection.
// The most important label (the joint under the pointer, else the selected one) is placed first and keeps its full text;
// the others try their full text first and fall back to the short form ("J7 22%") when the full one finds no free spot.
import { placeLabels, type Box, type Dir, type LabelPlacement } from './armLayout';

export interface PoseLabelReq {
  key: number;
  /** anchor (the joint centre on screen) and the radius of its symbol, px */
  ax: number;
  ay: number;
  r: number;
  full: string;
  short: string;
  /** higher = placed earlier */
  importance: number;
  /** never shortened */
  keepFull: boolean;
  /** directions to try first (default: up and to the right) */
  prefer?: Dir[];
}
export interface PoseLabel extends LabelPlacement { text: string; short: boolean }

export const LABEL_H = 15;
/** Width of a label at 12 px in IBM Plex Sans semibold, estimated a few percent wide (no DOM here to measure it in), px. */
export function labelWidth(text: string): number {
  let w = 2;
  for (const c of text) {
    w += c === ' ' ? 2.9 : /[mwMW%]/.test(c) ? 10.8 : /[ijl.,:;!|']/.test(c) ? 3.6 : /[ftrI()°/-]/.test(c) ? 4.9 : /[A-Z]/.test(c) ? 8 : 7;
  }
  return w;
}

export function placePoseLabels(reqs: PoseLabelReq[], obstacles: Box[], bounds: { W: number; H: number }): PoseLabel[] {
  const order = [...reqs].sort((a, b) => (b.keepFull ? 1 : 0) - (a.keepFull ? 1 : 0) || b.importance - a.importance || a.key - b.key);
  const taken: Box[] = [...obstacles];
  const out: PoseLabel[] = [];
  const upRight: Dir[] = ['NE', 'E', 'SE', 'N', 'S', 'W', 'NW', 'SW'];
  for (const r of order) {
    const one = (text: string) => placeLabels([{ key: r.key, ax: r.ax, ay: r.ay, r: r.r, w: labelWidth(text), h: LABEL_H, prefer: r.prefer ?? upRight }], taken, bounds)[0];
    let text = r.full;
    let p = one(text);
    let short = false;
    if (!p.clear && !r.keepFull && r.short !== r.full) {
      const q = one(r.short);
      text = r.short;
      p = q;
      short = true;
    }
    taken.push({ ...p.box, text: true });
    out.push({ ...p, text, short });
  }
  return out.sort((a, b) => Number(a.key) - Number(b.key));
}
