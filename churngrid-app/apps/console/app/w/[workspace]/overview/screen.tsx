'use client';
import { Card, Empty, Head } from '@churngrid/ui';
import { Database } from 'lucide-react';
import { useHere } from '../../../../lib/inside.tsx';

/** Phase 2 gives a workspace its first source, and T5.4 fills this page. Until then it says so. */
export function Screen() {
  const { workspace } = useHere();
  return (
    <>
      <Head title="Overview">{workspace.about || 'Value at risk, and who to contact first.'}</Head>
      <Card>
        <Empty icon={Database} title="No data yet">
          This workspace is ready, but connecting a source has not been built yet. It is the next part of ChurnGrid to
          be made.
        </Empty>
      </Card>
    </>
  );
}
