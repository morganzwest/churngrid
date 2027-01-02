'use client';
import { can, type DatabaseKind, type FileChoices, PORTS, type SignInKind } from '@churngrid/contract';
import { Button, Code, Empty, Field, KeyValues, Message, TextArea, TextField } from '@churngrid/ui';
import { Flow } from '@churngrid/ui/icons';
import Link from 'next/link';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useAt, wait } from './add-file.tsx';
import { ask, goTo, Refused, useForm, valuesOf } from './ask.ts';
import { Moment } from './frame.tsx';
import { useHere } from './inside.tsx';
import type { AboutSignIn, ConnectionState } from './sources.ts';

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
alter role db_datareader add member churngrid_reader;
-- Lets ChurnGrid see whether a security policy hides rows. It covers the whole database, so this login can then also
-- see how every table, view and procedure in it is defined
grant view definition to churngrid_reader;`,
};

/** A sign-in on its way in: tried, looked at, and forgotten again if nobody uses it. */
export function useDatabase() {
  const { me } = useHere();
  const at = useAt();
  const [connection, setConnection] = useState<ConnectionState>();
  const [looking, setLooking] = useState(false);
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
      setLooking(false);
      // It would go by itself within a day. This is only sooner
      if (id && !used) ask(`${at}/connections/drop`, { id }, me.token).catch(() => {});
    },
    [at, me.token],
  );
  /** What came of it, or nothing when somebody has gone on meanwhile. */
  const settled = useCallback(
    async (id: string, mine: AbortController) => {
      for (;;) {
        const state = await ask<ConnectionState>(`${at}/connections/one?id=${id}`);
        if (mine.signal.aborted) return;
        if (state.status !== 'testing') return state;
        await wait(500, mine.signal);
        if (mine.signal.aborted) return;
      }
    },
    [at],
  );
  const follow = useCallback(
    async (id: string, mine: AbortController) => {
      open.current = id;
      const state = await settled(id, mine);
      if (state) setConnection(state);
    },
    [settled],
  );
  const begin = async (path: string, given: object) => {
    drop();
    const mine = new AbortController();
    going.current = mine;
    const { id } = await ask<{ id: string }>(`${at}/${path}`, given, me.token);
    // Closed before the answer came. Its password does not stay for the rest of the day
    if (mine.signal.aborted) return void ask(`${at}/connections/drop`, { id }, me.token).catch(() => {});
    await follow(id, mine);
  };
  const test = (kind: SignInKind, form: Record<string, string>) => {
    const { host = '', port = '', database = '', user = '', password = '', authority = '' } = form;
    const { region, folder } = form;
    const given = { kind, host, port: Number(port) || 0, database, user, password, authority, region, folder };
    return begin('connections', given);
  };
  const link = (given: string) => begin('connections/link', { link: given });
  /** Reads a sheet or a link once more, with what somebody corrected in the preview. */
  const again = async (choices: FileChoices) => {
    going.current?.abort();
    const mine = new AbortController();
    going.current = mine;
    await ask(`${at}/connections/again`, { id: open.current, choices }, me.token);
    const state = await settled(open.current, mine);
    // The tables are as they were, and so is whatever was ticked in them
    if (state?.problem)
      throw new Refused({
        status: 422,
        detail: `That did not work. ${state.problem.refusal.title}. Nothing was changed. Check it and try again.`,
      });
    if (state) setConnection(state);
  };
  /** Goes on with one that somebody approved over there. */
  const resume = useCallback(
    async (id: string) => {
      // React may run an effect twice, and this one is not to be dropped
      if (open.current === id) going.current?.abort();
      else drop();
      open.current = id;
      const mine = new AbortController();
      going.current = mine;
      setLooking(true);
      try {
        await follow(id, mine);
      } finally {
        if (!mine.signal.aborted) setLooking(false);
      }
    },
    [drop, follow],
  );
  useEffect(() => () => going.current?.abort(), []);
  /** There is one that works, or is being looked at, and would have to be made again. */
  const held = looking || connection?.status === 'ready';
  return { connection, looking, held, test, link, again, resume, drop };
}

/** Where a database is and how to sign in to it. A password is never shown again, so it is always entered (FR-34). */
export function DatabaseForm(props: {
  kind: SignInKind;
  database: ReturnType<typeof useDatabase>;
  /** The source that gets another sign-in. */
  source?: string;
  /** What came after the test, if that did not work either. */
  after?: { field: string; message: string } | undefined;
}) {
  const at = useAt();
  const { kind, source } = props;
  const { connection, test } = props.database;
  const [about, setAbout] = useState<AboutSignIn>();
  const [lost, setLost] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const { problem } = connection ?? {};
  // Beside its field, because on a phone anything above the form is out of sight
  const failed = problem
    ? { field: problem.field, message: `${problem.refusal.title}. ${problem.refusal.text}` }
    : props.after;
  const fault = (name: string) => faults[name] ?? (!busy && failed?.field === name ? failed.message : undefined);
  const own = useRef<HTMLDetailsElement>(null);
  const load = useCallback(() => {
    setLost(undefined);
    setAbout(undefined);
    ask<AboutSignIn>(`${at}/connections${source ? `?source=${encodeURIComponent(source)}` : ''}`).then(
      setAbout,
      (e) => {
        setAbout({ addresses: [], trust: null, hubspot: { app: false, connected: null }, now: null, apps: [] });
        setLost((e as Error).message);
      },
    );
  }, [at, source]);
  useEffect(load, [load]);
  const field = faults.authority ? 'authority' : failed?.field;
  useEffect(() => {
    if (!field || busy) return;
    if (field === 'authority' && own.current) own.current.open = true;
    goTo(form.current?.elements.namedItem(field) as HTMLElement | null);
  }, [field, busy]);
  // The form is filled in from what the source uses now, and what it asks for may depend on this installation
  if ((source || kind === 's3' || kind === 'hubspot') && !about) return <Moment />;
  if (kind === 'hubspot' && lost)
    return (
      <Message
        tone="bad"
        actions={
          <Button small onClick={load}>
            Try again
          </Button>
        }
      >
        {lost}
      </Message>
    );
  if (kind === 'hubspot' && !about?.hubspot.connected) return <NoHubSpot app={about?.hubspot.app ?? false} />;
  const now = about?.now;
  const part = { now, fault, about, own };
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
      {kind === 's3' ? (
        <BucketFields {...part} />
      ) : kind === 'hubspot' ? (
        <Account {...part} />
      ) : (
        <DatabaseFields {...part} kind={kind} />
      )}
      <div className="row">
        <Button kind="primary" type="submit" busy={busy}>
          {kind === 'hubspot'
            ? busy
              ? 'Listing tables'
              : 'List tables'
            : busy
              ? 'Testing'
              : source
                ? 'Test and use it'
                : 'Test and list tables'}
        </Button>
        <span className="muted small" role="status">
          {busy &&
            `${kind === 'hubspot' ? 'Reading' : 'Signing in and looking at'} the ${kind === 's3' ? 'files' : 'tables'}. This can take a minute.`}
        </span>
      </div>
    </form>
  );
}

interface Part {
  now: AboutSignIn['now'] | undefined;
  about: AboutSignIn | undefined;
  /** What is wrong with a field. */
  fault: (name: string) => string | undefined;
  /** What holds the certificate, to open it when something is wrong there. */
  own: RefObject<HTMLDetailsElement | null>;
}
const Authority = ({ now, fault, own, whose }: Omit<Part, 'about'> & { whose: string }) => (
  <details className="more" ref={own}>
    <summary>{whose} has a certificate authority of its own</summary>
    <Field
      label="Certificate of the authority"
      error={fault('authority')}
      hint="Some have one, such as Amazon RDS, and offer it as a PEM file. Leave this empty otherwise."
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
);
const Firewall = ({ about, when = 'it has a firewall' }: Pick<Part, 'about'> & { when?: string }) =>
  about &&
  about.addresses.length > 0 && (
    <Message tone="info">
      If {when}, let ChurnGrid in from {about.addresses.join(' and ')}.
    </Message>
  );

/** Nothing is filled in for HubSpot, because the workspace is connected to it already. */
function Account({ about, fault }: Part) {
  const failed = fault('host');
  const { account = '', portal = 0 } = about?.hubspot.connected ?? {};
  return (
    <>
      {failed && (
        <Message tone="bad" actions={<OpenHubSpot small />}>
          {failed}
        </Message>
      )}
      <KeyValues
        items={[
          ['Account', `${account} (account ${portal})`],
          [
            'Reads',
            'Companies, contacts, deals and tickets. Contacts say which company they belong to. Deals and tickets say which company and which contact.',
          ],
          [
            'Column names',
            'HubSpot’s internal names, such as annualrevenue. HubSpot shows them in the settings of each property.',
          ],
          [
            'Leaves out',
            'Hidden properties, HubSpot’s own that are empty, and the answers that ChurnGrid saved there.',
          ],
        ]}
      />
    </>
  );
}
export function OpenHubSpot({ small, kind = '' }: { small?: boolean; kind?: 'primary' | '' }) {
  const { workspace } = useHere();
  return (
    <Link className={`btn ${kind} ${small ? 'sm' : ''}`} href={`/w/${workspace.id}/hubspot`}>
      Open HubSpot
    </Link>
  );
}
function NoHubSpot({ app }: { app: boolean }) {
  const { organisation } = useHere();
  if (!app)
    return (
      <Empty icon={Flow} title="HubSpot is not set up here">
        Whoever runs ChurnGrid for you has to make its app at HubSpot first.
      </Empty>
    );
  const may = can(organisation.role, 'keys');
  return (
    <Empty
      icon={Flow}
      title="This workspace is not connected to HubSpot"
      actions={may && <OpenHubSpot kind="primary" />}
    >
      {may
        ? 'Connect it on its own page. You approve ChurnGrid in HubSpot, so there is no key to copy. Then go to Sources, and add HubSpot again.'
        : 'An Owner or Admin has to connect it first, on the HubSpot page. Ask one of them, and then add this source again.'}
    </Empty>
  );
}

function DatabaseFields({ kind, now, about, fault, own }: Part & { kind: DatabaseKind }) {
  return (
    <>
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
      <Firewall about={about} />
      <details className="more">
        <summary>Make a sign-in that can only read</summary>
        <p className="muted small">
          Put in a long password of your own{kind === 'mysql' && ' and the name of your database'}, then run this as an
          administrator of the server. ChurnGrid never writes there, and a sign-in like this makes sure of it.
          {kind === 'postgres' &&
            ' Where tables have row-level security, the role also needs a policy that shows it every row, or BYPASSRLS. Otherwise it sees only a part of them.'}
          {kind === 'sqlserver' &&
            ' The server has to allow SQL Server authentication, and not only Windows or Microsoft Entra ID. Its passwords need capitals, small letters and figures. If the database allows snapshot isolation, a copy holds every row as it was at one moment. Otherwise a row that changes while it is read can be missed until the next copy. A security policy can hide rows from any sign-in, and ChurnGrid cannot always tell. If the database has one, ask for its function to let this sign-in see every row.'}
        </p>
        <Code language="sql">{READERS[kind](about?.addresses ?? [])}</Code>
      </details>
      <Authority now={now} fault={fault} own={own} whose="The database" />
    </>
  );
}

/** Files in a bucket. The names of the fields are those of a database, because the rest works in the same way. */
function BucketFields({ now, about, fault, own }: Part) {
  const [bucket, setBucket] = useState(now?.database ?? '');
  const [folder, setFolder] = useState(now?.folder ?? '');
  const [endpoint, setEndpoint] = useState(now?.host ? `${now.host}${now.port === 443 ? '' : `:${now.port}`}` : '');
  const how = useRef<HTMLDetailsElement>(null);
  const wrong = Boolean(fault('user'));
  useEffect(() => {
    if (wrong && how.current) how.current.open = true;
  }, [wrong]);
  // At Amazon there is no need for a key that somebody could steal
  const trust = endpoint.trim() ? null : about?.trust;
  const path = folder.trim().replace(/^\/+|\/+$/g, '');
  const files = `arn:aws:s3:::${bucket.trim() || 'your-bucket'}`;
  const may = json({
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: 's3:ListBucket', Resource: files },
      { Effect: 'Allow', Action: 's3:GetObject', Resource: `${files}/${path && `${path}/`}*` },
    ],
  });
  return (
    <>
      <p className="muted">
        Each file in the folder becomes a table. So does each folder in it, with all of its files one below another: put
        files that belong together, such as one for every month, in a folder of their own. If you export the whole list
        each time, keep it in one file under one name. The files are CSV, TSV, JSON, Parquet or XLSX.
      </p>
      <div className="fields pairs">
        <Field label="Bucket" error={fault('database')}>
          <TextField
            name="database"
            value={bucket}
            onChange={setBucket}
            spellCheck={false}
            autoCapitalize="none"
            data-first
          />
        </Field>
        <Field label="Folder" error={fault('folder')} hint="Leave this empty for the whole bucket.">
          <TextField
            name="folder"
            value={folder}
            onChange={setFolder}
            maxLength={500}
            spellCheck={false}
            autoCapitalize="none"
          />
        </Field>
        <Field
          label="Region"
          error={fault('region')}
          hint="Such as eu-west-2. At R2 it is auto, and at MinIO us-east-1 unless somebody changed it."
        >
          <TextField
            name="region"
            defaultValue={now?.region ?? ''}
            maxLength={40}
            spellCheck={false}
            autoCapitalize="none"
          />
        </Field>
        <Field label="Address of the service" error={fault('host')} hint="Only for R2, MinIO and similar.">
          <TextField
            name="host"
            value={endpoint}
            onChange={setEndpoint}
            maxLength={300}
            spellCheck={false}
            autoCapitalize="none"
            placeholder="https://"
          />
        </Field>
        {trust ? (
          <Field
            wide
            label="Read-only role"
            error={fault('user')}
            hint="Its ARN. Whoever looks after Amazon for you can make one with the steps below. ChurnGrid borrows it for an hour at a time, so there is no key to keep."
          >
            <TextField
              name="user"
              defaultValue={now?.user ?? ''}
              maxLength={600}
              spellCheck={false}
              autoCapitalize="none"
              placeholder="arn:aws:iam::"
            />
          </Field>
        ) : (
          <>
            <Field label="Access key ID" error={fault('user')}>
              <TextField name="user" defaultValue={now?.user ?? ''} spellCheck={false} autoCapitalize="none" />
            </Field>
            <Field
              label="Secret access key"
              error={fault('password')}
              hint="Encrypted before it is stored, and never shown again."
            >
              <TextField name="password" type="password" autoComplete="new-password" maxLength={1000} />
            </Field>
          </>
        )}
      </div>
      <Firewall about={about} when="the bucket is open to some addresses only" />
      {trust ? (
        <details className="more" ref={how}>
          <summary>Make a role that can only read</summary>
          <p className="muted small">
            In your account at Amazon, make a role with this trust policy. The external ID belongs to your organisation.
            It keeps anybody else from having ChurnGrid read your files.
          </p>
          <Code language="json">
            {json({
              Version: '2012-10-17',
              Statement: [
                {
                  Effect: 'Allow',
                  Principal: { AWS: trust.arn },
                  Action: 'sts:AssumeRole',
                  Condition: { StringEquals: { 'sts:ExternalId': trust.externalId } },
                },
              ],
            })}
          </Code>
          <p className="muted small">Then let it list the bucket and read its files, and nothing else.</p>
          <Code language="json">{may}</Code>
          <p className="muted small">{KMS}</p>
        </details>
      ) : (
        <details className="more" ref={how}>
          <summary>Make a key that can only read</summary>
          <p className="muted small">
            ChurnGrid never writes there, but it cannot check what a key may do. Make one for ChurnGrid alone that can
            list this bucket and read its files. At Amazon and MinIO this is the policy for it. At R2, choose “Object
            Read only” and this bucket alone.
          </p>
          <Code language="json">{may}</Code>
          <p className="muted small">{KMS}</p>
        </details>
      )}
      {!trust && <Authority now={now} fault={fault} own={own} whose="The service" />}
    </>
  );
}
const KMS = 'If the files are encrypted with a key of your own in Amazon KMS, allow kms:Decrypt for that key as well.';
const json = (value: object) => JSON.stringify(value, null, 2);
