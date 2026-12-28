'use client';
import { HUBSPOT_RECORDS, type HubSpotRecord } from '@churngrid/contract';
import { Button, Dialog, Dropdown, Field, Message } from '@churngrid/ui';
import { useEffect, useRef, useState } from 'react';
import { ask, type Refused, useForm } from './ask.ts';
import { Moment } from './frame.tsx';

export interface HubSpotMap {
  record: HubSpotRecord;
  goal: string;
  property: string;
}
export interface HubSpotQuestion {
  id: string;
  name: string;
  /** What holds a record's ID here, once a data map says so. */
  column: string | null;
  /** The number of the version that is live. */
  live: number | null;
}
/** What HubSpot would call a column of ours. */
const likely = (column: string | null) => column?.toLowerCase().replaceAll(/[^a-z0-9]+/g, '_');

/** Which question a kind of record answers, and the property over there that holds its ID (FR-133). */
export function MapRecord(props: {
  at: string;
  token: string;
  /** What is being changed, or nothing for a new one. */
  was: HubSpotMap | undefined;
  free: HubSpotRecord[];
  goals: HubSpotQuestion[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { at, was, goals } = props;
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const [record, setRecord] = useState<HubSpotRecord>(was?.record ?? props.free[0] ?? 'companies');
  const [goal, setGoal] = useState(was?.goal ?? goals[0]?.id ?? '');
  const [chosen, setChosen] = useState(was?.property);
  const [found, setFound] = useState<{ record: HubSpotRecord; properties: { name: string; label: string }[] }>();
  const [problem, setProblem] = useState('');
  const [tries, setTries] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another try asks for the same again
  useEffect(() => {
    let left = false;
    setProblem('');
    ask<{ properties: { name: string; label: string }[] }>(`${at}/properties/one?record=${record}`).then(
      ({ properties }) => !left && setFound({ record, properties }),
      (e: Refused) => !left && setProblem(e.message),
    );
    return () => {
      left = true;
    };
  }, [at, record, tries]);
  const properties = found?.record === record ? found.properties : undefined;
  const column = goals.find((g) => g.id === goal)?.column ?? null;
  const guess = properties?.find((p) => p.name === likely(column))?.name;
  const property = chosen ?? guess ?? '';
  const { one, many } = HUBSPOT_RECORDS[record];
  return (
    <Dialog
      open
      onClose={busy ? undefined : props.onClose}
      title={was ? `Change how ${many.toLowerCase()} are used` : 'Add a record type'}
      footer={
        <>
          <Button disabled={busy} onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form="hubspot-map" busy={busy} disabled={!properties}>
            {busy ? 'Saving' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id="hubspot-map"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await ask(`${at}/maps`, { record, goal, property }, props.token);
            await props.onSaved();
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        {!was && (
          <Field label="HubSpot record" error={faults.record}>
            <Dropdown
              name="record"
              options={props.free.map((kind) => ({ value: kind, label: HUBSPOT_RECORDS[kind].one }))}
              value={record}
              onChange={(kind) => {
                setRecord(kind as HubSpotRecord);
                setChosen(undefined);
              }}
            />
          </Field>
        )}
        <Field label="Question it answers" error={faults.goal}>
          <Dropdown
            name="goal"
            options={goals.map((g) => ({ value: g.id, label: g.name }))}
            value={goal}
            onChange={(id) => {
              setGoal(id);
              // Another question may know its records by another ID
              setChosen(undefined);
            }}
          />
        </Field>
        {problem ? (
          <Message
            tone="bad"
            actions={
              <Button small onClick={() => setTries(tries + 1)}>
                Try again
              </Button>
            }
          >
            {problem}
          </Message>
        ) : properties ? (
          <Field
            label="HubSpot property that holds the ID"
            error={faults.property}
            hint={
              column
                ? `The one that holds the same ID as “${column}” in your data.`
                : 'The one that holds the same ID as in your data.'
            }
          >
            <Dropdown
              name="property"
              placeholder="Choose a property"
              options={properties.map(({ name, label }) => ({ value: name, label: `${label} (${name})` }))}
              value={property}
              onChange={setChosen}
            />
          </Field>
        ) : (
          <div>
            <span className="sr">The properties of a {one.toLowerCase()} are being read.</span>
            <Moment />
          </div>
        )}
      </form>
    </Dialog>
  );
}
