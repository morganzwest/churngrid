'use client';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef } from 'react';

/** Replaces a form once an email is on its way, and tells a screen reader so. */
export function Sent(props: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <>
      <div>
        <h1 ref={title} tabIndex={-1}>
          Check your email
        </h1>
        <p className="muted">{props.children}</p>
      </div>
      <p className="muted small">Nothing after a few minutes? Look in your junk mail, then ask again.</p>
      <p className="small">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </>
  );
}
