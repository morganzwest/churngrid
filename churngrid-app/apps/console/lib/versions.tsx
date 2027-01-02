'use client';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Dropdown,
  Field,
  KeyValues,
  LinkButton,
  Message,
  Table,
  TextField,
} from '@churngrid/ui';
import { CircleCheck, Undo } from '@churngrid/ui/icons';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, type Refused, useForm, valuesOf } from './ask.ts';
import { Moment } from './frame.tsx';
import type { Difference, Version, VersionPage } from './map.ts';
import { moment } from './time.ts';

const SHOWN = 5;
const said = (value: string | null) => value ?? 'Not mapped';

/** A small table of what is different, for two versions or for a draft. */
export function Differences({ rows, before, after }: { rows: Difference[]; before: string; after: string }) {
  return (
    <Table<Difference>
      label="What is different"
      dense
      rows={rows}
      rowKey={(d) => d.setting}
      columns={[
        { title: 'Setting', cell: (d) => <strong className="wrap">{d.setting}</strong> },
        { title: before, wide: true, cell: (d) => <span className="wrap">{said(d.before)}</span> },
        { title: after, wide: true, cell: (d) => <span className="wrap">{said(d.after)}</span> },
      ]}
    />
  );
}

/** Every saved version, newest first. `path` is where the API keeps them, and `latest` makes it look again. */
export function Versions(props: {
  path: string;
  /** Where several kinds are kept at one address. */
  kind?: string;
  goal: string;
  title: string;
  latest: number;
  why: string | undefined;
  /** A draft is open, and would be lost. */
  draft: boolean;
  /** What else restoring this one does. */
  warning?: (version: VersionPage) => string | undefined;
  restore: (number: number) => Promise<void>;
}) {
  const at = useAt();
  const { path, kind, goal, latest } = props;
  const [versions, setVersions] = useState<Version[]>();
  const [problem, setProblem] = useState('');
  // A link from the history opens one of them
  const asked = useSearchParams();
  const [open, setOpen] = useState(
    asked.has('version') && (!kind || asked.get('kind') === kind) ? Number(asked.get('version')) : undefined,
  );
  const [all, setAll] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: there is one more after each save
  useEffect(() => {
    ask<{ versions: Version[] }>(`${at}/${path}/versions?${new URLSearchParams({ goal, ...(kind && { kind }) })}`).then(
      (a) => setVersions(a.versions),
      (e: Refused) => setProblem(e.message),
    );
  }, [at, path, kind, goal, latest]);
  const shown = all ? versions : versions?.slice(0, SHOWN);
  return (
    <Card title="Versions" about="Nothing is overwritten. Open one to compare it with another, or to restore it." flush>
      {problem && <Message tone="bad">{problem}</Message>}
      <ul className="list">
        {shown?.map((v, i) => (
          <li key={v.number}>
            <strong>v{v.number}</strong>
            <div className="grow">
              <LinkButton onClick={() => setOpen(v.number)}>
                <span className="sr">v{v.number}: </span>
                {v.note}
              </LinkButton>
              <div className="muted small">
                {moment(v.at)}, {v.person}
              </div>
            </div>
            {i === 0 && (
              <Badge tone="ok" icon={CircleCheck}>
                In use
              </Badge>
            )}
          </li>
        ))}
      </ul>
      {versions && versions.length > SHOWN && !all && (
        <div className="row inset">
          <Button small onClick={() => setAll(true)}>
            All {versions.length} versions
          </Button>
        </div>
      )}
      {open !== undefined && versions && (
        <One {...props} key={open} number={open} versions={versions} onClose={() => setOpen(undefined)} />
      )}
    </Card>
  );
}

