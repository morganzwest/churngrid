'use client';
import { can, capital } from '@churngrid/contract';
import { Card, Empty, Head, Menu, Message, Shell, Switcher, useToast } from '@churngrid/ui';
import {
  Activity,
  Box,
  Branch,
  Check,
  Chip,
  Clock,
  Code,
  Company,
  Compass,
  Dashboard,
  Database,
  File,
  Flag,
  Flow,
  Growth,
  History,
  Inspect,
  Key,
  Layers,
  Ledger,
  Link as LinkIcon,
  LogOut,
  Meter,
  Plus,
  Recipe,
  Scales,
  Shield,
  Tasks,
  User,
  Users,
} from '@churngrid/ui/icons';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Fragment, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Bell } from './bell.tsx';
import { Closed } from './closing.tsx';
import { Comparing } from './comparing.tsx';
import { Frame, Moment, useSignOut } from './frame.tsx';
import { NewQuestion } from './goals.tsx';
import { type Asked, type Here, HereContext } from './here.tsx';
import { useLeaving } from './leaving.tsx';
import { useLive } from './live.ts';
import { comeBack, useMe } from './me.ts';
import { NewWorkspace, type Organisation, useOrganisations } from './organisations.tsx';
import { useTold } from './told.ts';

export { useHere } from './here.tsx';

/** The pages that show one question. The others belong to the workspace or to the organisation. */
const OF_A_QUESTION = [
  'overview',
  'clients',
  'reports',
  'score',
  'setup',
  'history',
  'map',
  'recipe',
  'health',
  'train',
  'versions',
  'runs',
  'actions',
  'impact',
  'forecast',
  'monitor',
  'settings',
];

/** Around every page of a workspace. It stays while the pages change, so moving about reads nothing twice. */
export function Inside({ children }: { children: ReactNode }) {
  const { me, fault } = useMe('inside');
  const { organisations, problem, read } = useOrganisations(me);
  const { workspace: id } = useParams<{ workspace: string }>();
  const organisation = organisations?.find((o) => o.workspaces.some((w) => w.id === id));
  const workspace = organisation?.workspaces.find((w) => w.id === id);
  const closed = organisations?.find((o) => o.company);
  const held = organisations?.some((o) => o.held && !o.company);
  if (me && organisation && workspace)
    return (
      <Within key={workspace.id} {...{ me, organisation, workspace, read }} fault={fault || problem}>
        {children}
      </Within>
    );
  return (
    <Frame me={me} fault={fault || problem} link={['Workspaces', '/workspaces']}>
      {!organisations && !fault && !problem && <Moment />}
      {organisations && held && (
        <>
          <Head title="Not open yet" />
          <Comparing {...{ organisations, read }} />
        </>
      )}
      {organisations && !held && (
        <>
          <Head title="Workspace not found" />
          <Card>
            <Empty
              icon={Compass}
              title={closed ? 'This may need company sign-on' : 'There is nothing at this address'}
              actions={
                <Link className="btn primary" href="/workspaces" onClick={() => closed && comeBack(true)}>
                  See your workspaces
                </Link>
              }
            >
              {closed
                ? `${closed.name} asks for company sign-on now. Go through it from your workspaces.`
                : 'The workspace may be gone, or you may no longer be in its organisation.'}
            </Empty>
          </Card>
        </>
      )}
    </Frame>
  );
}

/**
 * Which question is open. The address says so where there are several, so that a link shows the same to everybody. Without
 * it, it is the one that this browser had open last in this workspace.
 */
