'use client';
import { FIRST_ROLES, ROLE_NAMES, ROLES, type Role } from '@churngrid/contract';
import {
  Button,
  Card,
  CopyText,
  Dialog,
  Dropdown,
  Field,
  KeyValues,
  Message,
  SearchBox,
  Table,
  useToast,
} from '@churngrid/ui';
import { Plus } from '@churngrid/ui/icons';
import { useCallback, useEffect, useState } from 'react';
import { ask, type Refused } from '../../../../lib/ask.ts';
import { useChanges } from '../../../../lib/change.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { aRole } from '../../../../lib/organisations.tsx';
import { many } from '../../../../lib/sources.ts';
import { ago } from '../../../../lib/time.ts';

interface Group {
  id: string;
  name: string;
  role: Role | null;
  people: number;
}
interface State {
  address: string;
  tokens: { id: string; prefix: string; createdAt: string; usedAt: string | null }[];
  groups: Group[];
}
/** Never Owner (FR-26). A dropdown cannot hold null, so none has a word of its own. */
const NONE = 'none';
const GIVES = [
  { value: NONE, label: 'No role' },
  ...ROLES.filter((r) => r !== 'owner')
    .reverse()
    .map((r) => ({ value: r, label: ROLE_NAMES[r] })),
];
/** As many as are read at a glance, or all that give a role. The others are found by their name. */
const SHOWN = 10;
const people = (n: number) => (n === 1 ? '1 person' : `${n.toLocaleString('en-GB')} people`);

