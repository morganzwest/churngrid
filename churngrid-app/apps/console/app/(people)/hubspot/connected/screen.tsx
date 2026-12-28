'use client';
import { Message, useToast } from '@churngrid/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ask, type Refused } from '../../../../lib/ask.ts';
import type { Me } from '../../../../lib/me.ts';

/** Where HubSpot sends somebody back to. It has one address for every workspace, and `state` says which this is. */
export function Screen() {
  const router = useRouter();
  const say = useToast();
  const [problem, setProblem] = useState('');
  const [back, setBack] = useState({ to: '/workspaces', name: 'Go to your workspaces' });
  const sent = useRef(false);
  useEffect(() => {
    // What HubSpot sent works once, and an effect may run twice
    if (sent.current) return;
    sent.current = true;
    const query = new URLSearchParams(location.search);
    const [code, state] = [query.get('code'), query.get('state') ?? ''];
    // It has no business in the history of the browser
    history.replaceState(null, '', location.pathname);
    const [, org, workspace] = /^(org_\w{26})\.(ws_\w{26})\./.exec(state) ?? [];
    if (!org) return setProblem('This page only works when HubSpot sends you here. Start from the HubSpot page.');
    const page = `/w/${workspace}/hubspot`;
    setBack({ to: page, name: 'Back to the HubSpot page' });
    if (!code) return setProblem('The app was not approved in HubSpot, so nothing has changed.');
    const finish = async () => {
      const { token } = await ask<Me>('/me');
      const path = `/organisations/${org}/workspaces/${workspace}/hubspot/connected`;
      return ask<{ account: string }>(path, { code, state }, token);
    };
    finish().then(
      ({ account }) => {
        say(`Connected to ${account}`);
        router.replace(page);
      },
      (e: Refused) => {
        if (e.problem.status !== 401) return setProblem(e.message);
        setProblem('You were signed out meanwhile, so nothing has changed. Sign in, and connect HubSpot again.');
        setBack({ to: '/sign-in', name: 'Sign in' });
      },
    );
  }, [router, say]);
  return (
    <>
      <h1>{problem ? 'This did not connect HubSpot' : 'Connecting HubSpot'}</h1>
      {problem ? (
        <Message tone="bad">{problem}</Message>
      ) : (
        <p className="muted" role="status">
          One moment. This page moves on by itself.
        </p>
      )}
      {problem && (
        <Link className="btn primary" href={back.to}>
          {back.name}
        </Link>
      )}
    </>
  );
}
