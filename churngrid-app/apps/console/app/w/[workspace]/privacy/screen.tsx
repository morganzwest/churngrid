'use client';
import { can, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Empty, Field, Head, Message, Progress, Table, TextField, useToast } from '@churngrid/ui';
import { CircleAlert, Lock, Shield } from '@churngrid/ui/icons';
import Link from 'next/link';
import { Suspense, useRef } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { useAgain } from '../../../../lib/again.tsx';
import { ask, type Refused, useForm, valuesOf } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { number } from '../../../../lib/sources.ts';
import { ago, day } from '../../../../lib/time.ts';
import { AboutOne } from './about-one.tsx';
import type { Guard, PrivacyPage, RequestPage } from './request.tsx';

export function Screen() {
  const { organisation } = useHere();
  return (
    <>
      <Head title="Privacy">
        How long things are kept, everything that is held about somebody, and erasing them when they ask.
      </Head>
      {can(organisation.role, 'privacy') ? (
        <Suspense fallback={<Moment />}>
          <Page />
        </Suspense>
      ) : (
        <Card>
          <Empty icon={Lock} title="Ask an Owner or an Admin">
            {whoCan('privacy')} Tell them who it is about and what was asked for.
          </Empty>
        </Card>
      )}
    </>
  );
}

function Page() {
  const { me } = useHere();
  const at = `${useAt()}/privacy`;
  const { page, problem, doing } = useLive<PrivacyPage>(at);
  const { guard, dialog } = useAgain(me);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const read = () => doing('read');
  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      <Replace page={page} />
      <AboutOne {...{ page, guard }} onConfirmed={read} />
      <Erased {...{ page, guard, read }} />
      {/* Begins again with what was saved, and not at each look at the page */}
      <Kept key={JSON.stringify(page.rules)} {...{ page, guard, read }} />
      {dialog}
    </>
  );
}

/** A version that learned from somebody who was erased, and still scores (FR-154). */
function Replace({ page: { versions } }: { page: PrivacyPage }) {
  const { workspace } = useHere();
  return versions
    .filter((v) => v.stage === 'live')
    .map((v) => (
      <Message
        key={`${v.goal} ${v.number}`}
        tone={Date.parse(v.by) < Date.now() ? 'bad' : 'warn'}
        title={`Version ${v.number} has to be replaced by ${day(v.by)}.`}
        actions={
          <Link className="btn sm" href={`/w/${workspace.id}/train`}>
            Train a new version
          </Link>
        }
      >
        It learned from a record that was erased, among all the others. Train a new version and put it live instead.
      </Message>
    ));
}

type Doing = { page: PrivacyPage; guard: Guard; read: () => Promise<void> };
function Erased({ page, guard, read }: Doing) {
  const at = useAt();
  const say = useToast();
  const { me } = useHere();
  const again = async (id: string) => {
    try {
      await guard(() => ask(`${at}/privacy/again`, { id }, me.token));
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
    await read();
  };
  const how = (r: RequestPage) => {
    if (r.state === 'failed')
      return (
        <>
          <Badge tone="bad" icon={CircleAlert}>
            Did not finish
          </Badge>
          <div className="small wrap">{r.problem}</div>
        </>
      );
    if (r.counts) return number(r.counts.rows);
    return (
      <>
        <Progress percent={r.progress?.percent ?? 0} label={`${r.name}, how far it is`} />
        <div className="muted small">{r.progress?.doing ?? 'Waits for its turn'}</div>
      </>
    );
  };
  return (
    <Card title="Erased" about="What was removed, and which versions had learned from it." flush>
      {page.erasures.length === 0 ? (
        <Empty icon={Shield} title="Nothing has been erased">
          Each request is listed here once it is done, without saying who it was about.
        </Empty>
      ) : (
        <Table<RequestPage>
          label="Erased records"
          rows={page.erasures}
          rowKey={(r) => r.id}
          columns={[
            {
              title: 'Request',
              cell: (r) => (
                <>
                  <span className="mono">{r.name}</span>
                  {/* Only until it is done */}
                  {r.record && <div className="muted small wrap">{r.record}</div>}
                </>
              ),
            },
            {
              title: 'Asked for',
              cell: (r) => (
                <>
                  {ago(r.at)}
                  <div className="muted small">{r.person}</div>
                </>
              ),
            },
            { title: 'Rows removed', cell: how },
            {
              title: 'Versions to replace',
              cell: (r) => {
                if (!r.counts) return '';
                const its = page.versions.filter((v) =>
                  r.counts?.versions.some((c) => c.goal === v.goal && c.number === v.number),
                );
                if (its.length === 0) return 'None';
                return its.map((v) => (
                  <div key={`${v.goal} ${v.number}`}>
                    Version {v.number}
                    <span className="muted small"> by {day(v.by)}</span>
                  </div>
                ));
              },
            },
            {
              title: 'Change',
              actions: true,
              cell: (r) =>
                r.state === 'failed' && (
                  <Button small onClick={() => again(r.id)}>
                    Try again<span className="sr"> with {r.name}</span>
                  </Button>
                ),
            },
          ]}
        />
      )}
    </Card>
  );
}

const TIMES = [
  { name: 'singleDays', label: 'Single scores, in days' },
  {
    name: 'runMonths',
    label: 'Scoring runs, in months',
    hint: 'After 30 days only the last run of each day stays. The newest run always stays.',
  },
  {
    name: 'copyMonths',
    label: 'Copies of your data, in months',
    hint: 'The newest copy always stays, and so does one behind a live version until that is replaced.',
  },
  { name: 'trailMonths', label: 'Audit trail, in months' },
] as const;

function Kept({ page: { rules }, guard, read }: Doing) {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const save = async () => {
    const values = valuesOf(form.current);
    // A form says '' for a box that is empty, which is not a number of days
    const sent = Object.fromEntries(TIMES.map(({ name }) => [name, Number(values[name]?.trim() || 0)]));
    if (!(await guard(() => ask(`${at}/privacy/keep`, sent, me.token)))) return;
    say('Saved. It applies from the coming night');
    await read();
  };
  return (
    <Card
      title="How long things are kept"
      about="Every night, what is older than this is deleted for good. Uploaded files always go after a day, and answers to HubSpot after four."
    >
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(save);
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <div className="fields">
          {TIMES.map(({ name, label, ...more }) => (
            <Field key={name} label={label} error={faults[name]} hint={'hint' in more ? more.hint : undefined}>
              <TextField name={name} inputMode="numeric" defaultValue={String(rules[name])} />
            </Field>
          ))}
        </div>
        <div className="row">
          <Button type="submit" busy={busy} why={can(organisation.role, 'config') ? undefined : whoCan('config')}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}
