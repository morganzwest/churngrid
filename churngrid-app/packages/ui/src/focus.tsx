'use client';
import { useEffect } from 'react';

/**
 * Whoever presses a button that then goes, such as the one in a row that is removed, would have the focus nowhere and
 * begin again at the top of the window. This gives it to the heading of the dialog or the page that is left.
 */
export function KeepFocus() {
  useEffect(() => {
    // Somebody may be in a field before this has started
    let last: EventTarget | null = document.activeElement;
    const onFocus = (e: FocusEvent) => {
      last = e.target;
    };
    // Whoever clicks beside everything wants the focus nowhere
    const onPointer = () => {
      last = null;
    };
    const gone = new MutationObserver(() => {
      if (!(last instanceof HTMLElement) || last.isConnected) return;
      last = null;
      // A screen that puts the focus somewhere itself does so by then
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
        const place = dialog
          ? (dialog.querySelector<HTMLElement>('[data-first]') ?? dialog.querySelector('h2'))
          : document.querySelector<HTMLElement>('main h1');
        place?.focus({ preventScroll: true });
      });
    });
    gone.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      gone.disconnect();
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);
  return null;
}
