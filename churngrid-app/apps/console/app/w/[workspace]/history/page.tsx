import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Screen } from './screen.tsx';

export const metadata: Metadata = { title: 'History' };
export default function Page() {
  return (
    <Suspense>
      <Screen />
    </Suspense>
  );
}
