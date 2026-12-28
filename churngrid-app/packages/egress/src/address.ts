import { BlockList, isIP } from 'node:net';
import type { PassageClaims } from '@churngrid/contract';

/** Whether this is an IP address, of either kind, and not a name. */
export const isAddress = (text: string) => isIP(text) !== 0;

/**
 * Which addresses ChurnGrid may connect to (SEC-21). It works from what is allowed, which is ordinary public
 * addresses, and refuses everything else, including anything it cannot read.
 */
type Range = [address: string, prefix: number];
const list = (ranges: Range[]) => {
  const all = new BlockList();
  for (const [address, prefix] of ranges) all.addSubnet(address, prefix, isIP(address) === 6 ? 'ipv6' : 'ipv4');
  return all;
};

const REFUSED_4 = list([
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared by providers, and one cloud's metadata
  ['127.0.0.0', 8], // this machine
  ['168.63.129.16', 32], // Azure's own service, on an address that looks public
  ['169.254.0.0', 16], // link-local, and most clouds' metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol use
  ['192.0.2.0', 24], // examples
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24], // 6to4 relays
  ['192.168.0.0', 16], // private
  ['192.175.48.0', 24],
  ['198.18.0.0', 15], // testing
  ['198.51.100.0', 24], // examples
  ['203.0.113.0', 24], // examples
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
]);
const PUBLIC_6 = list([['2000::', 3]]);
const REFUSED_6 = list([
  ['2001::', 23], // protocol use, with Teredo
  ['2001:db8::', 32], // examples
  ['2002::', 16], // 6to4, which carries an IPv4 address
  ['2620:4f:8000::', 48],
  ['3fff::', 20], // examples
]);
/** Never opened up, even by an installation that allows its own private network. */
const NEVER = list([
  ['0.0.0.0', 8],
  ['100.100.100.200', 32],
  ['127.0.0.0', 8],
  ['168.63.129.16', 32],
  ['169.254.0.0', 16],
  ['224.0.0.0', 3],
  ['fd00:ec2::254', 128],
  ['fd20:ce::254', 128],
]);
const PRIVATE = list([
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['fc00::', 7],
]);

/** An IPv6 address as 16 bytes. Undefined if it is not one. */
function bytesOf(address: string): number[] | undefined {
  if (isIP(address) !== 6 || address.includes('%')) return undefined;
  const last = address.slice(address.lastIndexOf(':') + 1);
  let text = address;
  if (last.includes('.')) {
    const [a = 0, b = 0, c = 0, d = 0] = last.split('.').map(Number);
    text = `${address.slice(0, -last.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [before = '', after] = text.split('::');
  const groups = (part: string) => (part === '' ? [] : part.split(':').map((g) => Number.parseInt(g, 16)));
  const head = groups(before);
  const tail = after === undefined ? [] : groups(after);
  const all = after === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
  return all.length === 8 ? all.flatMap((g) => [g >> 8, g & 255]) : undefined;
}

/** The IPv4 address written inside an IPv6 one, for the forms where the network would really connect to it. */
function inside(bytes: number[]): string | undefined {
  const starts = (...prefix: number[]) => prefix.every((b, i) => bytes[i] === b);
  const zeros = Array(10).fill(0);
  const mapped = starts(...zeros, 255, 255);
  const compatible = starts(...zeros, 0, 0);
  const translated = starts(0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0);
  return mapped || compatible || translated ? bytes.slice(12).join('.') : undefined;
}

export class AddressRules {
  readonly #allowed = new BlockList();
  /** `allow` names private ranges for a self-hosted installation. It comes from its own configuration, never a screen. */
  constructor(allow: string[] = []) {
    for (const range of allow) {
      const [address = '', size = '', ...more] = range.split('/');
      const family = isIP(address);
      const prefix = Number(size);
      const type = family === 6 ? 'ipv6' : 'ipv4';
      const wide = family === 6 ? prefix < 7 : prefix < 8;
      if (!family || !/^\d+$/.test(size) || more.length || wide || !PRIVATE.check(address, type))
        throw new Error(`Only a private range can be allowed, such as 10.20.0.0/16. This is not one: ${range}`);
      // Both ends must be private, or a wide size would let in more than the private range it touches
      if (![firstOf(address, prefix), lastOf(address, prefix)].every((end) => PRIVATE.check(end, type)))
        throw new Error(`This range reaches past the private one: ${range}`);
      this.#allowed.addSubnet(address, prefix, type);
    }
  }

  ok(address: string): boolean {
    const family = isIP(address);
    if (family === 4) {
      if (NEVER.check(address)) return false;
      return !REFUSED_4.check(address) || this.#allowed.check(address);
    }
    const bytes = bytesOf(address);
    if (!bytes) return false;
    const four = inside(bytes);
    if (four) return this.ok(four);
    if (NEVER.check(address, 'ipv6')) return false;
    if (this.#allowed.check(address, 'ipv6')) return true;
    return PUBLIC_6.check(address, 'ipv6') && !REFUSED_6.check(address, 'ipv6');
  }
}

const edge = (address: string, prefix: number, end: 0 | 0xff): string => {
  const six = isIP(address) === 6;
  const bytes = six ? (bytesOf(address) ?? []) : address.split('.').map(Number);
  const all = bytes.map((b, i) => {
    const free = 0xff >> Math.min(8, Math.max(0, prefix - i * 8));
    return (b & ~free) | (free & end);
  });
  if (!six) return all.join('.');
  return Array.from({ length: 8 }, (_, i) => (((all[i * 2] ?? 0) << 8) | (all[i * 2 + 1] ?? 0)).toString(16)).join(':');
};
const firstOf = (address: string, prefix: number) => edge(address, prefix, 0);
const lastOf = (address: string, prefix: number) => edge(address, prefix, 0xff);

/** Ports that are never a database: web, mail, remote sign-in, file sharing and machine control (SEC-22). */
const NOT_A_DATABASE = new Set([
  1080, 1723, 2049, 2375, 2376, 2379, 3000, 3128, 3389, 4444, 5000, 5601, 5985, 5986, 6000, 6443, 8000, 8008, 8080,
  8081, 8088, 8443, 8500, 8888, 9000, 9090, 9200, 9443, 10250,
]);
export function portOk(use: PassageClaims['use'], port: number): boolean {
  // Looking up a name opens no connection
  if (use === 'names') return false;
  if (use === 'web') return port === 443 || port === 8443;
  // The installation's own mail server, over TLS. Port 25 has none and is left out
  if (use === 'mail') return port === 465 || port === 587 || port === 2465 || port === 2587;
  if (use === 'storage') return port === 443 || (port >= 1024 && ![2375, 2376, 3389, 6443, 10250].includes(port));
  return port >= 1024 && port <= 65_535 && !NOT_A_DATABASE.has(port) && !(port >= 5900 && port < 6000);
}
