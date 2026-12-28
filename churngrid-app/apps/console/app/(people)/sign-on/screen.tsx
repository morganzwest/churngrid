'use client';
import { SIGN_ON_FAULTS, type SignOnFault } from '@churngrid/contract';
import { Message } from '@churngrid/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { tell } from '../../../lib/company.ts';

/** Where the window of a test, or of proving again, ends. The page that opened it hears how it went. */
export function Screen() {
  const [back, setBack] = useState<{ kind: string; outcome: string }>();
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const found = { kind: query.get('kind') ?? '', outcome: query.get('outcome') ?? '' };
    setBack(found);
    tell(found);
    if (found.outcome === 'ok') window.close();
  }, []);
  const fault = SIGN_ON_FAULTS[back?.outcome as SignOnFault];
  return (
    <>
      <h1>Company sign-on</h1>
      {back?.outcome === 'ok' && (
        <Message tone="ok" title={back.kind === 'test' ? 'The test passed.' : 'Confirmed.'}>
          Close this window and carry on where you were.
        </Message>
      )}
      {fault && (
        <Message tone="bad" title={back?.kind === 'test' ? 'The test did not pass.' : 'Not confirmed.'}>
          {fault}
        </Message>
      )}
      {fault && <p className="muted">Close this window and try again from the page you came from.</p>}
      <p className="small">
        <Link href="/workspaces">Go to your workspaces</Link>
      </p>
    </>
  );
}
