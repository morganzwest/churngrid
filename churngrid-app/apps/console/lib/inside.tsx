'use client';
import { can } from '@churngrid/contract';
import { Card, Empty, Head, Menu, Message, Shell, Switcher, useToast } from '@churngrid/ui';
import {
  Activity,
  Box,
  Branch,
  Check,
  Chip,
  Code,
  Company,
  Compass,
  Dashboard,
  Database,
  File,
  Flow,
  Growth,
  History,
  Inspect,
  Key,
  Ledger,
  Link as LinkIcon,
  LogOut,
  Meter,
  Plus,
  Recipe,
  Scales,
  Tasks,
  User,
  Users,
} from '@churngrid/ui/icons';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { Bell } from './bell.tsx';
import { Frame, Moment, useSignOut } from './frame.tsx';
import { comeBack, type Me, useMe } from './me.ts';
import { NewWorkspace, type Organisation, useOrganisations, type Workspace } from './organisations.tsx';
import { useTold } from './told.ts';

interface Here {
  me: Me;
  organisation: Organisation;
  workspace: Workspace;
  /** After something that changes who may do what. */
  read: () => Promise<void>;
  /** After somebody has started a training, so that they are told on any page when it ends. */
  watch: () => void;
}
const HereContext = createContext<Here | undefined>(undefined);
export function useHere(): Here {
  const here = useContext(HereContext);
  if (!here) throw new Error('This belongs inside a workspace');
  return here;
}

/** Around every page of a workspace. It stays while the pages change, so moving about reads nothing twice. */
export function Inside({ children }: { children: ReactNode }) {
  const { me, fault } = useMe('inside');
  const { organisations, problem, read } = useOrganisations(me);
  const { workspace: id } = useParams<{ workspace: string }>();
  const path = usePathname();
  const router = useRouter();
  const say = useToast();
  const signOut = useSignOut(me, (message) => say(message, 'bad'));
  const [adding, setAdding] = useState<Organisation>();
  const organisation = organisations?.find((o) => o.workspaces.some((w) => w.id === id));
  const workspace = organisation?.workspaces.find((w) => w.id === id);
  const closed = organisations?.find((o) => o.company);
  const api = organisation && workspace && `/organisations/${organisation.id}/workspaces/${workspace.id}`;
  const watch = useTold(api);
  if (!me || !organisation || !workspace || !api)
    return (
      <Frame me={me} fault={fault || problem} link={['Workspaces', '/workspaces']}>
        {!organisations && !fault && !problem && <Moment />}
        {organisations && (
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
  const at = `/w/${workspace.id}`;
  return (
    <HereContext value={{ me, organisation, workspace, read, watch }}>
      <Shell
        link={Link}
        current={path}
        groups={[
          {
            title: 'Work',
            places: [
              { title: 'Overview', href: `${at}/overview`, icon: Dashboard },
              { title: 'Clients', href: `${at}/clients`, icon: Company },
              { title: 'Actions', href: `${at}/actions`, icon: Tasks },
              { title: 'Did it work?', href: `${at}/impact`, icon: Scales },
              { title: 'Revenue forecast', href: `${at}/forecast`, icon: Growth },
              { title: 'Reports', href: `${at}/reports`, icon: File },
              { title: 'Score one client', href: `${at}/score`, icon: Meter },
            ],
          },
          {
            title: 'Data',
            places: [
              { title: 'Sources', href: `${at}/sources`, icon: Database },
              { title: 'Data map', href: `${at}/map`, icon: LinkIcon },
              { title: 'Recipe', href: `${at}/recipe`, icon: Recipe },
              { title: 'Data health', href: `${at}/health`, icon: Inspect },
            ],
          },
          {
            title: 'Models',
            places: [
              { title: 'Train', href: `${at}/train`, icon: Chip },
              { title: 'Versions', href: `${at}/versions`, icon: Branch },
              { title: 'Scoring runs', href: `${at}/runs`, icon: History },
              { title: 'Monitoring', href: `${at}/monitor`, icon: Activity },
            ],
          },
          { title: 'Record', places: [{ title: 'Audit trail', href: `${at}/audit`, icon: Ledger }] },
          {
            title: 'Manage',
            places: [
              { title: 'Connections', href: `${at}/connections`, icon: Company },
              { title: 'HubSpot', href: `${at}/hubspot`, icon: Flow },
              { title: 'Developers', href: `${at}/developers`, icon: Code },
            ],
          },
          {
            title: 'Organisation',
            places: [
              { title: 'Team', href: `${at}/team`, icon: Users },
              { title: 'Sign-on and SCIM', href: `${at}/sign-on`, icon: Key },
            ],
          },
        ]}
        notice={problem && <Message tone="bad">{problem}</Message>}
        switchers={
          <Switcher
            name={workspace.name}
            note={organisation.name}
            items={[
              { heading: organisation.name },
              ...organisation.workspaces.map((w) => ({
                label: w.name,
                icon: w.id === id ? Check : Box,
                onSelect: () => router.push(`/w/${w.id}/overview`),
              })),
              'line' as const,
              ...(can(organisation.role, 'workspace')
                ? [{ label: 'New workspace', icon: Plus, onSelect: () => setAdding(organisation) }]
                : []),
              { label: 'All workspaces', icon: Dashboard, onSelect: () => router.push('/workspaces') },
            ]}
          />
        }
        tools={
          <>
            <Bell key={workspace.id} me={me} api={api} at={at} />
            <Menu
              button={{ kind: 'plain', icon: User, label: 'Your account' }}
              items={[
                { heading: me.name },
                { label: 'Your account', icon: User, onSelect: () => router.push('/account') },
                { label: 'Sign out', icon: LogOut, onSelect: signOut },
              ]}
            />
          </>
        }
      >
        {children}
      </Shell>
      <NewWorkspace me={me} organisation={adding} onClose={() => setAdding(undefined)} />
    </HereContext>
  );
}
