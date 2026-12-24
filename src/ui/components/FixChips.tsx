// Buttons that apply a fix from the fix engine: the field chip of Gearbox design ("▲ 92 mm fixes it"), the "How to fix"
// line of a check row, and the small count badges. The side effects show on hover and keyboard focus; a click applies
// the fix as one undoable step.
import { useId, useRef, useState } from 'react';
import type { Fix, FixCheckEntry, FixReport } from '../../calc';
import { fixCountText, fixResultText, fixWord, fixesGearbox, settles } from '../fixes';
import { util } from '../format';
import { checkNameOf, fixCosts, fixPhrase } from '../plain';
import { useFocusAfter } from './refocus';
import { useStore } from '../store';
import type { U } from '../units';

const ARROW: Record<Fix['direction'], string> = { up: '▲', down: '▼', change: '→' };

/** Target value of a fix in the display units: "92 mm" / "3.62 in", "2", "Aluminum 7075-T6". */
export function fixToText(f: Fix, u: U): string {
  if (f.toValue != null && (f.field === 'D' || f.field === 'e' || f.field === 'L')) {
    return u.fu('length', f.toValue, { dp: f.field === 'D' ? 1 : 3, trim: true });
  }
  if (f.field === 'discs') return `${f.toValue} discs`;
  if (f.field === 'Zp') return f.to;
  return u.text(f.to);
}

/** What a fix does and what else it changes, in a few plain sentences (hover and focus text). */
export function fixCostText(fix: Fix, u: U): string {
  const what = fixPhrase(fix);
  const top = checkNameOf(fix.governingId, fix.governing);
  const at = `${util(fix.newMaxUtil)} of its limit`;
  // a change of the geometry cannot help a motor: with the motor on top, tell what it does for the gearbox
  const res = fix.governingId === 'motor' && fix.field !== 'Zp' ? `The gearbox is then at ${util(fix.gearboxUtil)} of its limit. The motor stays as it is.`
    : fix.passesTarget ? `Every check then passes. The highest is ${top}, at ${at}.`
      : `The highest is then ${top}, at ${at}${fix.passesLimit ? ', so it holds without margin' : ', still too much'}.`;
  const exact = fix.exactMin != null && fix.field === 'L' ? ` The thinnest that works is ${u.fu('length', fix.exactMin, { dp: 2, trim: true })}.` : '';
  return u.text(`${what.charAt(0).toUpperCase()}${what.slice(1)}. ${res} ${fixCosts(fix)}`) + exact;
}

/**
 * Chip next to a field in Gearbox design: "▲ 92 mm fixes it" / "▲ 12.7 mm helps (0.96)". What it costs shows under it on
 * hover and keyboard focus (in the flow, so a scrolling column never clips it); a click applies it.
 */
export function FixChip({ fix, report, onApply }: { fix: Fix; report: FixReport; onApply: (f: Fix) => void }) {
  const { u } = useStore();
  const id = useId();
  // once the value is in, the chip goes away: the focus then moves to the field it belongs to
  const chip = useRef<HTMLButtonElement>(null);
  useFocusAfter(chip, (el) => {
    const field = el.closest('.row');
    return () => field?.querySelector<HTMLElement>('input, select, [role="radio"][aria-checked="true"]');
  });
  // the word says what the colour and the border say: "fixes it" or "helps", with where the highest check ends up
  const word = fixWord(fix, report);
  return (
    <span className="fix-chip-wrap">
      <button ref={chip} type="button" className={`fix-chip${settles(fix, report) ? ' is-pass' : ''}`} aria-describedby={id} onClick={() => onApply(fix)}
        aria-label={`Apply: ${fix.label} to ${fixToText(fix, u)}, ${word}`}>
        <span>{ARROW[fix.direction]} {fixToText(fix, u)} {word}</span>
      </button>
      <span className="fix-cost" id={id}>{fixCostText(fix, u)} Click to apply; you can undo it.</span>
    </span>
  );
}

/** "How to fix" line under a check row: the top 3 fixes that lower this check, with what the hovered / focused one costs. */
export function FixLine({ entry, report, onApply, max = 3 }: { entry: FixCheckEntry; report: FixReport; onApply: (f: Fix) => void; max?: number }) {
  const { u } = useStore();
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const items = entry.fixes.slice(0, max).map((i) => report.fixes[i]).filter(Boolean);
  if (!items.length) {
    return <div className="fix-line"><span className="fix-line-h">How to fix</span> <span className="muted">No single change helps here. Try the Design Advisor.</span></div>;
  }
  const shown = active != null ? items[active] : null;
  return (
    <div className="fix-line" onMouseLeave={() => setActive(null)}>
      <span className="fix-line-h">How to fix</span>
      {items.map((f, i) => (
        <FixButton key={`${f.field}-${f.to}`} fix={f} costId={`${id}-${i}`} onShow={(on) => setActive(on ? i : null)} onApply={() => onApply(f)} />
      ))}
      {shown && <span className="fix-line-cost" aria-hidden="true">{fixCostText(shown, u)} Click to apply; you can undo it.</span>}
    </div>
  );
}

function FixButton({ fix: f, costId, onShow, onApply }: { fix: Fix; costId: string; onShow: (on: boolean) => void; onApply: () => void }) {
  const { u } = useStore();
  // it goes away once the check is fine again: the focus then moves to the next button of the line, or to the section
  const btn = useRef<HTMLButtonElement>(null);
  useFocusAfter(btn, (el) => {
    const line = el.closest('.fix-line');
    const section = el.closest('.insp-sec');
    return () => (line?.isConnected ? line.querySelector<HTMLElement>('button') : null) ?? section?.querySelector<HTMLElement>('.insp-sec-toggle');
  });
  return (
    <button ref={btn} type="button" className={`fix-btn${fixesGearbox(f) ? ' is-pass' : ''}`} aria-describedby={costId}
      onMouseEnter={() => onShow(true)} onFocus={() => onShow(true)} onBlur={() => onShow(false)} onClick={onApply}>
      {u.text(f.short)} <span className="fix-btn-res">({fixResultText(f)})</span>
      <span className="visually-hidden" id={costId}>{fixCostText(f, u)}</span>
    </button>
  );
}

/** Small count badge: "4 fixes". `invite`: the section is closed, so its tooltip says to open it. */
export function FixBadge({ fixes, report, invite }: { fixes: Fix[]; report: FixReport | null; invite?: boolean }) {
  const text = report && fixCountText(fixes, report);
  if (!text) return null;
  const pass = fixes.some((f) => settles(f, report!));
  const marked = pass ? 'the fields that can fix the design are marked' : 'the marked fields help, but it takes two or more of them';
  return (
    <span className={`fix-badge${pass ? ' is-pass' : ''}`} title={invite ? `Open this section: ${marked}` : marked.charAt(0).toUpperCase() + marked.slice(1)}>
      {text}
    </span>
  );
}