function useOpenGoal(workspace: string, goals: Asked[] | undefined) {
  const [, , , page = ''] = usePathname().split('/');
  const asked = useSearchParams().get('question');
  const place = `question of ${workspace}`;
  const [kept, setKept] = useState(() => localStorage.getItem(place));
  const keep = useCallback(
    (id: string) => {
      localStorage.setItem(place, id);
      setKept(id);
    },
    [place],
  );
  const shows = OF_A_QUESTION.includes(page);
  const named = shows ? asked : null;
  const found = goals?.find((g) => g.id === (named ?? kept));
  const goal = found ?? goals?.[0];
  const several = (goals?.length ?? 0) > 1;
  useEffect(() => {
    if (!goal || (named && named !== goal.id)) return;
    if (kept !== goal.id) keep(goal.id);
    if (!shows || !several || named) return;
    const query = new URLSearchParams(location.search);
    query.set('question', goal.id);
    history.replaceState(null, '', `?${query}${location.hash}`);
  }, [goal, named, kept, keep, shows, several]);
  return { goal, page, shows, keep, missing: named && goals && !found ? named : undefined };
}
type Around = Pick<Here, 'me' | 'organisation' | 'workspace'>;
function Within(props: Around & { read: () => Promise<void>; fault: string; children: ReactNode }) {
  const { me, organisation, workspace, children } = props;
  const path = usePathname();
  const router = useRouter();
  const say = useToast();
  const { hold, leave, dialog } = useLeaving(router.push);
  const signOut = useSignOut(me, (message) => say(message, 'bad'));
  const [adding, setAdding] = useState<Organisation>();
  const [asking, setAsking] = useState(false);
  const api = `/organisations/${organisation.id}/workspaces/${workspace.id}`;
  const at = `/w/${workspace.id}`;
  const { page, problem, read: readGoals } = useLive<{ questions: Asked[] }>(`${api}/questions`);
  const goals = page?.questions;
  const { goal, page: open, shows, keep, missing } = useOpenGoal(workspace.id, goals);
  const watch = useTold(api, (id) => {
    const name = nameOf(id);
    return name ? ` of “${name}”` : '';
  });
  const several = (goals?.length ?? 0) > 1;
  const nameOf = (id: string) => (several ? goals?.find((g) => g.id === id)?.question.name : undefined);
  // Somebody else may have added it since the list was read
  const [looked, setLooked] = useState<string>();
  useEffect(() => {
    if (missing) readGoals().then(() => setLooked(missing));
  }, [missing, readGoals]);
  if (!goal || !goals)
    return (
      <Frame me={me} fault={props.fault || problem} link={['Workspaces', '/workspaces']}>
        {!props.fault && !problem && <Moment />}
      </Frame>
    );
  const openGoal = (id: string, to?: string) =>
    leave(() => {
      keep(id);
      // A page of one version or one record belongs to the question it was opened from
      if (to || shows) router.push(`${at}/${to ?? open}?question=${id}`);
      const other = id !== goal.id && nameOf(id);
      if (other) say(`Now showing “${other}”`);
    });
  const to = (page: string) => {
    const [place = '', query] = page.split('?');
    const more = new URLSearchParams(query);
    if (several && OF_A_QUESTION.includes(place.split('/')[0] ?? '')) more.set('question', goal.id);
    return `${at}/${place}${more.size > 0 ? `?${more}` : ''}`;
  };
  const push = (address: string) => leave(() => router.push(address));
  const read = async () => void (await Promise.all([props.read(), readGoals()]));
  const { nouns } = goal.question;
  const wrong = props.fault || problem;
  return (
    <HereContext value={{ me, organisation, workspace, goal, goals, openGoal, to, hold, read, watch }}>
      <Shell
        link={Link}
        current={path}
        about={nameOf(goal.id)}
        groups={[
          {
            title: 'Work',
            places: [
              // Whoever trained a version without the guide has nothing to finish there
              ...(goal.setup === null || (goal.setup === 'purpose' && goal.versions > 0)
                ? []
                : [
                    {
                      title: can(organisation.role, 'build') ? 'Finish setup' : 'Setup',
                      href: to('setup'),
                      icon: Flag,
                    },
                  ]),
              { title: 'Overview', href: to('overview'), icon: Dashboard },
              { title: capital(nouns), href: to('clients'), icon: Company },
              { title: 'Actions', href: to('actions'), icon: Tasks },
              { title: 'Did it work?', href: to('impact'), icon: Scales },
              { title: 'Revenue forecast', href: to('forecast'), icon: Growth },
              { title: 'Reports', href: to('reports'), icon: File },
              { title: `Score one ${goal.question.noun}`, href: to('score'), icon: Meter },
            ],
          },
          {
            title: 'Data',
            places: [
              { title: 'Sources', href: to('sources'), icon: Database },
              { title: 'Data map', href: to('map'), icon: LinkIcon },
              { title: 'Recipe', href: to('recipe'), icon: Recipe },
              { title: 'Data health', href: to('health'), icon: Inspect },
            ],
          },
          {
            title: 'Models',
            places: [
              { title: 'Train', href: to('train'), icon: Chip },
              { title: 'Versions', href: to('versions'), icon: Branch },
              { title: 'Scoring runs', href: to('runs'), icon: History },
              { title: 'Monitoring', href: to('monitor'), icon: Activity },
            ],
          },
          {
            title: 'Record',
            places: [
              { title: 'History', href: to('history'), icon: Clock },
              { title: 'Audit trail', href: to('audit'), icon: Ledger },
            ],
          },
          {
            title: 'Manage',
            places: [
              { title: 'Question and bands', href: to('settings'), icon: Compass },
              { title: 'Connections', href: to('connections'), icon: Company },
              { title: 'HubSpot', href: to('hubspot'), icon: Flow },
              { title: 'Developers', href: to('developers'), icon: Code },
              { title: 'Privacy', href: to('privacy'), icon: Shield },
            ],
          },
          {
            title: 'Organisation',
            places: [
              { title: 'Team', href: to('team'), icon: Users },
              { title: 'Sign-on and SCIM', href: to('sign-on'), icon: Key },
              ...(organisation.runs || organisation.back
                ? [{ title: 'Installation', href: to('installation'), icon: Layers }]
                : []),
            ],
          },
        ]}
        notice={
          (wrong || organisation.back || organisation.gone || workspace.gone) && (
            <div className="stack grow">
              {wrong && <Message tone="bad">{wrong}</Message>}
              {organisation.back && open !== 'installation' && (
                <Message
                  tone="warn"
                  title="ChurnGrid went back to an earlier backup."
                  actions={
                    <Link className="btn small" href={to('installation')}>
                      See what came back
                    </Link>
                  }
                >
                  An Owner has to decide about what had been removed, suspended or revoked since.
                </Message>
              )}
              <Closed {...{ me, organisation, read }} />
              <Closed {...{ me, organisation, workspace, read }} />
            </div>
          )
        }
        switchers={
          <>
            <Switcher
              name={workspace.name}
              note={organisation.name}
              what="workspace"
              items={[
                { heading: organisation.name },
                ...organisation.workspaces.map((w) => ({
                  label: w.name,
                  icon: w.id === workspace.id ? Check : Box,
                  note: w.id === workspace.id ? 'Open now' : undefined,
                  onSelect: () => push(`/w/${w.id}/overview`),
                })),
                'line' as const,
                ...(can(organisation.role, 'workspace')
                  ? [{ label: 'New workspace', icon: Plus, onSelect: () => leave(() => setAdding(organisation)) }]
                  : []),
                { label: 'All workspaces', icon: Dashboard, onSelect: () => push('/workspaces') },
              ]}
            />
            {(goals.length > 1 || can(organisation.role, 'config')) && (
              <Switcher
                name={goal.question.name}
                note="Question"
                items={[
                  { heading: 'Questions' },
                  ...goals.map((g) => ({
                    label: g.question.name,
                    icon: g.id === goal.id ? Check : Compass,
                    note: g.id === goal.id ? 'Open now' : undefined,
                    onSelect: () => g.id !== goal.id && openGoal(g.id),
                  })),
                  ...(can(organisation.role, 'config')
                    ? ['line' as const, { label: 'New question', icon: Plus, onSelect: () => setAsking(true) }]
                    : []),
                ]}
              />
            )}
          </>
        }
        tools={
          <>
            <Bell me={me} api={api} at={at} goal={goal.id} nameOf={nameOf} open={push} />
            <Menu
              button={{ kind: 'plain', icon: User, label: 'Your account' }}
              items={[
                { heading: me.name },
                { label: 'Your account', icon: User, onSelect: () => push('/account') },
                { label: 'Sign out', icon: LogOut, onSelect: () => leave(signOut) },
              ]}
            />
          </>
        }
      >
        {missing && looked !== missing ? (
          <Moment />
        ) : missing ? (
          <>
            <Head title="Question not found" />
            <Card>
              <Empty
                icon={Compass}
                title="There is no such question here"
                actions={
                  <Link className="btn primary" href={to('overview')}>
                    Open “{goal.question.name}”
                  </Link>
                }
              >
                The address may be incomplete, or it may belong to another workspace.
              </Empty>
            </Card>
          </>
        ) : (
          // What somebody typed or chose on a page belongs to the question that it showed
          <Fragment key={shows ? goal.id : 'all'}>{children}</Fragment>
        )}
      </Shell>
      {dialog}
      <NewWorkspace me={me} organisation={adding} onClose={() => setAdding(undefined)} />
      <NewQuestion open={asking} onClose={() => setAsking(false)} />
    </HereContext>
  );
}
