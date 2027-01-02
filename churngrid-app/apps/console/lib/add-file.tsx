'use client';
import type { FileChoices } from '@churngrid/contract';
import { Button, FileDrop, Message, Progress } from '@churngrid/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ask, Refused } from './ask.ts';
import { useHere } from './here.tsx';
import { size, type UploadState } from './sources.ts';
import { type Sending, sendFile } from './upload.ts';

export const useAt = () => {
  const { organisation, workspace } = useHere();
  return `/organisations/${organisation.id}/workspaces/${workspace.id}`;
};
export const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      done();
    });
  });

/** One file on its way in: sent, looked at, and forgotten again if nobody uses it. */
export function useFile() {
  const { me } = useHere();
  const at = useAt();
  const [name, setName] = useState('');
  const [sending, setSending] = useState<Sending>();
  const [upload, setUpload] = useState<UploadState>();
  const [problem, setProblem] = useState('');
  const going = useRef<AbortController>(undefined);
  /** The upload that nobody has used yet. */
  const open = useRef('');

  const run = useCallback(async (work: (signal: AbortSignal) => Promise<void>) => {
    going.current?.abort();
    const mine = new AbortController();
    going.current = mine;
    setProblem('');
    try {
      await work(mine.signal);
    } catch (error) {
      if (mine.signal.aborted) return;
      if (!(error instanceof Refused)) throw error;
      setProblem(error.problem.errors?.[0]?.message ?? error.message);
    } finally {
      if (!mine.signal.aborted) setSending(undefined);
    }
  }, []);
  const watch = useCallback(
    async (id: string, signal: AbortSignal) => {
      for (;;) {
        const state = await ask<UploadState>(`${at}/uploads/one?id=${id}`);
        if (signal.aborted) return;
        setUpload(state);
        if (state.status !== 'looking') return;
        await wait(600, signal);
        if (signal.aborted) return;
      }
    },
    [at],
  );
  const give = (file: File) => {
    drop();
    setName(file.name);
    return run(async (signal) => {
      const id = await sendFile({ at, token: me.token, file, signal, onChange: setSending });
      open.current = id;
      setSending(undefined);
      await watch(id, signal);
    });
  };
  const again = (choices: FileChoices) =>
    run(async (signal) => {
      if (!upload) return;
      await ask(`${at}/uploads/look`, { id: upload.id, choices }, me.token);
      await watch(upload.id, signal);
    });
  /** Stops everything. What was sent is deleted, unless a source uses it now. */
  const drop = useCallback(
    (used = false) => {
      going.current?.abort();
      const id = open.current;
      open.current = '';
      setSending(undefined);
      setUpload(undefined);
      setProblem('');
      // It would go by itself within a day. This is only sooner
      if (id && !used) ask(`${at}/uploads/drop`, { id }, me.token).catch(() => {});
    },
    [at, me.token],
  );
  useEffect(() => () => going.current?.abort(), []);
  /** There is one that would have to be sent again. */
  const held = Boolean(sending) || (upload !== undefined && upload.status !== 'refused');
  return { name, sending, upload, problem, held, give, again, drop };
}

export const ACCEPT = ['.csv', '.tsv', '.txt', '.jsonl', '.ndjson', '.json', '.xlsx', '.xlsm', '.xls', '.parquet'];

/** Everything until the file has been read: the place to drop it, how far it is, and why it was refused. */
export function FileSteps({ file, about }: { file: ReturnType<typeof useFile>; about?: ReactNode }) {
  const { sending, upload } = file;
  // First in every step, so that it stays the same element and is read out
  const said = (
    <p className="sr" role="status">
      {sending ? `Sending ${file.name}` : upload?.status === 'looking' && `Reading ${upload.name}`}
    </p>
  );
  if (sending) {
    const percent = sending.total ? (100 * sending.sent) / sending.total : 0;
    return (
      <div className="stack">
        {said}
        <h3 className="wrap">Sending {file.name}</h3>
        <Progress percent={percent} label={`Sending ${file.name}`} />
        <p className="muted small">
          {size(sending.sent)} of {size(sending.total)}. If this page closes, choose the same file again and it carries
          on from here.
        </p>
        <div role="status">
          {sending.waiting && (
            <Message tone="warn" title="The connection was lost.">
              Nothing that was sent is gone. It carries on by itself as soon as ChurnGrid can be reached.
            </Message>
          )}
        </div>
        <div className="row">
          <Button onClick={() => file.drop()}>Stop</Button>
        </div>
      </div>
    );
  }
  if (upload?.status === 'looking')
    return (
      <div className="stack">
        {said}
        <h3 className="wrap">Reading {upload.name}</h3>
        <Progress percent={upload.progress} label={`Reading ${upload.name}`} />
        <p className="muted small">Working out what each column holds. A large file can take a few minutes.</p>
      </div>
    );
  const refused = upload?.status === 'refused' ? upload.problem : null;
  return (
    <div className="stack">
      {said}
      {refused && (
        <Message tone="bad" title={`${refused.title}.`}>
          {refused.text}
        </Message>
      )}
      {file.problem && <Message tone="bad">{file.problem}</Message>}
      <FileDrop accept={ACCEPT} onFile={file.give}>
        {about ??
          'XLSX, CSV, TSV, Parquet or JSON Lines, up to 5 GB. It is encrypted before it is stored, and the file itself is deleted once its tables are copied.'}
      </FileDrop>
    </div>
  );
}
