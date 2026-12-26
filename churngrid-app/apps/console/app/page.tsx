import { Empty } from '@churngrid/ui';
import { Hammer } from 'lucide-react';
import { redirect } from 'next/navigation';
import { componentsOn } from './components/on.ts';

/** Signing in arrives with T1.1. Until then there is only one screen to go to. */
export default function Home() {
  if (componentsOn()) redirect('/components');
  return (
    <main className="page">
      <Empty icon={Hammer} title="Not ready yet">
        Signing in has not been built yet.
      </Empty>
    </main>
  );
}
