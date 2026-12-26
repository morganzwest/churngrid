'use client';
import { Button, Message } from '@churngrid/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ask, type Refused, useForm } from '../../../lib/ask.ts';

interface Me {
  name: string;
  email: string;
  token: string;
}
/** The second step itself arrives with T1.2. Until then this only shows who got this far. */
export function Screen() {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const { busy, message, run } = useForm(form);
  const [me, setMe] = useState<Me>();
  const [fault, setFault] = useState('');
  useEffect(() => {
    ask<Me>('/me').then(setMe, (e: Refused) =>
      e.problem.status === 401 ? router.replace('/sign-in') : setFault(e.message),
    );
  }, [router]);
  return (
    <>
      <div>
        <h1>Protect your account</h1>
        <p className="muted">
          {me ? `Your password was right, ${me.name}.` : 'One moment.'} The second step has not been built yet, so you
          cannot go further for now.
        </p>
      </div>
      {(fault || message) && <Message tone="bad">{fault || message}</Message>}
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await ask('/auth/sign-out', {}, me?.token);
            router.push('/sign-in');
          });
        }}
      >
        <Button type="submit" busy={busy} disabled={!me}>
          Sign out
        </Button>
      </form>
    </>
  );
}
