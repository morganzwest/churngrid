'use client';
import { APPROVED, type ApprovedKind, type BooksKind } from '@churngrid/contract';
import { Button, KeyValues, Message } from '@churngrid/ui';
import { useEffect, useState } from 'react';
import type { useDatabase } from './add-database.tsx';
import { useAt } from './add-file.tsx';
import { ask, Refused } from './ask.ts';
import { useHere } from './inside.tsx';
import type { AboutSignIn } from './sources.ts';

/** The source that somebody left to connect again. This tab remembers it, because the other site gives back only a code. */
const LEFT_FOR = 'books-source';
export const cameFor = () => {
  const source = sessionStorage.getItem(LEFT_FOR) ?? '';
  sessionStorage.removeItem(LEFT_FOR);
  return /^src_\w{26}$/.test(source) ? source : '';
};

const ALSO_READS: Record<BooksKind, string> = {
  xero: 'The number you gave each contact, if you use one',
  quickbooks: 'Payments, for the day on which each invoice was paid',
  sage: 'The reference you gave each contact, if you use one',
};

/** What ChurnGrid does over there, and the way to approve it in an accounting system or at Google (FR-139, FR-175). */
export function ApprovalForm(props: {
  kind: ApprovedKind;
  database: ReturnType<typeof useDatabase>;
  /** The source that is connected again. */
  source?: string;
  /** What came after the approval, if that did not work. */
  after?: string | undefined;
}) {
  const { me } = useHere();
  const at = useAt();
  const { kind, source, database } = props;
  const name = APPROVED[kind];
  const [about, setAbout] = useState<AboutSignIn>();
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState('');
  useEffect(() => {
    ask<AboutSignIn>(`${at}/connections`).then(setAbout, (e: Refused) => setFault(e.message));
  }, [at]);
  useEffect(() => {
    // Somebody who presses Back over there may find this page as they left it
    const back = (e: PageTransitionEvent) => e.persisted && setBusy(false);
    addEventListener('pageshow', back);
    return () => removeEventListener('pageshow', back);
  }, []);
  const { connection, looking } = database;
  const refused = connection?.problem?.refusal;
  const go = async () => {
    setBusy(true);
    setFault('');
    try {
      const { address } = await ask<{ address: string }>(`${at}/connections/approve`, { kind }, me.token);
      if (source) sessionStorage.setItem(LEFT_FOR, source);
      else sessionStorage.removeItem(LEFT_FOR);
      // The next page takes a moment, and until then the button stays busy
      location.assign(address);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setFault(e.message);
      setBusy(false);
    }
  };
  // In use already, or about to be
  if (looking || connection?.status === 'ready')
    return (
      <p className="muted" role="status">
        ChurnGrid is approved in {name}. Reading {kind === 'sheets' ? 'the sheet' : 'the newest invoices'}, which can
        take a minute.
      </p>
    );
  const why =
    about && !about.apps.includes(kind)
      ? `${name} cannot be connected here yet. Ask whoever runs ChurnGrid for you to set it up. Until then, ${kind === 'sheets' ? 'download the sheet and upload the file. You can also publish it and add it as a link, but then anybody who has the link can read it' : 'you can export your invoices and upload the file'}.`
      : undefined;
  return (
    <div className="stack">
      {(fault || props.after) && <Message tone="bad">{fault || props.after}</Message>}
      {refused && !fault && (
        <Message tone="bad" title={`${refused.title}.`}>
          {refused.text} To try again, connect once more below.
        </Message>
      )}
      <p>
        {kind === 'sheets'
          ? 'You approve ChurnGrid at Google and choose one sheet there, so no password is typed or pasted here.'
          : `You approve ChurnGrid inside ${name}, so no password or key is typed or pasted here.`}
      </p>
      <KeyValues
        items={
          kind === 'sheets'
            ? [
                ['Copies', 'The one sheet you choose: every visible tab that holds a table'],
                ['Never sees', 'Anything else in your Google Drive'],
                ['Never writes', 'Nothing in the sheet is changed'],
              ]
            : [
                ['Copies', 'Sales invoices: who, how much, when due, when paid'],
                ['Also reads', ALSO_READS[kind]],
                ['Never copies', 'Bank details, bills you pay, payroll or journals'],
                ['Never writes', `Nothing in ${name} is changed`],
              ]
        }
      />
      {kind === 'sheets' && (
        <Message tone="info">
          Google has no approval that only reads one file. Its page will say that ChurnGrid may also change the files
          you choose. ChurnGrid never changes anything there, and stops any request of its own that would.
        </Message>
      )}
      {kind === 'quickbooks' && (
        <Message tone="info">
          QuickBooks has no approval that only reads. Its page will ask you to let ChurnGrid change your accounts too.
          ChurnGrid never changes anything there, and stops any request of its own that would.
        </Message>
      )}
      {kind === 'sage' && (
        <Message tone="info">
          In Sage you cannot choose a company. An approval opens every company that you can open there, now and later.
          If that is more than one, invite somebody in Sage who can open only the company you want. Then connect it
          here, and sign in to Sage as them.
        </Message>
      )}
      <div className="row">
        <Button kind="primary" busy={busy} why={why} onClick={go}>
          Connect with {name}
        </Button>
      </div>
      {why && <p className="muted small">{why}</p>}
    </div>
  );
}
