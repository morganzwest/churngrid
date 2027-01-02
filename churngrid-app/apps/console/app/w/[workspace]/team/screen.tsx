'use client';
import { can, PERMISSIONS, ROLE_NAMES, ROLES, type Role, whoCan } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Dropdown,
  Field,
  Head,
  Message,
  Table,
  TextField,
  type Tone,
  useToast,
} from '@churngrid/ui';
import { Check, Plus } from '@churngrid/ui/icons';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { useAgain } from '../../../../lib/again.tsx';
import { ask, type Refused, useForm, valuesOf } from '../../../../lib/ask.ts';
import { useChanges } from '../../../../lib/change.tsx';
import { DeleteCard } from '../../../../lib/closing.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { aRole } from '../../../../lib/organisations.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { ago, day } from '../../../../lib/time.ts';

interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
}
interface Member extends Person {
  status: 'active' | 'suspended';
  twoStep: boolean;
  /** The mail server refused the last email to them for good. */
  mailRefused: boolean;
  /** Whether they can come in through company sign-on. */
  company: boolean;
  /** Whether a group of the directory gave the role. */
  byGroup: boolean;
  /** Whether the directory added them. */
  byDirectory: boolean;
  seenAt: string | null;
}
interface Invitation extends Person {
  expiresAt: string;
  expired: boolean;
}
type Row = ({ is: 'member' } & Member) | ({ is: 'invitation' } & Invitation);
const status = (r: Row): [Tone, string] => {
  if (r.is === 'invitation') return r.expired ? ['warn', 'Invitation expired'] : ['info', 'Invited'];
  return r.status === 'active' ? ['ok', 'Active'] : ['warn', 'Suspended'];
};