/** A company's directory, which adds people, gives them roles and suspends them (FR-25 to FR-27). */
export function Directory(props: {
  at: string;
  proved: boolean;
  firstRole: Role;
  /** Set where nothing else on the page asks for that role. */
  onFirstRole?: ((role: string) => void) | undefined;
}) {
  const { at, proved, firstRole } = props;
  const { me } = useHere();
  const say = useToast();
  const [state, setState] = useState<State>();
  const [problem, setProblem] = useState('');
  const [token, setToken] = useState('');
  const [making, setMaking] = useState(false);
  const [search, setSearch] = useState('');
  const read = useCallback(
    () =>
      ask<State>(`${at}/directory`).then(
        (found) => {
          setState(found);
          setProblem('');
        },
        (e: Refused) => setProblem(e.message),
      ),
    [at],
  );
  useEffect(() => {
    read();
    // Somebody comes back from their directory to see what it has sent
    addEventListener('focus', read);
    return () => removeEventListener('focus', read);
  }, [read]);
  const { change, guard, confirm, dialogs } = useChanges(at, read);
  const { tokens = [], groups = [] } = state ?? {};
  const make = async () => {
    setMaking(true);
    try {
      const made = await guard(() => ask<{ token: string }>(`${at}/directory/tokens`, {}, me.token));
      if (made) setToken(made.token);
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
    setMaking(false);
    await read();
  };
  const giving = groups.filter((g) => g.role).length;
  const start = () =>
    tokens.length || !giving
      ? make()
      : confirm({
          title: 'Connect a directory again?',
          about: 'The roles of its groups count again at once, and replace what was set under Team meanwhile.',
          yes: 'Make a token',
          gives: true,
          work: make,
        });
  const remove = (t: State['tokens'][number]) =>
    confirm({
      title: `Remove the token ${t.prefix}…?`,
      about: `Whatever uses it can change nothing here from now on. The people it added stay as they are.${
        tokens.length > 1
          ? ''
          : ' It is the last one, so nobody is suspended when they leave until you make another. Roles are then changed under Team.'
      }`,
      yes: 'Remove',
      work: () => change('/directory/tokens/remove', { id: t.id }, 'Token removed'),
    });
  const give = (group: Group, role: Role | null) => {
    if (role === group.role) return;
    const work = () =>
      change(
        '/directory/groups',
        { id: group.id, role },
        role ? `${group.name} now gives the role ${ROLE_NAMES[role]}` : 'Saved',
      );
    if (!group.people && role !== 'admin') return work();
    const now = role
      ? `The ${people(group.people)} in it get this role at once, even if they had a stronger one, unless another group gives them that. From then on their role is changed in your directory. Owners keep theirs.`
      : `The ${people(group.people)} in it get the role of another group, or ${ROLE_NAMES[firstRole]}. Owners keep theirs.`;
    const reach = ' Whoever runs your directory or has a token can then make anyone in your proved domains an Admin.';
    confirm({
      title: role ? `Give ${group.name} the role ${ROLE_NAMES[role]}?` : `Take the role from ${group.name}?`,
      about: `${group.people ? now : ''}${role === 'admin' ? reach : ''}`.trim(),
      yes: role ? 'Give the role' : 'Take it away',
      gives: Boolean(role),
      work,
    });
  };

  const why = !proved
    ? 'Prove a domain first.'
    : tokens.length > 1
      ? 'Two at most, so that you can replace one without a gap.'
      : undefined;
  const found = groups
    .filter((g) => g.name.toLowerCase().includes(search.trim().toLowerCase()))
    // Those that decide something come first
    .sort((a, b) => Number(Boolean(b.role)) - Number(Boolean(a.role)));
  const shown = found.slice(0, Math.max(SHOWN, found.filter((g) => g.role).length));
  return (
    <Card
      title="Directory (SCIM)"
      about="The service that holds your staff list, such as Microsoft Entra ID or Okta, adds people, gives them their role, and suspends them the day they leave. It never changes an Owner: remove one who leaves under Team."
    >
      {problem && <Message tone="bad">{problem}</Message>}
      {!state && !problem && <Moment />}
      {state && (
        <div className="stack lg">
          <section className="stack sm" aria-label="Connect your directory">
            <h3>Connect your directory</h3>
            <p className="muted small">
              Make a token, and enter it there with this address. Then choose which people and groups it sends. A group
              inside a group is not accepted.
            </p>
            <KeyValues
              items={[
                [
                  'Address',
                  <>
                    <CopyText name="the address for your directory">{state.address}</CopyText>
                    <div className="muted small">Entra ID calls it the tenant URL, and Okta the base URL</div>
                  </>,
                ],
                ['userName', 'The email address that people sign in with'],
                ['Who it can change', 'People in your proved domains'],
              ]}
            />
            {tokens.length > 0 && !proved && (
              <Message tone="warn">No domain is proved, so your directory reaches nobody.</Message>
            )}
            {tokens.length > 0 && (
              <Table
                label="Directory tokens"
                dense
                rows={tokens}
                rowKey={(t) => t.id}
                columns={[
                  { title: 'Token', cell: (t) => <code>{t.prefix}…</code> },
                  { title: 'Made', cell: (t) => ago(t.createdAt) },
                  { title: 'Last used', cell: (t) => (t.usedAt ? ago(t.usedAt) : 'Never') },
                  {
                    title: 'Change',
                    actions: true,
                    cell: (t) => (
                      <Button small onClick={() => remove(t)}>
                        Remove<span className="sr"> the token {t.prefix}</span>
                      </Button>
                    ),
                  },
                ]}
              />
            )}
            <div className="row">
              <Button small icon={Plus} why={why} busy={making} onClick={start}>
                Make a token
              </Button>
              {why && <span className="muted small">{why}</span>}
            </div>
            <p className="muted small">
              ChurnGrid does not write to the people it adds. They use company sign-on, or choose a password under
              Forgotten password.
            </p>
          </section>
          <section className="stack sm" aria-label="What each group gives">
            <h3>Which group gives which role</h3>
            {groups.length ? (
              <>
                <p className="muted small">
                  Somebody in several groups gets the strongest role. Somebody new in none of them becomes{' '}
                  {aRole(firstRole)}.
                </p>
                {groups.length > SHOWN && (
                  <SearchBox label="Find a group" placeholder="Find a group" value={search} onChange={setSearch} />
                )}
                {found.length > 0 && (
                  <Table
                    label="Groups"
                    dense
                    rows={shown}
                    rowKey={(g) => g.id}
                    columns={[
                      { title: 'Group', cell: (g) => <span className="wrap">{g.name}</span> },
                      { title: 'People', cell: (g) => people(g.people) },
                      {
                        title: 'Role',
                        cell: (g) => (
                          <Dropdown
                            label={`Role that ${g.name} gives`}
                            options={GIVES}
                            value={g.role ?? NONE}
                            onChange={(role) => give(g, role === NONE ? null : (role as Role))}
                          />
                        ),
                      },
                    ]}
                  />
                )}
                <p className="muted small" role="status">
                  {found.length === 0
                    ? 'No group has this in its name.'
                    : found.length > shown.length
                      ? `The first ${shown.length} of ${found.length}. Search to find the others.`
                      : `${many(found.length, 'group')}.`}
                </p>
              </>
            ) : (
              <p className="muted small">
                None yet. They appear here once your directory has sent them. Until then, everyone it adds becomes{' '}
                {aRole(firstRole)}.
              </p>
            )}
            {props.onFirstRole && (
              <Field label="Role of people who are in none of them" hint="Never Admin or Owner.">
                <Dropdown
                  value={firstRole}
                  options={FIRST_ROLES.map((r) => ({ value: r, label: ROLE_NAMES[r] }))}
                  onChange={props.onFirstRole}
                />
              </Field>
            )}
          </section>
        </div>
      )}
      <Dialog
        open={Boolean(token)}
        title="Your directory token"
        about="Copy it into your directory now, as the secret token (Entra ID) or bearer token (Okta). It is not shown again. If you lose it, make another."
        footer={
          <Button kind="primary" onClick={() => setToken('')}>
            I have copied it
          </Button>
        }
      >
        <CopyText name="the token">{token}</CopyText>
      </Dialog>
      {dialogs}
    </Card>
  );
}
