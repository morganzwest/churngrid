import { Button, Dialog, Field, Message, Progress, TextField, useToast } from '@churngrid/ui';
import { Download } from '@churngrid/ui/icons';
import { type ReactNode, useRef } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, save, useForm, valuesOf } from '../../../../lib/ask.ts';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import type { Stage } from '../../../../lib/models.tsx';
import { many } from '../../../../lib/sources.ts';

/** Asks for a code first where one is needed. Undefined when the person thinks better of it. */
export type Guard = <T>(work: () => Promise<T>) => Promise<T | undefined>;
export interface RequestPage {
  id: string;
  kind: 'export' | 'erasure';
  state: 'looking' | 'ready' | 'waiting' | 'done' | 'failed';
  working: boolean;
  /** Such as ERA-001, once somebody has confirmed it. */
  name: string | null;
  noun: string;
  record: string | null;
  found: Found | null;
  counts: { rows: number; versions: { goal: string; number: number }[] } | null;
  problem: string | null;
  person: string;
  at: string;
  progress: { percent: number; doing: string | null } | null;
}
interface Found {
  name: string | null;
  tables: { table: string; name: string; rows: number; all: number }[];
  scores: number;
  single: number;
  actions: number;
  later: number;
  batches: number;
  similar: { table: string; name: string; rows: number }[];
  versions: { goal: string; question: string; number: number; stage: Stage }[];
}
export interface PrivacyPage {
  working: boolean;
  rules: { singleDays: number; runMonths: number; copyMonths: number; trailMonths: number };
  questions: { id: string; name: string; noun: string }[];
  erasures: RequestPage[];
  versions: { goal: string; question: string; number: number; stage: Stage; by: string }[];
}

const all = new Intl.ListFormat('en-GB');
/** What there is, in words. Nothing is said about what there is none of. */
const some = (parts: [number, string, string?][]) =>
  all.format(parts.filter(([n]) => n > 0).map(([n, one, more]) => many(n, one, more)));

/** Looks for everything about one record, says what it is, and then gives a copy of it or erases it. */
export function Request(props: {
  id: string;
  kind: RequestPage['kind'];
  record: string;
  noun: string;
  guard: Guard;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const { id, kind, record, noun, guard, onClose, onConfirmed } = props;
  const at = `${useAt()}/privacy`;
  const { me } = useHere();
  const say = useToast();
  const { page, problem } = useLive<RequestPage>(`${at}/request?id=${encodeURIComponent(id)}`);
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const close = () => {
    // Nothing of a look stays behind. If this does not arrive, it goes with the next night
    ask(`${at}/close`, { id }, me.token).catch(() => undefined);
    onClose();
  };
  const erase = () =>
    run(async () => {
      const typed = valuesOf(form.current).typed ?? '';
      if (!(await guard(() => ask(`${at}/erase`, { id, typed }, me.token)))) return;
      say(`The ${noun} is being erased`);
      onClose();
      await onConfirmed();
    });
  const download = () =>
    run(async () => {
      await guard(() => save(`${at}/download`, { id }, me.token, 'everything-held.json'));
    });

  const found = page?.state === 'ready' ? page.found : null;
  const failed = problem || (page?.state === 'failed' ? page.problem : '');
  const who = found?.name && found.name !== record ? `${found.name}, ${record}` : record;
  const erasing = kind === 'erasure';
  return (
    <Dialog
      open
      onClose={busy ? undefined : close}
      title={erasing ? `Erase this ${noun}?` : `Everything held about this ${noun}`}
      about={erasing && found ? `${who}. This cannot be undone.` : who}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {erasing && !failed ? 'Cancel' : 'Close'}
          </Button>
          {found &&
            (erasing ? (
              <Button kind="danger" type="submit" form="erase-one" busy={busy}>
                Erase
              </Button>
            ) : (
              <Button kind="primary" icon={Download} busy={busy} onClick={download}>
                Download
              </Button>
            ))}
        </>
      }
    >
      <div className="stack">
        {failed && <Message tone="bad">{failed}</Message>}
        {message && <Message tone="bad">{message}</Message>}
        {!found && !failed && (
          <div aria-live="polite">
            <Progress percent={page?.progress?.percent ?? 0} label="How far the search is" />
            <p className="hint">
              Looks through every copy, score and version. This can take a few minutes when there are many copies.
            </p>
          </div>
        )}
        {found && (erasing ? <WhatGoes {...{ found, noun }} /> : <WhatIsHeld found={found} />)}
        {found && erasing && (
          <form
            id="erase-one"
            ref={form}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              erase();
            }}
          >
            <Field label={`Type ${record} to confirm`} error={faults.typed}>
              <TextField name="typed" autoCapitalize="none" autoComplete="off" spellCheck={false} />
            </Field>
          </form>
        )}
      </div>
    </Dialog>
  );
}

const rowsIn = ({ tables }: Found) => all.format(tables.map((t) => `${many(t.all, 'row')} in ${t.name}`));
const kept = (f: Found): ReactNode =>
  some([
    [f.scores, 'score'],
    [f.single, 'single score'],
    [f.actions, 'action'],
  ]);

function WhatIsHeld({ found }: { found: Found }) {
  return (
    <>
      <ul className="list">
        {found.tables.length > 0 && <li>{rowsIn(found)}, over all copies.</li>}
        {kept(found) && <li>{kept(found)}, with the reasons.</li>}
        {found.later > 0 && <li>What another system sent since the last copy.</li>}
        {found.versions.length > 0 && <li>Which versions learned from it.</li>}
      </ul>
      <p className="hint">
        One file in a format that people and programs can read (JSON). It holds personal data, so think about where you
        keep it. The copy here goes once you close this.
      </p>
    </>
  );
}

function WhatGoes({ found, noun }: { found: Found; noun: string }) {
  const learned = all.format(
    found.versions.map((v) => `version ${v.number}${v.stage === 'live' ? ', which is live' : ''}`),
  );
  return (
    <>
      {found.similar.length > 0 && (
        <Message tone="warn" title="Check these first.">
          {all.format(found.similar.slice(0, 3).map((s) => `“${s.name}” in ${s.table}`))}
          {found.similar.length > 3 && ` and ${many(found.similar.length - 3, 'more name', 'more names')}`} may be the
          same {noun}. Nobody has approved that, so those rows stay. Approve the names in the data map before you go on,
          if they are.
        </Message>
      )}
      <ul className="list">
        {found.tables.length > 0 && (
          <li>
            {rowsIn(found)} go from every copy. Delete them in your own system too. If they come with a later copy, they
            are left out.
          </li>
        )}
        {kept(found) && <li>{kept(found)} go.</li>}
        {found.later > 0 && <li>What another system sent since the last copy goes.</li>}
        {found.batches > 0 && (
          <li>
            {many(found.batches, 'file or batch', 'files or batches')} of the last week that it is in{' '}
            {found.batches === 1 ? 'goes' : 'go'} whole.
          </li>
        )}
        <li>
          {found.versions.length === 0
            ? 'No version learned from it.'
            : `Learned from it: ${learned}. A version keeps patterns and not rows, but it still has to be replaced within 30 days. After that it cannot be put live.`}
        </li>
        <li>The audit trail keeps the ID, which points to nobody any more.</li>
      </ul>
      <p className="hint">
        Nothing else runs in this workspace while it is being erased, which can take a few minutes. Nobody can stop it
        once it has begun.
      </p>
    </>
  );
}
