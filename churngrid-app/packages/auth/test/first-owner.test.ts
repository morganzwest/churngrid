import { describe, expect, it } from 'vitest';
import { start } from './start.ts';

describe('the first Owner of an installation', () => {
  const form = { organisation: ' Harbour IT Support ', name: 'Marta Ellis', email: 'Marta@Harbour.example' };
  const secretOf = (link: string) => link.match(/^https:\/\/churngrid\.example\/reset#(\S+)$/)?.[1] ?? '';
  const choose = async (a: Awaited<ReturnType<typeof start>>, link: string) =>
    a.auth.reset(secretOf(link), 'otter candle bridge 42', a.from());

  it('chooses a password with the link, without any email, and owns the organisation', async () => {
    const a = await start();
    expect(await a.auth.nobodyYet()).toBe(true);
    const link = await a.auth.firstOwner(form);
    expect((await a.post()).length).toBe(0);
    await choose(a, link);
    const { session } = await a.signIn('marta@harbour.example');
    const [org] = await a.auth.organisations.list(session, a.from());
    expect(org).toMatchObject({ name: 'Harbour IT Support', role: 'owner' });
    expect(await a.trail(org?.id ?? '')).toContain('org.created: Organisation created');
    await expect(choose(a, link)).rejects.toThrow('This link has been used');
  });

  it('is made only once, so nobody who can run the command later gets in with it', async () => {
    const a = await start();
    await choose(a, await a.auth.firstOwner(form));
    expect(await a.auth.nobodyYet()).toBe(false);
    await expect(a.auth.firstOwner({ ...form, email: 'other@harbour.example' })).rejects.toThrow('has an account here');
    const b = await start();
    await b.join();
    await expect(b.auth.firstOwner(form)).rejects.toThrow('has an account here');
  });

  it('can put a mistake right until somebody has come in, and the first link then opens nothing', async () => {
    const a = await start();
    const first = await a.auth.firstOwner({ ...form, organisation: 'Harbor', email: 'marta@harbor.example' });
    const second = await a.auth.firstOwner(form);
    await expect(choose(a, first)).rejects.toThrow('This link has been used');
    // Whoever has the address that was mistyped cannot ask for a link of their own either
    await a.auth.forgot({ email: 'marta@harbor.example' }, a.from());
    expect((await a.post()).length).toBe(0);
    await choose(a, second);
    const { session } = await a.signIn('marta@harbour.example');
    const all = await a.auth.organisations.list(session, a.from());
    expect(all.map((o) => o.name)).toEqual(['Harbour IT Support']);
  });

  it('has a link for a day, and says what is wrong with a form', async () => {
    const a = await start();
    const { faults } = await a.fault(a.auth.firstOwner({ organisation: '', name: ' ', email: 'marta' }));
    expect(faults.map((f) => f.field)).toEqual(['organisation', 'name', 'email']);
    const link = await a.auth.firstOwner(form);
    a.pass(24 * 60 + 1);
    await expect(choose(a, link)).rejects.toThrow('This link has been used or is too old');
    await choose(a, await a.auth.firstOwner(form));
  });
});
