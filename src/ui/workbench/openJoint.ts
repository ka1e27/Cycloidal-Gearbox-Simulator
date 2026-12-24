import { refocus } from '../components/refocus';
import { useStore } from '../store';

/** Opens a joint from a link inside the inspector. The link goes away with the Arm page, so the focus moves to the joint's page. */
export function useOpenJoint(): (id: string) => void {
  const { selectItem } = useStore();
  return (id) => {
    selectItem(id);
    refocus(() => document.querySelector<HTMLElement>('.insp-frame'));
  };
}
