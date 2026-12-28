'use client';
import { type DatabaseKind, PORTS } from '@churngrid/contract';
import { Button, Code, Field, Message, TextArea, TextField } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAt, wait } from './add-file.tsx';
import { ask, goTo, useForm, valuesOf } from './ask.ts';
import { useHere } from './inside.tsx';
import type { ConnectionState, Known } from './sources.ts';

/** What makes a sign-in that can only read. No password is suggested, so it does not run until somebody puts one in. */
const READERS: Record<DatabaseKind, (from: string[]) => string> = {
  postgres: () => `create role churngrid_reader login password <your own, in quotes>;
grant usage on schema public to churngrid_reader;
grant select on all tables in schema public to churngrid_reader;`,
  mysql: (from) =>
    (from.length ? from : ['%'])
      .map(
        (address) => `create user 'churngrid_reader'@'${address}' identified by <your own, in quotes> require ssl;
grant select on \`your_database\`.* to 'churngrid_reader'@'${address}';`,
      )
      .join('\n'),
  sqlserver: () => `-- In the database called master, and by itself
create login churngrid_reader with password = <your own, in quotes>;

-- Then in the database that ChurnGrid reads
create user churngrid_reader for login churngrid_reader;
alter role db_datareader add member churngrid_reader;`,
};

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
  const test = async (kind: DatabaseKind, form: Record<string, string>) => {
    drop();
    const mine = new AbortController();
    going.current = mine;
    const { host = '', port = '', database = '', user = '', password = '', authority = '' } = form;
    const given = { kind, host, port: Number(port) || 0, database, user, password, authority };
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
  kind: DatabaseKind;
  database: ReturnType<typeof useDatabase>;
  /** The source that gets another sign-in. */
  source?: string;
  /** What came after the test, if that did not work either. */
  after?: { field: string; message: string } | undefined;
}) {
  const at = useAt();
  const { kind, source } = props;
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
        run(() => test(kind, valuesOf(form.current)));
      }}
    >
      {message && <Message tone="bad">{message}</Message>}
      <div className="fields pairs">
        <Field label="Host" error={fault('host')}>
          <TextField
            name="host"
            defaultValue={now?.host ?? ''}
            maxLength={300}
            spellCheck={false}
            autoCapitalize="none"
            data-first
          />
        </Field>
        <Field label="Port" error={fault('port')}>
          <TextField name="port" defaultValue={String(now?.port ?? PORTS[kind])} inputMode="numeric" maxLength={5} />
        </Field>
        <Field label="Database" error={fault('database')}>
          <TextField name="database" defaultValue={now?.database ?? ''} spellCheck={false} autoCapitalize="none" />
        </Field>
        <Field label="User" error={fault('user')}>
          <TextField name="user" defaultValue={now?.user ?? ''} spellCheck={false} autoCapitalize="none" />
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
          Put in a long password of your own{kind === 'mysql' && ' and the name of your database'}, then run this as an
          administrator of the server. ChurnGrid never writes there, and a sign-in like this makes sure of it.
          {kind === 'sqlserver' &&
            ' The server has to allow SQL Server authentication, and not only Windows or Microsoft Entra ID. Its passwords need capitals, small letters and figures. If the database allows snapshot isolation, a copy holds every row as it was at one moment. Otherwise a row that changes while it is read can be missed until the next copy.'}
        </p>
        <Code language="sql">{READERS[kind](about?.addresses ?? [])}</Code>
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