function One(props: Parameters<typeof Versions>[0] & { number: number; versions: Version[]; onClose: () => void }) {
  const { path, kind, goal, title, number, versions, why, draft, onClose } = props;
  const at = useAt();
  const others = versions.filter((v) => v.number !== number);
  const [against, setAgainst] = useState((others.find((v) => v.number < number) ?? others[0])?.number);
  const [found, setFound] = useState<{ against: number | undefined; version: VersionPage }>();
  const { busy, message, run } = useForm(useRef(null));
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let gone = false;
    ask<VersionPage>(
      `${at}/${path}/versions/one?${new URLSearchParams({ goal, ...(kind && { kind }), number: String(number), ...(against ? { against: String(against) } : {}) })}`,
    ).then(
      (version) => !gone && setFound({ against, version }),
      (e: Refused) => !gone && setProblem(e.message),
    );
    return () => {
      gone = true;
    };
  }, [at, path, kind, goal, number, against]);
  const version = found?.version;
  const inUse = versions[0]?.number === number;
  return (
    <Dialog
      open
      onlyShows
      onClose={onClose}
      wide
      title={`${title} v${number}`}
      about={version && `${version.note.replace(/[.\s]+$/, '')}. ${moment(version.at)}, ${version.person}.`}
      footer={
        <>
          {inUse ? (
            <span className="grow muted small">This is the version in use.</span>
          ) : (
            <>
              <span className="grow muted small">
                {[draft && 'Restoring it discards the draft that is open.', version && props.warning?.(version)]
                  .filter(Boolean)
                  .join(' ')}
              </span>
              <Button
                icon={Undo}
                why={why}
                busy={busy}
                onClick={() =>
                  run(async () => {
                    await props.restore(number);
                    onClose();
                  })
                }
              >
                Restore as a new version
              </Button>
            </>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="stack">
        {(message || problem) && <Message tone="bad">{message || problem}</Message>}
        {!version && !problem && <Moment />}
        {version && (
          <>
            {against !== undefined && (
              <>
                <Field label="Compare with">
                  <Dropdown
                    value={String(against)}
                    options={others.map((v) => ({ value: String(v.number), label: `v${v.number}, ${v.note}` }))}
                    onChange={(v) => setAgainst(Number(v))}
                  />
                </Field>
                {found.against !== against ? (
                  <Moment />
                ) : version.differences.length > 0 ? (
                  <Differences rows={version.differences} before={`v${against}`} after={`v${number}`} />
                ) : (
                  <p className="muted">Both say the same.</p>
                )}
              </>
            )}
            <details className="more" open={against === undefined}>
              <summary>All settings in this version</summary>
              <KeyValues
                items={[
                  ...version.lines.map((l) => [l.setting, said(l.value)] as const),
                  [
                    'Fingerprint',
                    <code key="f" className="wrap">
                      {version.fingerprint}
                    </code>,
                  ],
                ]}
              />
            </details>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Asks what changed, for whoever reads the history later (FR-53). */
export function SaveVersion(props: {
  open: boolean;
  title: string;
  /** There is no version yet to have changed. */
  first: boolean;
  warning: string | undefined;
  suggested: string;
  onClose: () => void;
  save: (note: string) => Promise<void>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={props.title}
      about={props.first ? 'This is the first version.' : 'A new version is made. The ones before it stay as they are.'}
      footer={
        <>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button kind="primary" type="submit" form="save-version" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="save-version"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const { note = '' } = valuesOf(form.current);
          run(() => props.save(note));
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        {props.warning && <Message tone="warn">{props.warning}</Message>}
        <Field
          label={props.first ? 'Note' : 'What changed'}
          hint="For whoever reads the history later."
          error={faults.note}
        >
          <TextField name="note" defaultValue={props.suggested} maxLength={400} data-first />
        </Field>
      </form>
    </Dialog>
  );
}
/** A first version of the note, which somebody can write better. */
export function noteFor(changed: Difference[], first: string): string {
  if (changed.length === 0) return first;
  const names = changed.slice(0, 3).map(({ setting }) => {
    const [, column] = setting.match(/^(?:Column|Join): (.*)$/) ?? [];
    return column ?? (setting === 'ID' ? setting : setting.charAt(0).toLowerCase() + setting.slice(1));
  });
  return `Changed ${names.join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`.slice(0, 400);
}
