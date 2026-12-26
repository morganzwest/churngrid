import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { componentsOn } from './on.ts';
import { Screen } from './screen.tsx';

export const metadata: Metadata = { title: 'Components' };

export default async function Page() {
  await connection();
  if (!componentsOn()) notFound();
  return <Screen />;
}
