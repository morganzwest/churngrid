'use client';
import { Button, Code, Field, Message, TextArea, TextField } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAt, wait } from './add-file.tsx';
import { ask, goTo, useForm, valuesOf } from './ask.ts';
import { useHere } from './inside.tsx';
import type { ConnectionState, Known } from './sources.ts';

const PORT = 5432;
const READER = `create role churngrid_reader login password 'a long one of your own';
grant usage on schema public to churngrid_reader;
grant select on all tables in schema public to churngrid_reader;`;

/** A sign-in on its way in: tried, looked at, and forgotten again if nobody uses it. */
export function useDatabase() {
  const { me } = useHere();
  const at = useAt();
  const [connection, setConnection] = useState<ConnectionState>();
  const going = useRef<AbortController>(undefined);
  /** The sign-in that nobody has used yet. */
  const open = useRef('');
  /** What was tried is deleted, unless a source uses it now. */
  const drop = useCallback(
    (used = false) => {
      going.current?.abort();
      const id = open.current;
      open.current = '';
      setConnection(undefined);
      // It would go by itself within a day. This is only sooner
      if (id && !used) ask(`${at}/connections/drop`, { id }, me.token).catch(() => {});
    },
    [at, me.token],
  );
  const test = async (form: Record<string, string>) => {
    drop();
    const mine = new AbortController();
    going.current = mine;
    const { host = '', port = '', database = '', user = '', password = '', authority = '' } = form;
    const given = { kind: 'postgres', host, port: Number(port) || 0, database, user, password, authority };
    const { id } = await ask<{ id: string }>(`${at}/connections`, given, me.token);
    // Closed before the answer came. Its password does not stay for the rest of the day
    if (mine.signal.aborted) return void ask(`${at}/connections/drop`, { id }, me.token).catch(() => {});
    open.current = id;
    for (;;) {
      const state = await ask<ConnectionState>(`${at}/connections/one?id=${id}`);
      if (mine.signal.aborted) return;
      if (state.status !== 'testing') return setConnection(state);
      await wait(500, mine.signal);
      if (mine.signal.aborted) return;
    }
  };
  useEffect(() => () => going.current?.abort(), []);
  return { connection, test, drop };
}

/** Where a database is and how to sign in to it. A password is never shown again, so it is always entered (FR-34). */
export function DatabaseForm(props: {
  database: ReturnType<typeof useDatabase>;
  /** The source that gets another sign-in. */
  source?: string;
  /** What came after the test, if that did not work either. */
  after?: { field: string; message: string } | undefined;
}) {
  const at = useAt();
  const { source } = props;
  const { connection, test } = props.database;
  const [about, setAbout] = useState<{ addresses: string[]; now: Known | null }>();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const { problem } = connection ?? {};
  // Beside its field, because on a phone anything above the form is out of sight
  const failed = problem
    ? { field: problem.field, message: `${problem.refusal.title}. ${problem.refusal.text}` }
    : props.after;
  const fault = (name: string) => faults[name] ?? (!busy && failed?.field === name ? failed.message : undefined);
  const own = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    ask<{ addresses: string[]; now: Known | null }>(
      `${at}/connections${source ? `?source=${encodeURIComponent(source)}` : ''}`,
    ).then(setAbout, () => setAbout({ addresses: [], now: null }));
  }, [at, source]);
  const field = faults.authority ? 'authority' : failed?.field;
  useEffect(() => {
    if (!field || busy) return;
    if (field === 'authority' && own.current) own.current.open = true;
    goTo(form.current?.elements.namedItem(field) as HTMLElement | null);
  }, [field, busy]);
  // The form is filled in from what the source uses now, so it waits for that
  if (source && !about) return null;
  const now = about?.now;
  return (
    <form
      ref={form}
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        run(() => test(valuesOf(form.current)));
      }}
    >
      {message && <Message tone="bad">{message}</Message>}
      <div className="fields pairs">
        <Field label="Host" error={fault('host')}>
          <TextField name="host" defaultValue={now?.host ?? ''} maxLength={300} spellCheck={false} data-first />
        </Field>
        <Field label="Port" error={fault('port')}>
          <TextField name="port" defaultValue={String(now?.port ?? PORT)} inputMode="numeric" maxLength={5} />
        </Field>
        <Field label="Database" error={fault('database')}>
          <TextField name="database" defaultValue={now?.database ?? ''} spellCheck={false} />
        </Field>
        <Field label="User" error={fault('user')}>
          <TextField name="user" defaultValue={now?.user ?? ''} spellCheck={false} />
        </Field>
        <Field
          wide
          label="Password"
          error={fault('password')}
          hint="Encrypted before it is stored, and never shown again."
        >
          <TextField name="password" type="password" autoComplete="new-password" maxLength={1000} />
        </Field>
      </div>
      {about && about.addresses.length > 0 && (
        <Message tone="info">
          If the database has a firewall, let ChurnGrid in from {about.addresses.join(' and ')}.
        </Message>
      )}
      <details className="more">
        <summary>Make a sign-in that can only read</summary>
        <p className="muted small">
          Run this in your database, as its owner. ChurnGrid never writes there, and a sign-in like this makes sure of
          it.
        </p>
        <Code language="sql">{READER}</Code>
      </details>
      <details className="more" ref={own}>
        <summary>The database has a certificate authority of its own</summary>
        <Field
          label="Certificate of the authority"
          error={fault('authority')}
          hint="Amazon RDS and some others have one, and offer it as a PEM file. Leave this empty otherwise."
        >
          <TextArea
            name="authority"
            defaultValue={now?.authority ?? ''}
            rows={5}
            maxLength={20_000}
            spellCheck={false}
            placeholder="-----BEGIN CERTIFICATE-----"
          />
        </Field>
      </details>
      <div className="row">
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Testing' : source ? 'Test and use it' : 'Test and list tables'}
        </Button>
        <span className="muted small" role="status">
          {busy && 'Signing in and looking at the tables. This can take a minute.'}
        </span>
      </div>
    </form>
  );
}