export function Screen() {
  const { me, organisation, read: readHere } = useHere();
  const router = useRouter();
  const say = useToast();
  const [team, setTeam] = useState<{ members: Member[]; invitations: Invitation[] }>();
  const [problem, setProblem] = useState('');
  const [inviting, setInviting] = useState(false);
  const at = `/organisations/${organisation.id}`;
  const read = useCallback(
    () => ask<NonNullable<typeof team>>(`${at}/team`).then(setTeam, (e: Refused) => setProblem(e.message)),
    [at],
  );
  useEffect(() => {
    read();
  }, [read]);
  const { change, guard, confirm, dialogs } = useChanges(at, read);

  const isMe = (r: Row) => r.is === 'member' && r.email === me.email;
  const owners = team?.members.filter((m) => m.role === 'owner' && m.status === 'active').length ?? 0;
  const mayTeam = can(organisation.role, 'team');
  /** Why this person's place cannot be changed, if it cannot (FR-10). The API checks the same again. */
  const fixed = (r: Row) => {
    if (!mayTeam) return whoCan('team');
    if (r.role === 'owner' && organisation.role !== 'owner') return 'Only an Owner can change an Owner.';
    if (r.role === 'owner' && me.through)
      return 'You came in through company sign-on. Only an Owner who signs in with a password or a passkey can change this.';
    if (r.is === 'member' && r.role === 'owner' && owners < 2) return 'An organisation needs at least one Owner.';
    return undefined;
  };
  const mayMakeOwners = organisation.role === 'owner' && !me.through;
  const roles = ROLES.filter((r) => r !== 'owner' || mayMakeOwners).map((r) => ({
    value: r,
    label: ROLE_NAMES[r],
  }));

  const setRole = async (r: Row, role: Role) => {
    if (role === r.role) return;
    const done = await change('/members/role', { id: r.id, role }, `${r.name} is now ${aRole(role)}`);
    if (done && isMe(r)) await readHere();
  };
  const leave = () =>
    confirm({
      title: `Leave ${organisation.name}?`,
      about: 'You lose access to its workspaces at once. Only an invitation brings you back.',
      yes: 'Leave',
      work: async () => {
        try {
          await ask(`${at}/leave`, {}, me.token);
          say(`You have left ${organisation.name}`);
          router.push('/workspaces');
        } catch (e) {
          say((e as Refused).message, 'bad');
        }
      },
    });
  const remove = (r: Row) =>
    confirm(
      r.is === 'member'
        ? {
            title: `Remove ${r.name}?`,
            about: `They are signed out everywhere at once. What they did stays in the audit trail.${
              r.byDirectory || r.byGroup
                ? ' Remove them in your directory too, or it adds them again.'
                : r.company
                  ? ' Remove them at your identity provider too, or it lets them in again.'
                  : ''
            }`,
            yes: 'Remove',
            work: () => change('/members/remove', { id: r.id }, `${r.name} removed`),
          }
        : {
            title: `Withdraw the invitation to ${r.name}?`,
            about: 'The link in the email stops working at once.',
            yes: 'Withdraw',
            work: () => change('/invitations/withdraw', { id: r.id }, 'Invitation withdrawn'),
          },
    );
  const rows: Row[] = [
    ...(team?.members.map((m) => ({ is: 'member' as const, ...m })) ?? []),
    ...(team?.invitations.map((i) => ({ is: 'invitation' as const, ...i })) ?? []),
  ];
  return (
    <>
      <Head
        title="Team"
        actions={
          <Button
            kind="primary"
            icon={Plus}
            why={mayTeam ? undefined : whoCan('team')}
            onClick={() => setInviting(true)}
          >
            Invite someone
          </Button>
        }
      >
        Everyone in {organisation.name}. A role applies in all its workspaces.
        {!mayTeam && ` You can look at it here, but not change it. ${whoCan('team')}`}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {!team && !problem && <Moment />}
      {team && (
        <Card
          title={organisation.name}
          about={`${many(team.members.length, 'person', 'people')}${team.invitations.length > 0 ? `, ${number(team.invitations.length)} invited` : ''}`}
          flush
        >
          <Table<Row>
            label="People"
            rows={rows}
            rowKey={(r) => r.id}
            columns={[
              {
                title: 'Name',
                cell: (r) => (
                  <>
                    <strong>{r.name}</strong> {isMe(r) && <span className="muted">(you)</span>}
                    <div className="muted small wrap">{r.email}</div>
                    {r.is === 'member' && r.mailRefused && (
                      <>
                        <Badge tone="warn">Emails to them are refused</Badge>
                        <div className="muted small">Ask them whether the address is right.</div>
                      </>
                    )}
                  </>
                ),
              },
              {
                title: 'Role',
                cell: (r) => {
                  const byGroup = r.is === 'member' && r.byGroup;
                  // Only an Owner is out of a directory's reach
                  const open = byGroup ? roles.filter((o) => o.value === r.role || o.value === 'owner') : roles;
                  return (
                    <>
                      {r.is === 'invitation' || fixed(r) || open.length < 2 ? (
                        <span title={r.is === 'member' ? fixed(r) : undefined}>{ROLE_NAMES[r.role]}</span>
                      ) : (
                        <Dropdown
                          label={`Role of ${r.name}`}
                          options={open}
                          value={r.role}
                          onChange={(role) => setRole(r, role as Role)}
                        />
                      )}
                      {byGroup && <div className="muted small">Set by your directory</div>}
                    </>
                  );
                },
              },
              {
                title: 'Status',
                cell: (r) => {
                  const [tone, words] = status(r);
                  return (
                    <>
                      <Badge tone={tone}>{words}</Badge>
                      {r.is === 'member' && r.status === 'suspended' && (
                        <div className="muted small">By your directory</div>
                      )}
                    </>
                  );
                },
              },
              {
                title: 'Second step',
                cell: (r) =>
                  r.is === 'invitation'
                    ? 'At first sign-in'
                    : r.twoStep
                      ? 'On'
                      : r.company
                        ? 'At your provider'
                        : 'Not yet',
              },
              {
                title: 'Last seen',
                cell: (r) =>
                  r.is === 'invitation'
                    ? `Link ${r.expired ? 'ended' : 'works until'} ${day(r.expiresAt)}`
                    : r.seenAt
                      ? ago(r.seenAt)
                      : 'Never',
              },
              {
                title: 'Change',
                actions: true,
                cell: (r) => (
                  <span className="row">
                    {r.is === 'invitation' && !fixed(r) && (
                      <Button
                        small
                        onClick={() => change('/invitations/again', { id: r.id }, 'Sent. The earlier link has stopped')}
                      >
                        Send again
                        <span className="sr"> to {r.name}</span>
                      </Button>
                    )}
                    {isMe(r) ? (
                      <Button
                        small
                        why={r.role === 'owner' && owners < 2 ? 'An organisation needs at least one Owner.' : undefined}
                        onClick={leave}
                      >
                        Leave
                      </Button>
                    ) : (
                      !fixed(r) && (
                        <Button small onClick={() => remove(r)}>
                          {r.is === 'member' ? 'Remove' : 'Withdraw'}
                          <span className="sr"> {r.name}</span>
                        </Button>
                      )
                    )}
                  </span>
                ),
              },
            ]}
          />
        </Card>
      )}
      <Card
        title="What each role can do"
        about="The API checks the same rules at every request, whatever the screen shows."
        flush
      >
        <Table
          label="Permissions by role"
          dense
          rows={Object.values(PERMISSIONS)}
          rowKey={(p) => p.allows}
          columns={[
            { title: 'Permission', cell: (p) => p.allows },
            ...ROLES.map((role) => ({
              title: ROLE_NAMES[role],
              cell: (p: { roles: readonly Role[] }) =>
                p.roles.includes(role) ? (
                  <>
                    <Check className="ic" />
                    <span className="sr">Yes</span>
                  </>
                ) : (
                  <>
                    <span className="muted" aria-hidden>
                      –
                    </span>
                    <span className="sr">No</span>
                  </>
                ),
            })),
          ]}
        />
      </Card>
      <DeleteCard me={me} organisation={organisation} read={readHere} />
      <Invite open={inviting} roles={roles} guard={guard} onClose={() => setInviting(false)} done={read} />
      {dialogs}
    </>
  );
}

function Invite(props: {
  open: boolean;
  roles: { value: Role; label: string }[];
  guard: ReturnType<typeof useAgain>['guard'];
  onClose: () => void;
  done: () => Promise<void>;
}) {
  const { me, organisation } = useHere();
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    clear();
    props.onClose();
  };
  const { guard } = props;
  return (
    <Dialog
      open={props.open}
      onClose={close}
      title="Invite someone"
      about="We email them a link that works once and lasts 7 days. They set up their second step the first time they come in."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" type="submit" form="invite" busy={busy}>
            {busy ? 'Sending' : 'Send the invitation'}
          </Button>
        </>
      }
    >
      <form
        id="invite"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const values = valuesOf(form.current);
          run(async () => {
            if (!(await guard(() => ask(`/organisations/${organisation.id}/invitations`, values, me.token)))) return;
            props.onClose();
            say(`Invitation sent to ${values.email}`);
            await props.done();
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field label="Name" error={faults.name}>
          <TextField name="name" placeholder="Robin Hale" autoComplete="off" maxLength={120} data-first />
        </Field>
        <Field label="Work email" error={faults.email}>
          <TextField name="email" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} />
        </Field>
        <Field label="Role">
          <Dropdown name="role" options={props.roles} defaultValue="viewer" />
        </Field>
      </form>
    </Dialog>
  );
}
