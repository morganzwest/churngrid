import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Screen } from './screen.tsx';

export const metadata: Metadata = { title: 'Compare versions' };
export default function Page() {
  return (
    <Suspense>
      <Screen />
    </Suspense>
  );
}
