'use client';
import { Button, useToast } from '@churngrid/ui';
import { Copy, Download } from '@churngrid/ui/icons';
import { useRef } from 'react';
import { Refused, useForm } from './ask.ts';
import { QrCode } from './qr.tsx';

export interface NewKey {
  key: string;
  link: string;
}

/** The code in the six boxes. They are emptied when it is refused, because the next one is different. */
export function useCode() {
  const form = useRef<HTMLFormElement>(null);
  const state = useForm(form);
  const send = (work: (code: string) => Promise<void>) =>
    state.run(async () => {
      const code = new FormData(form.current ?? undefined).getAll('code').join('');
      if (code.length !== 6)
        throw new Refused({
          status: 422,
          detail: '',
          errors: [{ field: 'code', message: 'Enter all six digits.' }],
        });
      try {
        await work(code);
      } catch (error) {
        for (const box of form.current?.querySelectorAll<HTMLInputElement>('[name=code]') ?? []) box.value = '';
        throw error;
      }
    });
  return { form, ...state, send };
}

/** A key for an authenticator app, to scan or to type. */
export function ScanThis({ value }: { value: NewKey }) {
  return (
    <div className="row top">
      <QrCode text={value.link} label="QR code for your authenticator app" />
      <div className="grow beside">
        <p className="small">
          <strong>Cannot scan?</strong>
          <br />
          Type this key into the app:
        </p>
        <p className="mono wrap">{value.key.match(/.{4}/g)?.join(' ')}</p>
      </div>
    </div>
  );
}

export const SHOWN_ONCE =
  'Each one signs you in once if you lose your phone. They are shown only now, because ChurnGrid keeps a fingerprint and not the code.';
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const say = useToast();
  const copy = () =>
    navigator.clipboard.writeText(codes.join('\n')).then(
      () => say('Copied'),
      () => say('Your browser blocked copying. Select the codes and copy them instead.', 'bad'),
    );
  const save = () => {
    const url = URL.createObjectURL(
      new Blob([`ChurnGrid recovery codes. Each one works once.\n\n${codes.join('\n')}\n`], { type: 'text/plain' }),
    );
    const link = Object.assign(document.createElement('a'), { href: url, download: 'churngrid-recovery-codes.txt' });
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <div className="card">
        <ul className="mono codes" aria-label="Recovery codes">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
      </div>
      <div className="row">
        <Button icon={Copy} onClick={copy}>
          Copy codes
        </Button>
        <Button icon={Download} onClick={save}>
          Download
        </Button>
      </div>
    </>
  );
}
