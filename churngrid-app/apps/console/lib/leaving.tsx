'use client';
import { Button, Dialog } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Asks before a page with changes that are not saved is left, by a link, a menu or closing it (FR-4). The browser's own way
 * back cannot be held.
 */
export function useLeaving(push: (address: string) => void) {
  const held = useRef(new Set<string>());
  const [next, setNext] = useState<() => void>();
  const hold = useCallback((what: string, unsaved: boolean) => {
    if (unsaved) held.current.add(what);
    else held.current.delete(what);
  }, []);
  const leave = useCallback((go: () => void) => (held.current.size > 0 ? setNext(() => go) : go()), []);
  useEffect(() => {
    const closing = (e: BeforeUnloadEvent) => held.current.size > 0 && e.preventDefault();
    // Before the router's own link hears of it
    const clicked = (e: MouseEvent) => {
      const link = (e.target as Element).closest('a');
      const elsewhere = e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || link?.target || link?.download;
      if (held.current.size === 0 || !link?.href || elsewhere || link.origin !== location.origin) return;
      if (link.pathname === location.pathname && (link.hash || link.search === location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      setNext(() => () => push(link.pathname + link.search + link.hash));
    };
    window.addEventListener('beforeunload', closing);
    document.addEventListener('click', clicked, true);
    return () => {
      window.removeEventListener('beforeunload', closing);
      document.removeEventListener('click', clicked, true);
    };
  }, [push]);
  const stay = () => setNext(undefined);
  const dialog = (
    <Dialog
      open={next !== undefined}
      onClose={stay}
      title="Leave without saving?"
      about="Your changes on this page will be lost."
      footer={
        <>
          <Button onClick={stay}>Stay</Button>
          <Button
            kind="danger"
            onClick={() => {
              stay();
              next?.();
            }}
          >
            Leave without saving
          </Button>
        </>
      }
    />
  );
  return { hold, leave, dialog };
}
