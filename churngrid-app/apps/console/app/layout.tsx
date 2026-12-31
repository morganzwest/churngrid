import '@churngrid/ui/styles.css';
import { KeepFocus, THEME_SCRIPT, Toasts } from '@churngrid/ui';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: { default: 'ChurnGrid', template: '%s · ChurnGrid' },
  robots: { index: false, follow: false },
};

export default async function Layout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    // The script below sets the theme before React arrives, so the two differ on purpose
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed text of our own, with the page's nonce */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Toasts>{children}</Toasts>
        <KeepFocus />
      </body>
    </html>
  );
}
