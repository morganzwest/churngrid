import { createHash } from 'node:crypto';

/**
 * Asks Have I Been Pwned whether a password has been stolen. Only the first five characters of its fingerprint are
 * sent, which hundreds of other passwords share, and the answer is padded so that its size says nothing (FR-13).
 */
export const breachedList =
  (get: (url: string, headers: Record<string, string>) => Promise<string>, log?: (event: string) => void) =>
  async (password: string): Promise<boolean> => {
    const hash = createHash('sha1').update(password).digest('hex').toUpperCase();
    try {
      const list = await get(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, { 'add-padding': 'true' });
      return list.split(/\r?\n/).some((line) => {
        const [rest, times] = line.split(':');
        return rest === hash.slice(5) && Number(times) > 0;
      });
    } catch {
      // Nobody should be kept out because another service is down. The other rules still hold
      log?.('breached-list-unreachable');
      return false;
    }
  };
