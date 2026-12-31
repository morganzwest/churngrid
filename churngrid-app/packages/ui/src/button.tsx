'use client';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Busy, type Icon } from './icons.tsx';
import { useToast } from './toast.tsx';

type Common = {
  /** One primary button on a screen or dialog. Danger only for what removes or cannot be undone. */
  kind?: 'primary' | 'plain' | 'danger';
  small?: boolean;
  icon?: Icon;
  /** Says so, turns, and cannot be pressed twice. */
  busy?: boolean;
  /** Something new is behind it. The label says so in words. */
  dot?: boolean;
  /** Why it cannot be used, such as the role that can (FR-3). Pressing it says so, for a keyboard and a finger. */
  why?: string | undefined;
};
export type ButtonProps = Common &
  Omit<ComponentPropsWithRef<'button'>, 'children' | 'aria-label'> &
  ({ children: ReactNode; label?: never } | { children?: never; label: string; icon: Icon });

export function Button({
  kind,
  small,
  icon,
  busy,
  dot,
  why,
  label,
  children,
  className,
  disabled,
  onClick,
  ...rest
}: ButtonProps) {
  const say = useToast();
  const off = disabled || busy || Boolean(why);
  const Icon = busy ? Busy : icon;
  const classes = ['btn', kind, small && 'sm', !children && 'icon', className].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      {...rest}
      className={classes}
      // The browser would take the focus away from a disabled button, and nobody could reach the reason
      aria-disabled={off || undefined}
      onClick={(e) => {
        if (!off) return onClick?.(e);
        e.preventDefault();
        if (why && !busy) say(why, 'bad');
      }}
      aria-label={label}
      aria-busy={busy || undefined}
      title={why ?? label ?? rest.title}
    >
      {Icon && <Icon className={busy ? 'ic spin' : 'ic'} />}
      {children && <span>{children}</span>}
      {dot && <span className="dot" />}
    </button>
  );
}

export function LinkButton(props: ComponentPropsWithRef<'button'>) {
  return <button type="button" {...props} className="link" />;
}
