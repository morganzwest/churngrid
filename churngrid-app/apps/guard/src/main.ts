/** The outbound guard as a program. The only container with a way out. */
import { makeGuard } from '@churngrid/egress';
import { TokenChecker } from '@churngrid/tokens';

const publicKey = process.env.CHURNGRID_TOKEN_PUBLIC_KEY;
if (!publicKey) throw new Error('Set CHURNGRID_TOKEN_PUBLIC_KEY');
const guard = makeGuard({
  checker: new TokenChecker(publicKey),
  allow: (process.env.CHURNGRID_ALLOW_PRIVATE ?? '').split(',').flatMap((range) => range.trim() || []),
  log: (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
});
guard.listen(Number(process.env.CHURNGRID_PORT ?? 8080));
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    guard.close();
    guard.closeAllConnections();
    process.exit(0);
  });
