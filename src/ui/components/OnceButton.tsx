// A button whose offer is gone once it is taken ("Use 24:1", "Set η 0.78"): it disappears with the change it makes, so the
// keyboard focus moves to the header of its section instead of getting lost.
import { useRef, type ComponentProps } from 'react';
import { Button } from './primitives';
import { useFocusAfter } from './refocus';

export function OnceButton(props: Omit<ComponentProps<typeof Button>, 'ref'>) {
  const btn = useRef<HTMLButtonElement>(null);
  useFocusAfter(btn, (el) => {
    const section = el.closest('.insp-sec');
    return () => section?.querySelector<HTMLElement>('.insp-sec-toggle');
  });
  return <Button ref={btn} {...props} />;
}
