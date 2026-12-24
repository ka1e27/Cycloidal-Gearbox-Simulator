import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

type Find = () => HTMLElement | null | undefined;

/** The control with the focus got it from the keyboard: its focus ring shows. */
function fromKeyboard(): boolean {
  try { return !!document.activeElement?.matches(':focus-visible'); } catch { return false; /* old browser */ }
}

/** Once the page has updated: when nothing has the focus (or a button that is switched off now), give it to what `find` returns. */
function focusIfNone(find: Find): void {
  window.setTimeout(() => {
    const now = document.activeElement;
    if (!now || now === document.body || now.matches(':disabled')) find()?.focus();
  }, 0);
}

/**
 * Some buttons go away when they are pressed: "More…", a fix once it is applied, a link that opens another joint. The
 * browser then drops the keyboard focus to the top of the page. Call this while handling the press, and the focus moves
 * to what `find` returns instead. A press with a mouse or a finger is left alone, so no text field gets the cursor and
 * no on-screen keyboard opens.
 */
export function refocus(find: Find): void {
  if (fromKeyboard()) focusIfNone(find);
}

/**
 * The same for a button that goes away later than the press, such as a suggested fix: it stays until the new fixes are
 * known. `find` is called with the button while it is still in its place; what it returns is called once it is gone.
 */
export function useFocusAfter(button: RefObject<HTMLElement | null>, find: (button: HTMLElement) => Find): void {
  const how = useRef(find);
  how.current = find;
  useLayoutEffect(() => {
    const el = button.current;
    return () => { if (el && el === document.activeElement && fromKeyboard()) focusIfNone(how.current(el)); };
  }, [button]);
}

/** The same for a button that switches itself off (a reset): the focus moves to the header of the section it is in. */
export function refocusSection(button: HTMLElement): void {
  const section = button.closest('.insp-sec');
  refocus(() => section?.querySelector<HTMLElement>('.insp-sec-toggle'));
}

/**
 * The same for a button that starts a search. It turns into Cancel and goes away with the search, so the focus moves to
 * the answer once that is there. Call the returned function when the button is pressed.
 */
export function useFocusAnswer(running: boolean, answer: RefObject<HTMLElement | null>): () => void {
  const byKey = useRef(false);
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running && byKey.current) {
      byKey.current = false;
      focusIfNone(() => answer.current);
    }
    was.current = running;
  }, [running, answer]);
  return () => {
    byKey.current = fromKeyboard();
    refocus(() => answer.current);
  };
}
