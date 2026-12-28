'use client';
import { can } from '@churngrid/contract';
import { Head, Tabs } from '@churngrid/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useHere } from '../../../../lib/inside.tsx';
import { Digest } from './digest.tsx';
import { Monthly } from './monthly.tsx';

const TABS = [
  { id: 'digest', title: 'Weekly digest', content: <Digest /> },
  { id: 'monthly', title: 'Monthly report', content: <Monthly /> },
];

export function Screen() {
  const { organisation, to } = useHere();
  const router = useRouter();
  // In the address, because a notification leads to one of them
  const asked = useSearchParams().get('tab');
  const tab = TABS.some((t) => t.id === asked) ? (asked ?? '') : 'digest';
  return (
    <>
      <Head title="Reports">
        Emails and summaries for people who need the answer, not the detail.
        {!can(organisation.role, 'config') && ' Only Owners and Admins can change these settings.'}
      </Head>
      <Tabs
        label="Reports"
        value={tab}
        onChange={(id) => router.replace(to(`reports?tab=${id}`), { scroll: false })}
        tabs={TABS}
      />
    </>
  );
}
