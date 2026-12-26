import type { ReactNode } from 'react';
import { Inside } from '../../../lib/inside.tsx';

export default function Layout({ children }: { children: ReactNode }) {
  return <Inside>{children}</Inside>;
}
