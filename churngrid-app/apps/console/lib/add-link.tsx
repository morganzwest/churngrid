'use client';
import { Button, Field, Message, TextField } from '@churngrid/ui';
import { useEffect, useRef } from 'react';
import type { useDatabase } from './add-database.tsx';
import { goTo, useForm, valuesOf } from './ask.ts';

/** A link that gives a file to whoever has it. That makes it a password, so it is never shown again (FR-176). */
export function LinkForm(props: {
  database: ReturnType<typeof useDatabase>;
  /** What came after it was read, if that did not work either. */
  after?: string | undefined;
}) {
  const { connection, link } = props.database;
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const refused = connection?.problem?.refusal;
  const failed = refused ? `${refused.title}. ${refused.text}` : props.after;
  useEffect(() => {
    if (failed && !busy) goTo(form.current?.elements.namedItem('link') as HTMLElement | null);
  }, [failed, busy]);
  return (
    <form
      ref={form}
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        run(() => link(valuesOf(form.current).link ?? ''));
      }}
    >
      {message && <Message tone="bad">{message}</Message>}
      <Field
        label="Link to the file"
        error={faults.link ?? (busy ? undefined : failed)}
        hint="It starts with https:// and gives a CSV without a sign-in. Whoever has it can read the file, so it is encrypted before it is stored, and never shown again."
      >
        <TextField
          name="link"
          maxLength={10_000}
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          placeholder="https://"
          data-first
        />
      </Field>
      <details className="more">
        <summary>Make a link from a Google sheet</summary>
        <ol>
          <li>In Google Sheets, open File, Share, Publish to web.</li>
          <li>Choose the tab to share, and “Comma-separated values (.csv)”.</li>
          <li>Press Publish, and copy the link.</li>
        </ol>
        <Message tone="warn">
          Anybody who gets hold of that link can read the tab, without signing in. If you can, add the sheet as Google
          Sheets instead. Then it stays as private as it is now.
        </Message>
      </details>
      <div className="row">
        <Button kind="primary" type="submit" busy={busy}>
          {busy ? 'Reading' : 'Read the file'}
        </Button>
        <span className="muted small" role="status">
          {busy && 'Fetching the file and looking at it. This can take a minute.'}
        </span>
      </div>
    </form>
  );
}
