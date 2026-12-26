import { type Argon2Parameters, argon2, randomBytes, timingSafeEqual } from 'node:crypto';

export type PasswordCost = Pick<Argon2Parameters, 'memory' | 'passes' | 'parallelism' | 'tagLength'>;
/** 64 MB and three passes for each guess: about a tenth of a second here, and expensive on rented hardware. */
export const FULL_COST: PasswordCost = { memory: 65_536, passes: 3, parallelism: 1, tagLength: 32 };

// Each one holds 64 MB, so a flood of sign-ins waits its turn and does not fill the memory
const AT_ONCE = 4;
const MOST_WAITING = 200;
let busy = 0;
const waiting: (() => void)[] = [];
/** Too many people are signing in at this moment. */
export class TooBusy extends Error {
  override readonly name = 'TooBusy';
}
async function work(password: string, nonce: Buffer, cost: PasswordCost): Promise<Buffer> {
  if (busy >= AT_ONCE) {
    if (waiting.length >= MOST_WAITING) throw new TooBusy();
    await new Promise<void>((go) => waiting.push(go));
  } else busy++;
  try {
    return await new Promise((done, fail) =>
      argon2('argon2id', { message: password.normalize('NFKC'), nonce, ...cost }, (error, hash) =>
        error ? fail(error) : done(hash),
      ),
    );
  } finally {
    const next = waiting.shift();
    // The place is handed over, so the count stays the same
    if (next) next();
    else busy--;
  }
}
const text = (b: Buffer) => b.toString('base64').replaceAll('=', '');
const SHAPE = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** Saves and checks passwords. An installation always uses the full cost. Only tests ask for less, to finish sooner. */
export class Passwords {
  readonly #cost: PasswordCost;
  readonly #nobody: Promise<string>;
  constructor(cost: PasswordCost = FULL_COST) {
    this.#cost = cost;
    // Checked when there is nobody to check, so that an unknown email costs the same time (FR-17)
    this.#nobody = this.hash(randomBytes(16).toString('hex'));
    this.#nobody.catch(() => {});
  }

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = await work(password, salt, this.#cost);
    const { memory, passes, parallelism } = this.#cost;
    return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${text(salt)}$${text(hash)}`;
  }

  async check(password: string, stored: string | null | undefined): Promise<boolean> {
    const [, memory, passes, parallelism, salt = '', hash = ''] = (stored ?? (await this.#nobody)).match(SHAPE) ?? [];
    if (!hash) throw new Error('The stored password cannot be read');
    const expected = Buffer.from(hash, 'base64');
    const got = await work(password, Buffer.from(salt, 'base64'), {
      memory: Number(memory),
      passes: Number(passes),
      parallelism: Number(parallelism),
      tagLength: expected.length,
    });
    return timingSafeEqual(got, expected) && Boolean(stored);
  }
}

export const SHORTEST = 12;
export const LONGEST = 200;
/** What is wrong with a new password, in words for the person choosing it. Undefined when nothing is. */
export async function passwordFault(
  password: string,
  email: string,
  breached: (password: string) => Promise<boolean>,
): Promise<string | undefined> {
  if ([...password].length < SHORTEST) return `Use at least ${SHORTEST} characters. A few unrelated words work well.`;
  if (password.length > LONGEST) return `Use at most ${LONGEST} characters.`;
  if (new Set(password.toLowerCase()).size < 5) return 'Use more different characters.';
  const name = email.split('@')[0] ?? '';
  if (name.length >= 4 && password.toLowerCase().includes(name)) return 'Leave your email address out of it.';
  if (await breached(password))
    return 'This password is in a list of stolen passwords. Choose one you have not used before.';
  return undefined;
}
