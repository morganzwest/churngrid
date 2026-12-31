import { Head } from '@churngrid/ui';
import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Nothing here' };
export default function NotFound() {
  return (
    <main className="page narrow">
      <Head title="Nothing here">This page does not exist, or you cannot see it. Check the address.</Head>
      <div className="row">
        <Link className="btn primary" href="/workspaces">
          See your workspaces
        </Link>
      </div>
    </main>
  );
}
