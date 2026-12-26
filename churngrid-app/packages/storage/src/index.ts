import { createHash, randomBytes } from 'node:crypto';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  type S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Db, Tenant } from '@churngrid/db';
import type { Vault } from '@churngrid/vault';
import { DamagedFile, decrypt, encrypt, HEADER, locate, PIECE, readHeader, unlock } from './format.ts';
import { folderOf, type Item, pathOf } from './path.ts';

export { S3Client } from '@aws-sdk/client-s3';
export { LockedAnchors } from './anchors.ts';
export { DamagedFile } from './format.ts';
export { type Item, PARTS } from './path.ts';

export class NoSuchFile extends Error {
  override readonly name = 'NoSuchFile';
}
export class AlreadyThere extends Error {
  override readonly name = 'AlreadyThere';
}

/** What a job needs to open one file: an address that ends in minutes, and a key that opens nothing else. */
export interface Pass {
  url: string;
  key: string;
  size: number;
}

/** Files, encrypted with the organisation's own key before they leave this process. */
export class Store {
  readonly #s3: S3Client;
  readonly #bucket: string;
  readonly #vault: Vault;
  readonly #db: Db;
  constructor(options: { s3: S3Client; bucket: string; vault: Vault; db: Db }) {
    this.#s3 = options.s3;
    this.#bucket = options.bucket;
    this.#vault = options.vault;
    this.#db = options.db;
  }

  /** Never replaces a file. Gives back the fingerprint and size of what was put in, before encryption. */
  async write(
    tenant: Tenant,
    item: Item,
    source: Uint8Array | AsyncIterable<Uint8Array>,
  ): Promise<{ fingerprint: string; size: number }> {
    const path = pathOf(tenant, item);
    const salt = Uint8Array.from(randomBytes(32));
    // The keys are fetched first, so that no transaction stays open during a long upload
    const file = await this.#db.withTenant(tenant, async (tx) => {
      const version = await this.#vault.currentVersion(tx, tenant.orgId);
      return { version, salt, key: await this.#vault.fileKey(tx, tenant.orgId, version, path, salt) };
    });
    const hash = createHash('sha256');
    let size = 0;
    async function* counted() {
      for await (const chunk of source instanceof Uint8Array ? [source] : source) {
        hash.update(chunk);
        size += chunk.length;
        yield chunk;
      }
    }
    const { Readable } = await import('node:stream');
    // Anything that fails on the way, including the source, removes the parts already sent
    const upload = new Upload({
      client: this.#s3,
      params: {
        Bucket: this.#bucket,
        Key: path,
        Body: Readable.from(encrypt(counted(), file), { objectMode: false, highWaterMark: PIECE }),
        IfNoneMatch: '*',
      },
      queueSize: 3,
    });
    await upload.done().catch((error) => {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) throw new AlreadyThere(path);
      throw error;
    });
    return { fingerprint: hash.digest('hex'), size };
  }

  async *read(tenant: Tenant, item: Item): AsyncGenerator<Buffer> {
    const path = pathOf(tenant, item);
    const { body } = await this.#get(path);
    const source = body[Symbol.asyncIterator]();
    // The start of the file says which key opens the rest
    let start = Buffer.alloc(0);
    while (start.length < HEADER) {
      const next = await source.next();
      if (next.done) throw new DamagedFile();
      start = Buffer.concat([start, next.value]);
    }
    const key = await this.#key(tenant, path, start.subarray(0, HEADER));
    async function* rest() {
      yield start.subarray(HEADER);
      for (let next = await source.next(); !next.done; next = await source.next()) yield next.value;
    }
    yield* decrypt(rest(), key);
  }

  /** The whole file at once, for small ones. `most` stops a file that is larger than expected. */
  async readAll(tenant: Tenant, item: Item, most = 64 * 1024 * 1024): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of this.read(tenant, item)) {
      size += part.length;
      if (size > most) throw new RangeError('This file is larger than expected');
      parts.push(part);
    }
    return Buffer.concat(parts, size);
  }

  /** One part of a file, reading only the pieces it is in. */
  async readPart(tenant: Tenant, item: Item, from: number, length: number): Promise<Buffer> {
    const path = pathOf(tenant, item);
    const { key, encryptedSize } = await this.#open(tenant, path);
    const at = locate(encryptedSize, from, length);
    const { body } = await this.#get(path, `bytes=${at.start}-${at.end - 1}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== at.end - at.start) throw new DamagedFile();
    const open: Buffer[] = [];
    for (let i = 0; i * (PIECE + 16) < bytes.length; i++) {
      const number = at.first + i;
      open.push(unlock(key, number, number === at.count - 1, bytes.subarray(i * (PIECE + 16), (i + 1) * (PIECE + 16))));
    }
    return Buffer.concat(open).subarray(at.skip, at.skip + length);
  }

  /** Lets a job read this one file for a few minutes, and nothing else. */
  async pass(tenant: Tenant, item: Item, seconds = 900): Promise<Pass> {
    const path = pathOf(tenant, item);
    const { key, encryptedSize } = await this.#open(tenant, path);
    const url = await getSignedUrl(this.#s3, new GetObjectCommand({ Bucket: this.#bucket, Key: path }), {
      expiresIn: seconds,
    });
    return { url, key: Buffer.from(key).toString('base64'), size: locate(encryptedSize, 0, 0).size };
  }

  async remove(tenant: Tenant, item: Item): Promise<void> {
    await this.#removeAll(pathOf(tenant, item), true);
  }

  /** Every file of a workspace. Gives back how many there were. */
  async removeWorkspace(tenant: Tenant): Promise<number> {
    return this.#removeAll(folderOf(tenant), false);
  }

  async #removeAll(prefix: string, exactly: boolean): Promise<number> {
    let removed = 0;
    for (;;) {
      const page = await this.#s3.send(new ListObjectsV2Command({ Bucket: this.#bucket, Prefix: prefix }));
      const Objects = (page.Contents ?? []).filter((o) => !exactly || o.Key === prefix).map(({ Key }) => ({ Key }));
      if (Objects.length === 0) return removed;
      const done = await this.#s3.send(
        new DeleteObjectsCommand({ Bucket: this.#bucket, Delete: { Objects, Quiet: true } }),
      );
      if (done.Errors?.length) throw new Error(`${done.Errors.length} files could not be removed`);
      removed += Objects.length;
    }
  }

  async #open(tenant: Tenant, path: string) {
    const { body, encryptedSize } = await this.#get(path, `bytes=0-${HEADER - 1}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    return { key: await this.#key(tenant, path, Buffer.concat(chunks)), encryptedSize };
  }

  #key(tenant: Tenant, path: string, start: Buffer): Promise<Uint8Array> {
    const { version, salt } = readHeader(start);
    return this.#db.withTenant(tenant, (tx) => this.#vault.fileKey(tx, tenant.orgId, version, path, salt));
  }

  async #get(path: string, Range?: string) {
    const answer = await this.#s3
      .send(new GetObjectCommand({ Bucket: this.#bucket, Key: path, ...(Range ? { Range } : {}) }))
      .catch((error) => {
        if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) throw new NoSuchFile(path);
        throw error;
      });
    if (!answer.Body) throw new DamagedFile();
    return {
      body: answer.Body as unknown as AsyncIterable<Uint8Array>,
      encryptedSize: Number(answer.ContentRange?.split('/')[1] ?? answer.ContentLength),
    };
  }
}
