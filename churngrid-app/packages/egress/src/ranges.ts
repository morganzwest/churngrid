import { BlockList, isIP } from 'node:net';

/** An IPv4 address written as IPv6. A range of these can mean every IPv4 address there is, so it is not taken. */
const MAPPED = new BlockList();
MAPPED.addSubnet('::ffff:0:0', 96, 'ipv6');

/** An address, or a range such as `203.0.113.0/24`, as Node understands it. Undefined if it is neither. */
function parts(text: string) {
  const [address = '', size, ...more] = text.split('/');
  const family = isIP(address);
  const longest = family === 6 ? 128 : 32;
  const prefix = size === undefined ? longest : /^\d{1,3}$/.test(size) ? Number(size) : Number.NaN;
  // An address with a zone, such as `fe80::1%eth0`, means nothing on another machine
  if (!family || address.includes('%') || more.length || !(prefix <= longest)) return undefined;
  return { address, prefix, type: family === 6 ? ('ipv6' as const) : ('ipv4' as const) };
}
export const isRange = (text: string) => {
  const r = parts(text);
  return r !== undefined && !(r.type === 'ipv6' && MAPPED.check(r.address, 'ipv6'));
};

/** Whether an address is one of these, or in one of the ranges. */
export function within(address: string | null, ranges: readonly string[]): boolean {
  const from = address === null ? undefined : parts(address);
  if (!from) return false;
  const type = MAPPED.check(from.address, from.type) ? 'ipv4' : from.type;
  const all = new BlockList();
  for (const range of ranges) {
    const r = parts(range);
    // `::/0` is every IPv6 address, and no IPv4 one
    if (r?.type === type) all.addSubnet(r.address, r.prefix, r.type);
  }
  return all.check(from.address, from.type);
}
