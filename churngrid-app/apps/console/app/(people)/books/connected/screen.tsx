'use client';
import { Message } from '@churngrid/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { cameFor } from '../../../../lib/books.tsx';
import type { Me } from '../../../../lib/me.ts';

/** Where an accounting system or Google sends somebody back to. It has one address for every workspace, and `state` says which. */
export function Screen() {
  const router = useRouter();
  const [problem, setProblem] = useState('');
  const [back, setBack] = useState({ to: '/workspaces', name: 'Go to your workspaces' });
  const sent = useRef(false);
  useEffect(() => {
    // What it sent works once, and an effect may run twice
    if (sent.current) return;
    sent.current = true;
    const query = new URLSearchParams(location.search);
    const [code, state] = [query.get('code'), query.get('state') ?? ''];
    // QuickBooks names the company here, and Google the sheet
    const company = query.get('realmId') ?? query.get('picked_file_ids') ?? undefined;
    // It has no business in the history of the browser
    history.replaceState(null, '', location.pathname);
    const [, org, workspace] = /^(org_\w{26})\.(ws_\w{26})\./.exec(state) ?? [];
    if (!org)
      return setProblem(
        'This page only works when another service sends you here, after you approved ChurnGrid there. Start from “Add a source”.',
      );
    const source = cameFor();
    const page = `/w/${workspace}/sources${source ? `/${source}` : ''}`;
    setBack({ to: page, name: source ? 'Back to the source' : 'Back to your sources' });
    if (!code)
      return setProblem(
        'ChurnGrid was not approved there, so nothing was connected. To try again, go back and connect it once more.',
      );
    const finish = async () => {
      const { token } = await ask<Me>('/me');
      const path = `/organisations/${org}/workspaces/${workspace}/connections/approved`;
      return ask<{ id: string; kind: string }>(path, { code, state, company }, token);
    };
    finish().then(
      ({ id, kind }) => router.replace(`${page}?${new URLSearchParams({ connection: id, kind })}`),
      (e: Refused) => {
        if (e.problem.status !== 401) return setProblem(e.message);
        setProblem(
          'You were signed out before this was finished, so nothing was connected. Sign in, open Sources, and connect it once more.',
        );
        setBack({ to: '/sign-in', name: 'Sign in' });
      },
    );
  }, [router]);
  return (
    <>
      <h1>{problem ? 'Nothing was connected' : 'Connecting'}</h1>
      {problem ? (
        <>
          <Message tone="bad">{problem}</Message>
          <Link className="btn primary" href={back.to}>
            {back.name}
          </Link>
        </>
      ) : (
        <p className="muted" role="status">
          One moment. This page moves on by itself.
        </p>
      )}
    </>
  );
}
