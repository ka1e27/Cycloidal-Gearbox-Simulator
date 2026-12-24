import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { Icon } from './Icon';
import { refocus } from './refocus';
import { useStore, type Toast } from '../store';

const WORD = { info: 'Note', success: 'Done', error: 'Error' } as const;

/** How long a message stays, ms: long enough to read it, and longer when it has a button (Undo) or says what went wrong. */
export function toastTime(t: Pick<Toast, 'kind' | 'text' | 'action'>): number {
  const read = 3000 + 60 * t.text.length;
  return Math.max(read, t.action || t.kind === 'error' ? 15000 : 5000);
}

function Message({ t, onLeave }: { t: Toast; onLeave: () => void }) {
  const { dismissToast } = useStore();
  // it waits while the pointer is on it or one of its buttons has the focus
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = over || focused;
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => dismissToast(t.id), toastTime(t));
    return () => window.clearTimeout(timer);
  }, [held, t, dismissToast]);
  return (
    <div className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}
      onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <span className="toast-tag">{WORD[t.kind]}</span>
      <span>{t.text}</span>
      {t.action && (
        <button type="button" className="toast-act" onClick={() => { onLeave(); t.action!.run(); dismissToast(t.id); }}>{t.action.label}</button>
      )}
      <button type="button" className="toast-x" onClick={() => { onLeave(); dismissToast(t.id); }} aria-label="Dismiss message">
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

export function Toasts() {
  const { toasts, storageOk } = useStore();
  // where the focus was before it came to a message: it goes back there when the message closes
  const from = useRef<HTMLElement | null>(null);
  const onFocus = (e: FocusEvent<HTMLElement>) => {
    const was = e.relatedTarget as HTMLElement | null;
    if (!was || !e.currentTarget.contains(was)) from.current = was;
  };
  const onLeave = () => refocus(() => (from.current?.isConnected ? from.current : document.querySelector<HTMLElement>('.rail-main[aria-current="true"], .strip-chip.is-sel')));
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false" onFocus={onFocus}>
      {!storageOk && (
        <div className="toast toast-info" role="status">
          <span className="toast-tag">{WORD.info}</span>
          <span>Browser storage is unavailable, so this session will not be remembered. Use Export JSON to keep it.</span>
        </div>
      )}
      {toasts.map((t) => <Message key={t.id} t={t} onLeave={onLeave} />)}
    </div>
  );
}
