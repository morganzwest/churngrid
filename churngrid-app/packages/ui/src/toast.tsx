'use client';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck } from './icons.tsx';

interface Toast {
  id: number;
  text: string;
  bad: boolean;
}
type Say = (text: string, tone?: 'ok' | 'bad') => void;
const SayContext = createContext<Say>(() => {});
const ToastsContext = createContext<readonly Toast[]>([]);
/** Says briefly that something happened. Anything a person has to act on belongs in a message on the page. */
export const useToast = () => useContext(SayContext);

export function Toasts(props: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const say = useCallback<Say>((text, tone = 'ok') => {
    const id = next.current++;
    setToasts((now) => [...now.slice(-2), { id, text, bad: tone === 'bad' }]);
    setTimeout(() => setToasts((now) => now.filter((t) => t.id !== id)), tone === 'bad' ? 7000 : 4200);
  }, []);
  useEffect(() => {
    const area = box.current;
    if (!area) return;
    // Shown again each time, so that it is above a dialog opened since
    if (area.matches(':popover-open')) area.hidePopover();
    if (toasts.length > 0) area.showPopover();
  }, [toasts]);
  return (
    <SayContext value={say}>
      <ToastsContext value={toasts}>{props.children}</ToastsContext>
      {/* Always there. A screen reader says what appears inside, but not what arrives together with its area */}
      <div role="status" aria-atomic="false">
        <div ref={box} className="toasts" popover="manual">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.bad ? <CircleAlert className="ic" /> : <CircleCheck className="ic" />}
              <span>{t.text}</span>
            </div>
          ))}
        </div>
      </div>
    </SayContext>
  );
}

/** An open dialog hides everything else from a screen reader, toasts as well. So it says them itself. */
export function ToastsAloud() {
  const toasts = useContext(ToastsContext);
  return (
    <div className="sr" role="status" aria-atomic="false">
      {toasts.map((t) => (
        <p key={t.id}>{t.text}</p>
      ))}
    </div>
  );
}
