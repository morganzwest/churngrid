'use client';
import { type RefObject, useEffect, useLayoutEffect } from 'react';

const useSafeLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Puts a popup above everything, dialogs included, next to the control it belongs to (FR-165). It turns upwards when
 * there is no room below, stays on the screen, and follows while the page scrolls. `anchor` holds both.
 */
export function usePopup(options: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  popup: RefObject<HTMLElement | null>;
  close: () => void;
  /** At least as wide as the control. */
  stretch?: number | undefined;
  /** Anything that changes its size. */
  size?: unknown;
}) {
  const { open, anchor, popup, close, stretch, size } = options;
  useSafeLayoutEffect(() => {
    const box = popup.current;
    const from = anchor.current;
    if (!open || !box || !from) return;
    if (!box.matches(':popover-open')) box.showPopover();
    const place = () => {
      const r = from.getBoundingClientRect();
      if (!from.isConnected || r.width === 0 || r.bottom < 0 || r.top > innerHeight) return close();
      if (stretch !== undefined) box.style.minWidth = `${Math.min(innerWidth - 16, Math.max(r.width, stretch))}px`;
      const list = box.querySelector<HTMLElement>('.ddl');
      if (list) list.style.maxHeight = '';
      const below = innerHeight - r.bottom - 14;
      const above = r.top - 14;
      const height = box.offsetHeight;
      const up = height > below && above > below;
      const room = up ? above : below;
      if (list && height > room) list.style.maxHeight = `${Math.max(110, list.offsetHeight - (height - room))}px`;
      const left = Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, r.left));
      const top = up ? r.top - box.offsetHeight - 6 : r.bottom + 6;
      box.style.left = `${left}px`;
      box.style.top = `${Math.max(8, Math.min(innerHeight - box.offsetHeight - 8, top))}px`;
    };
    place();
    const scrolled = (e: Event) => {
      if (!(e.target instanceof Node) || !box.contains(e.target)) place();
    };
    addEventListener('scroll', scrolled, true);
    addEventListener('resize', place);
    return () => {
      removeEventListener('scroll', scrolled, true);
      removeEventListener('resize', place);
    };
  }, [open, anchor, popup, close, stretch, size]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (e.target instanceof Node && !anchor.current?.contains(e.target) && !popup.current?.contains(e.target))
        close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open, anchor, popup, close]);
}
