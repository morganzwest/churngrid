'use client';
import { LoaderCircle, type LucideIcon } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';

type Common = {
  /** One primary button on a screen or dialog. Danger only for what removes or cannot be undone. */
  kind?: 'primary' | 'plain' | 'danger';
  small?: boolean;
  icon?: LucideIcon;
  /** Says so, turns, and cannot be pressed twice. */
  busy?: boolean;
  /** Why it cannot be used, such as the role that can (FR-3). */
  why?: string | undefined;
};
export type ButtonProps = Common &
  Omit<ComponentPropsWithRef<'button'>, 'children' | 'aria-label'> &
  ({ children: ReactNode; label?: never } | { children?: never; label: string; icon: LucideIcon });

export function Button({ kind, small, icon, busy, why, label, children, className, ...rest }: ButtonProps) {
  const Icon = busy ? LoaderCircle : icon;
  const classes = ['btn', kind, small && 'sm', !children && 'icon', className].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      {...rest}
      className={classes}
      disabled={rest.disabled || busy || Boolean(why)}
      aria-label={label}
      aria-busy={busy || undefined}
      title={why ?? label ?? rest.title}
    >
      {Icon && <Icon className={busy ? 'ic spin' : 'ic'} aria-hidden />}
      {children && <span>{children}</span>}
    </button>
  );
}

export function LinkButton(props: ComponentPropsWithRef<'button'>) {
  return <button type="button" {...props} className="link" />;
}
