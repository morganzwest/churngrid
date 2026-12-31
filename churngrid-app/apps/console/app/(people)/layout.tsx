import { Logo, ThemeButton } from '@churngrid/ui';
import type { ReactNode } from 'react';

// Always the same squares. They are only a picture, and stand for no real client
const TONES =
  '000100200000010000|010000000102000300|000020001000012010|100000010000300101|000100000020010400|002000100000102010'
    .split('|')
    .join('')
    .padEnd(162, '000010000200000000000000');

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <section>
        <main className="in">
          <div className="brand">
            <Logo />
            <span className="grow">ChurnGrid</span>
            <ThemeButton />
          </div>
          {children}
        </main>
      </section>
      <aside aria-label="About ChurnGrid">
        <h2>See which clients may leave, and why, while there is still time to act</h2>
        <div className="dots" aria-hidden="true">
          {[...TONES].map((tone, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a picture that never changes
            <i key={i} className={tone === '0' ? undefined : `r${tone}`} />
          ))}
        </div>
        <p>
          Each square is one client. Those at risk stand out, each score comes with its reasons, and every score can be
          traced to the data and the version that made it.
        </p>
      </aside>
    </div>
  );
}
