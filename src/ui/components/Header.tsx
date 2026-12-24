import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './Icon';
import { parseNumberText } from './NumberField';
import { refocus } from './refocus';
import { useStore } from '../store';
import { IMPERIAL, METRIC, QUANTITIES, UNIT_OPTIONS, systemOf, type Quantity } from '../units';

export const OPEN_ASSUMPTIONS_EVENT = 'cgd-open-assumptions';
export const OPEN_HELP_EVENT = 'cgd-open-help';

const QUANTITY_LABEL: Record<Quantity, string> = { length: 'Length', mass: 'Mass', force: 'Force', torque: 'Torque', stress: 'Stress' };

// ---------------------------------------------------------------------------
// Units: a mm | in switch plus a popover with one choice per quantity
// ---------------------------------------------------------------------------

function UnitsControl() {
  const { state, dispatch } = useStore();
  const sys = systemOf(state.units);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const set = (units: typeof METRIC) => dispatch({ type: 'units', units });
  const onSwitchKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      set(sys === 'imperial' ? METRIC : IMPERIAL);
    }
  };

  return (
    <div className="units" ref={wrap}>
      <div className="unitswitch" role="radiogroup" aria-label="Units" onKeyDown={onSwitchKey}>
        <button type="button" role="radio" aria-checked={sys === 'metric'} tabIndex={sys === 'imperial' ? -1 : 0}
          className={`unitswitch-btn${sys === 'metric' ? ' is-on' : ''}`} title="Metric: mm, g, N, N·m, MPa" onClick={() => set(METRIC)}>
          mm
        </button>
        <button type="button" role="radio" aria-checked={sys === 'imperial'} tabIndex={sys === 'imperial' ? 0 : -1}
          className={`unitswitch-btn${sys === 'imperial' ? ' is-on' : ''}`} title="Imperial: in, oz, lbf, lbf·in, ksi" onClick={() => set(IMPERIAL)}>
          in
        </button>
      </div>
      <button
        ref={trigger}
        type="button"
        className="tb-link units-trigger"
        aria-label={`Units for each quantity${sys === 'custom' ? ' (custom)' : ''}`}
        title="Choose the unit of each quantity"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="units-trigger-text">Units{sys === 'custom' ? ' (custom)' : ''}</span>
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <div id={popId} className="popover units-pop" role="dialog" aria-label="Choose units">
          <p className="units-pop-note">Everything is stored in SI. Changing units only changes how numbers are shown and typed.</p>
          <div className="units-pop-grid">
            {QUANTITIES.map((q) => (
              <label key={q} className="units-pop-row">
                <span>{QUANTITY_LABEL[q]}</span>
                <span className="sf-box">
                  <select
                    className="sf-select"
                    value={state.units[q]}
                    onChange={(e) => set({ ...state.units, [q]: e.target.value } as typeof METRIC)}
                  >
                    {UNIT_OPTIONS[q].map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                  <Icon name="chevron" size={14} className="sf-chevron" />
                </span>
              </label>
            ))}
          </div>
          <div className="units-pop-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => set(METRIC)}>All metric</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => set(IMPERIAL)}>All imperial</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Undo and redo: two buttons (in the session menu on a phone) and the usual keys
// ---------------------------------------------------------------------------

const MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform ?? '');
const UNDO_KEYS = MAC ? '⌘Z' : 'Ctrl+Z';
const REDO_KEYS = MAC ? '⇧⌘Z' : 'Ctrl+Shift+Z';

/** What a key press asks for: Ctrl/Cmd+Z undoes, with Shift (or Ctrl+Y) it redoes. null: leave the key to the browser. */
export function undoKey(e: Pick<globalThis.KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  return k === 'y' && e.ctrlKey && !e.shiftKey ? 'redo' : null;
}

function UndoRedo() {
  const { canUndo, canRedo, undo, redo } = useStore();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const what = undoKey(e);
      // an open dialog covers the design, and half a number is still only text: the browser's own undo brings that back
      const el = e.target;
      const text = el instanceof HTMLInputElement && el.inputMode === 'decimal' && typeof parseNumberText(el.value) !== 'number';
      if (!what || text || e.isComposing || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (what === 'undo') undo(); else redo();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [undo, redo]);
  // the last step switches its button off: the focus moves to the other one
  const press = (go: () => void) => { go(); refocus(() => box.current?.querySelector<HTMLElement>('button:not(:disabled)')); };
  return (
    <div className="tb-undo" role="group" aria-label="Undo and redo" ref={box}>
      <button type="button" className="icon-btn" aria-label="Undo" disabled={!canUndo} onClick={() => press(undo)}
        title={canUndo ? `Undo: ${canUndo} (${UNDO_KEYS})` : 'Nothing to undo'}>
        <Icon name="undo" size={18} />
      </button>
      <button type="button" className="icon-btn" aria-label="Redo" disabled={!canRedo} onClick={() => press(redo)}
        title={canRedo ? `Redo: ${canRedo} (${REDO_KEYS})` : 'Nothing to redo'}>
        <Icon name="redo" size={18} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Session menu
// ---------------------------------------------------------------------------

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function MenuButton() {
  const { exportJson, importJson, resetAll, notify, canUndo, canRedo, undo, redo } = useStore();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const dlg = useRef<HTMLDialogElement>(null);
  const menuId = useId();
  // the entries that can be used now: undo and redo show on a phone only
  const usable = () => items.current.filter((x): x is HTMLButtonElement => !!x && !x.disabled && x.offsetParent !== null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    window.setTimeout(() => usable()[0]?.focus(), 0);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (confirm && !d.open) d.showModal();
    if (!confirm && d.open) d.close();
  }, [confirm]);

  const onMenuKey = (e: KeyboardEvent) => {
    const list = usable();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); list[list.length - 1]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      if (f.size > 2_000_000) {
        notify('error', 'That file is too large to be a session export (over 2 MB).');
        return;
      }
      importJson(await f.text());
    } catch {
      notify('error', 'Could not read that file.');
    } finally {
      if (file.current) file.current.value = '';
    }
  };

  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Session menu"
        title="Export, import or reset"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="more" size={20} />
      </button>
      {open && (
        <div id={menuId} className="popover menu" role="menu" aria-label="Session" onKeyDown={onMenuKey}>
          <div className="menu-undo">
            <button ref={(el) => { items.current[4] = el; }} role="menuitem" type="button" className="menu-item" disabled={!canUndo}
              onClick={() => { setOpen(false); undo(); refocus(() => trigger.current); }}>
              <Icon name="undo" size={15} /> <span>Undo<small>{canUndo ? cap(canUndo) : 'Nothing to undo'}</small></span>
            </button>
            <button ref={(el) => { items.current[5] = el; }} role="menuitem" type="button" className="menu-item" disabled={!canRedo}
              onClick={() => { setOpen(false); redo(); refocus(() => trigger.current); }}>
              <Icon name="redo" size={15} /> <span>Redo<small>{canRedo ? cap(canRedo) : 'Nothing to redo'}</small></span>
            </button>
            <div className="menu-sep" role="separator" />
          </div>
          <button ref={(el) => { items.current[0] = el; }} role="menuitem" type="button" className="menu-item"
            onClick={() => { setOpen(false); exportJson(); refocus(() => trigger.current); }}>
            <Icon name="download" size={15} /> <span>Export JSON<small>Save this arm to a file</small></span>
          </button>
          <button ref={(el) => { items.current[1] = el; }} role="menuitem" type="button" className="menu-item"
            onClick={() => { setOpen(false); file.current?.click(); refocus(() => trigger.current); }}>
            <Icon name="upload" size={15} /> <span>Import JSON<small>Open an arm you saved before</small></span>
          </button>
          <button ref={(el) => { items.current[2] = el; }} role="menuitem" type="button" className="menu-item"
            onClick={() => { setOpen(false); window.dispatchEvent(new Event(OPEN_ASSUMPTIONS_EVENT)); }}>
            <Icon name="help" size={15} /> <span>Assumptions and limits<small>What the calculation leaves out</small></span>
          </button>
          <div className="menu-sep" role="separator" />
          <button ref={(el) => { items.current[3] = el; }} role="menuitem" type="button" className="menu-item is-danger"
            onClick={() => { setOpen(false); setConfirm(true); }}>
            <Icon name="reset" size={15} /> <span>Reset to defaults<small>Start again with the example arm</small></span>
          </button>
        </div>
      )}
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
      <dialog
        ref={dlg}
        className="dialog"
        aria-labelledby={`${menuId}-t`}
        onClose={() => { setConfirm(false); trigger.current?.focus(); }}
        onClick={(e) => { if (e.target === dlg.current) setConfirm(false); }}
      >
        <div className="dialog-body">
          <h2 id={`${menuId}-t`} className="dialog-title">Reset to defaults?</h2>
          <p className="dialog-text">
            This brings back the example arm, its four gearboxes, the Custom gearbox and the usual DXF export settings.
            The units, the theme, the layout and the 3D pose stay as they are.
            You can undo it until you close the page. To keep your values for longer, use Export JSON first.
          </p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary btn-md" onClick={() => setConfirm(false)} autoFocus>Cancel</button>
            <button type="button" className="btn btn-danger btn-md" onClick={() => { setConfirm(false); resetAll(); }}>
              Reset everything
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Title block
// ---------------------------------------------------------------------------

export function Header() {
  const { dispatch, resolvedTheme } = useStore();
  const dark = resolvedTheme === 'dark';
  return (
    <header className="app-header">
      <div className="titleblock">
        <div className="titleblock-inner">
          <div className="tb-left">
            <span className="tb-title">Cycloidal Gearbox Simulator</span>
            <span className="tb-sub">Check and design the gearboxes of a robot arm</span>
          </div>
          <div className="tb-right">
            <UndoRedo />
            <UnitsControl />
            <button type="button" className="tb-link tb-help" aria-label="Help" title="How this works, and what the words mean" onClick={() => window.dispatchEvent(new Event(OPEN_HELP_EVENT))}>
              <Icon name="help" size={18} /><span className="tb-help-text">Help</span>
            </button>
            <button type="button" className="tb-link tb-assumptions" onClick={() => window.dispatchEvent(new Event(OPEN_ASSUMPTIONS_EVENT))}>
              Assumptions
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => dispatch({ type: 'theme', theme: dark ? 'light' : 'dark' })}
            >
              <Icon name={dark ? 'sun' : 'moon'} size={18} />
            </button>
            <MenuButton />
          </div>
        </div>
      </div>
    </header>
  );
}
