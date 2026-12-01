import {type RefObject, useLayoutEffect} from 'react';

/**
 * Applies a dnd-kit transform / transition to an element through `element.style` in a layout effect (allowed by the
 * CSP, as `ui.md` says for computed positions), never a `style={}` prop. Empty strings clear what was set.
 */
export function useDragStyle(ref: RefObject<HTMLElement | null>, transform: string | undefined, transition?: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.transform = transform ?? '';
    el.style.transition = transition ?? '';
  }, [ref, transform, transition]);
}
