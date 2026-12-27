import { createCipheriv, createDecipheriv } from 'node:crypto';

/**
 * An encrypted file. `python/service` reads and writes the same thing, and one shared example proves it.
 *
 *   4 bytes   "CGF1"
 *   4 bytes   version of the organisation's key, highest byte first
 *   32 bytes  random salt. Together with the path it gives this file a key of its own
 *   then      pieces of 65,536 bytes, each encrypted with AES-256-GCM and followed by its 16-byte tag
 *
 * A piece's nonce is 7 zero bytes, its number, and 1 for the last piece or 0. No key is used for two files, so no nonce
 * ever repeats, and a piece that was moved, removed, repeated or added cannot be opened. The path is part of the key,
 * so a file that was moved cannot be opened either.
 */
export const PIECE = 65_536;
const TAG = 16;
export const HEADER = 40;
const MAGIC = Buffer.from('CGF1');

export class DamagedFile extends Error {
  override readonly name = 'DamagedFile';
  constructor() {
    super('This file is damaged or does not belong here');
  }
}

export interface FileKey {
  version: number;
  salt: Uint8Array;
  key: Uint8Array;
}

export function header(file: Pick<FileKey, 'version' | 'salt'>): Buffer {
  const bytes = Buffer.alloc(HEADER);
  MAGIC.copy(bytes);
  bytes.writeUInt32BE(file.version, 4);
  bytes.set(file.salt, 8);
  return bytes;
}
export function readHeader(bytes: Buffer): Pick<FileKey, 'version' | 'salt'> {
  if (bytes.length < HEADER || !bytes.subarray(0, 4).equals(MAGIC)) throw new DamagedFile();
  return { version: bytes.readUInt32BE(4), salt: Uint8Array.from(bytes.subarray(8, HEADER)) };
}

function nonce(number: number, last: boolean): Buffer {
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32BE(number, 7);
  bytes[11] = last ? 1 : 0;
  return bytes;
}
function lock(key: Uint8Array, number: number, last: boolean, piece: Uint8Array): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, nonce(number, last));
  return Buffer.concat([cipher.update(piece), cipher.final(), cipher.getAuthTag()]);
}
export function unlock(key: Uint8Array, number: number, last: boolean, piece: Uint8Array): Buffer {
  if (piece.length < TAG) throw new DamagedFile();
  const open = createDecipheriv('aes-256-gcm', key, nonce(number, last), { authTagLength: TAG });
  open.setAuthTag(piece.subarray(-TAG));
  try {
    return Buffer.concat([open.update(piece.subarray(0, -TAG)), open.final()]);
  } catch {
    throw new DamagedFile();
  }
}

/** Cuts a stream into pieces of one size and says which is the last. An empty stream has one empty piece. */
async function* pieces(
  source: AsyncIterable<Uint8Array>,
  size: number,
): AsyncGenerator<{ piece: Buffer; last: boolean }> {
  let waiting: Uint8Array[] = [];
  let have = 0;
  for await (const chunk of source) {
    waiting.push(chunk);
    have += chunk.length;
    if (have <= size) continue;
    // A full piece is only sent on once more has arrived, because until then it may be the last
    let all = Buffer.concat(waiting, have);
    while (all.length > size) {
      yield { piece: all.subarray(0, size), last: false };
      all = all.subarray(size);
    }
    waiting = [all];
    have = all.length;
  }
  yield { piece: Buffer.concat(waiting, have), last: true };
}

export async function* encrypt(source: AsyncIterable<Uint8Array>, file: FileKey): AsyncGenerator<Buffer> {
  yield header(file);
  let number = 0;
  for await (const { piece, last } of pieces(source, PIECE)) yield lock(file.key, number++, last, piece);
}

/** Some of a file's pieces on their own, for one that arrives in parts. Every part but the last has whole pieces. */
export function encryptPart(file: FileKey, from: number, bytes: Uint8Array, last: boolean): Buffer {
  if (from % PIECE !== 0 || (!last && (bytes.length === 0 || bytes.length % PIECE !== 0)))
    throw new RangeError('A part is made of whole pieces');
  const out = from === 0 ? [header(file)] : [];
  let at = 0;
  do {
    const end = Math.min(bytes.length, at + PIECE);
    out.push(lock(file.key, (from + at) / PIECE, last && end === bytes.length, bytes.subarray(at, end)));
    at = end;
  } while (at < bytes.length);
  return Buffer.concat(out);
}

/** Gives out only what has been checked. Whoever reads it must reach the end before trusting that it is whole. */
export async function* decrypt(source: AsyncIterable<Uint8Array>, key: Uint8Array): AsyncGenerator<Buffer> {
  let number = 0;
  for await (const { piece, last } of pieces(source, PIECE + TAG)) yield unlock(key, number++, last, piece);
}

/** Where the bytes asked for are inside the encrypted file, so that a small part can be read on its own. */
export function locate(encryptedSize: number, from: number, length: number) {
  const body = encryptedSize - HEADER;
  const count = Math.max(1, Math.ceil(body / (PIECE + TAG)));
  const size = body - count * TAG;
  if (size < 0 || from < 0 || length < 0 || from + length > size) throw new RangeError('Outside the file');
  const first = Math.min(Math.floor(from / PIECE), count - 1);
  const lastPiece = length === 0 ? first : Math.floor((from + length - 1) / PIECE);
  return {
    size,
    first,
    count,
    start: HEADER + first * (PIECE + TAG),
    end: Math.min(encryptedSize, HEADER + (lastPiece + 1) * (PIECE + TAG)),
    skip: from - first * PIECE,
  };
}
