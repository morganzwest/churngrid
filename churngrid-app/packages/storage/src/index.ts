import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { FilePass } from '@churngrid/contract';
import type { Db, Tenant } from '@churngrid/db';
import type { Vault } from '@churngrid/vault';
import {
  DamagedFile,
  decrypt,
  encrypt,
  encryptPart,
  type FileKey,
  HEADER,
  header,
  locate,
  PIECE,
  readHeader,
  unlock,
} from './format.ts';
import { batchFolder, copyFolder, folderOf, type Item, looksFolder, pathOf, runFolder } from './path.ts';

export { LockedAnchors } from './anchors.ts';
export { connectStorage } from './connect.ts';
export { DamagedFile, decrypt, encrypt, HEADER, readHeader } from './format.ts';
export { Mirror, stamp, stamped } from './mirror.ts';
export {
  isShutOut,
  NOTE_KINDS,
  NoteCopies,
  type NoteKind,
  type NoteName,
  NoteShelf,
  nameOfNote,
  readNoteName,
} from './notes.ts';
export { type Item, PARTS } from './path.ts';
export { bucketAnswers, prepareBuckets } from './prepare.ts';

export class NoSuchFile extends Error {
  override readonly name = 'NoSuchFile';
}
export class AlreadyThere extends Error {
  override readonly name = 'AlreadyThere';
}

/** The file is another one now, because a record was erased from it while it was being read. */
export class Replaced extends Error {
  override readonly name = 'Replaced';
}

/** A file that arrives in parts, perhaps over days. All of it can be written down between them: it holds no key. */
export interface Arriving {
  item: Item;
  /** The storage's own name for it. */
  upload: string;
  version: number;
  salt: Uint8Array;
}
const missing = (error: unknown) =>
  error instanceof S3ServiceException && (error.name === 'NoSuchUpload' || error.$metadata.httpStatusCode === 404);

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

  /**
   * Never replaces a file, unless a record is erased from it. Whoever reads then has the old one or the new one, and no
   * mixture. Gives back the fingerprint and size of what was put in, before encryption.
   */
  async write(
    tenant: Tenant,
    item: Item,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    how?: { replace: boolean },
  ): Promise<{ fingerprint: string; size: number }> {
    const path = pathOf(tenant, item);
    // The key is fetched first, so that no transaction stays open during a long upload
    const file = await this.#newKey(tenant, path);
    const hash = createHash('sha256');
    let size = 0;
    async function* counted() {
      for await (const chunk of source instanceof Uint8Array ? [source] : source) {
        hash.update(chunk);
        size += chunk.length;
        yield chunk;
      }
    }
    // Anything that fails on the way, including the source, removes the parts already sent
    const upload = new Upload({
      client: this.#s3,
      params: {
        Bucket: this.#bucket,
        Key: path,
        Body: Readable.from(encrypt(counted(), file), { objectMode: false, highWaterMark: PIECE }),
        ...(how?.replace ? {} : { IfNoneMatch: '*' }),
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
    return (await this.open(tenant, item)).read(from, length);
  }

  /** A file to read parts of, without asking for its key each time. Only for as long as one answer or a short memory. */
  async open(
    tenant: Tenant,
    item: Item,
  ): Promise<{ size: number; read(from: number, length: number): Promise<Buffer> }> {
    const path = pathOf(tenant, item);
    const { key, encryptedSize, tag } = await this.#open(tenant, path);
    return {
      size: locate(encryptedSize, 0, 0).size,
      read: async (from, length) => {
        const at = locate(encryptedSize, from, length);
        const { body } = await this.#get(path, `bytes=${at.start}-${at.end - 1}`, tag);
        return this.#part(body, key, at, length);
      },
    };
  }

  async #part(
    body: AsyncIterable<Uint8Array>,
    key: Uint8Array,
    at: ReturnType<typeof locate>,
    length: number,
  ): Promise<Buffer> {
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
  async pass(tenant: Tenant, item: Item, seconds = 900): Promise<FilePass> {
    const path = pathOf(tenant, item);
    const { key, encryptedSize } = await this.#open(tenant, path);
    const url = await getSignedUrl(this.#s3, new GetObjectCommand({ Bucket: this.#bucket, Key: path }), {
      expiresIn: seconds,
    });
    const { size } = locate(encryptedSize, 0, 0);
    return { url, key: Buffer.from(key).toString('base64'), size, headers: {} };
  }

  /** Lets a job write this one file, once. It cannot read it back, or replace one that is there. */
  async passToWrite(tenant: Tenant, item: Item, seconds = 3600): Promise<FilePass> {
    const [pass] = await this.passesToWrite(tenant, [item], seconds);
    if (!pass) throw new Error('The pass was not made');
    return pass;
  }

  /** The same for many files at once. `replace` is for a file that a record is erased from, and for nothing else. */
  async passesToWrite(
    tenant: Tenant,
    items: Item[],
    seconds = 3600,
    { replace } = { replace: false },
  ): Promise<FilePass[]> {
    const once = replace ? {} : { IfNoneMatch: '*' };
    const paths = items.map((item) => pathOf(tenant, item));
    const files = await this.#newKeys(tenant, paths);
    return Promise.all(
      files.map(async ({ path, ...file }) => ({
        url: await getSignedUrl(this.#s3, new PutObjectCommand({ Bucket: this.#bucket, Key: path, ...once }), {
          expiresIn: seconds,
          unhoistableHeaders: new Set(['if-none-match']),
        }),
        key: Buffer.from(file.key).toString('base64'),
        start: header(file).toString('base64'),
        headers: (replace ? {} : { 'if-none-match': '*' }) as Record<string, string>,
      })),
    );
  }

  /** Starts a file that arrives in parts. Nothing can be read until `finish`. */
  async begin(tenant: Tenant, item: Item): Promise<Arriving> {
    const path = pathOf(tenant, item);
    const { version, salt } = await this.#newKey(tenant, path);
    const { UploadId } = await this.#s3.send(new CreateMultipartUploadCommand({ Bucket: this.#bucket, Key: path }));
    if (!UploadId) throw new Error('Storage did not start the file');
    return { item, upload: UploadId, version, salt };
  }

  /**
   * Adds part `number`, counted from 0, which begins at `from`. Sending the same part twice is safe, and sending
   * another in its place is not: both would be encrypted with one nonce. Whoever calls this makes sure of that.
   */
  async add(
    tenant: Tenant,
    file: Arriving,
    part: { number: number; from: number; bytes: Uint8Array; last: boolean },
  ): Promise<string> {
    const path = pathOf(tenant, file.item);
    const key = await this.#db.withTenant(tenant, (tx) =>
      this.#vault.fileKey(tx, tenant.orgId, file.version, path, file.salt),
    );
    const { ETag } = await this.#s3.send(
      new UploadPartCommand({
        Bucket: this.#bucket,
        Key: path,
        UploadId: file.upload,
        PartNumber: part.number + 1,
        Body: encryptPart({ version: file.version, salt: file.salt, key }, part.from, part.bytes, part.last),
      }),
    );
    if (!ETag) throw new Error('Storage did not keep the part');
    return ETag;
  }

  /** Puts the parts together. `receipts` are what `add` gave, in order. Asking again after it worked is safe. */
  async finish(tenant: Tenant, file: Arriving, receipts: string[]): Promise<void> {
    const path = pathOf(tenant, file.item);
    await this.#s3
      .send(
        new CompleteMultipartUploadCommand({
          Bucket: this.#bucket,
          Key: path,
          UploadId: file.upload,
          MultipartUpload: { Parts: receipts.map((ETag, i) => ({ ETag, PartNumber: i + 1 })) },
        }),
      )
      .catch(async (error) => {
        if (!missing(error)) throw error;
        // Its parts are gone, because the file is already whole. If it is not there either, this throws
        await this.#open(tenant, path);
      });
  }

  /** Forgets the parts of a file that was never finished. */
  async giveUp(tenant: Tenant, file: Arriving): Promise<void> {
    await this.#s3
      .send(
        new AbortMultipartUploadCommand({
          Bucket: this.#bucket,
          Key: pathOf(tenant, file.item),
          UploadId: file.upload,
        }),
      )
      .catch((error) => {
        if (!missing(error)) throw error;
      });
  }

  /** Whether storage answers, for a health check. */
  async ready(): Promise<void> {
    await this.#s3.send(new ListObjectsV2Command({ Bucket: this.#bucket, MaxKeys: 1 }));
  }

  async remove(tenant: Tenant, item: Item): Promise<void> {
    const path = pathOf(tenant, item);
    await this.#removeAll(path, (one) => one === path);
  }

  /** Everything one copy wrote, or one table of it. Later copies may still use its parts. */
  async removeCopy(tenant: Tenant, snapshot: string, table?: string): Promise<number> {
    return this.#removeAll(copyFolder(tenant, snapshot, table));
  }

  /** What no other copy needs of one table of a copy. `used` is asked about each part, and with null about their list. */
  async removeUnused(
    tenant: Tenant,
    snapshot: string,
    table: string,
    used: (part: number | null) => boolean,
  ): Promise<number> {
    return this.#removeAll(copyFolder(tenant, snapshot, table), (path) => {
      const part = /part-(\d+)\.parquet$/.exec(path)?.[1];
      return !used(part === undefined ? null : Number(part));
    });
  }

  /** An upload and everything that was found in it. */
  async removeUpload(tenant: Tenant, upload: string): Promise<void> {
    await this.remove(tenant, { kind: 'upload', upload });
    await this.removeLooks(tenant, upload);
  }

  /** What was found in an upload or a database. It quotes a few rows of it. */
  async removeLooks(tenant: Tenant, of: string): Promise<void> {
    const folder = looksFolder(tenant, of);
    await this.#giveUpAll(folder);
    await this.#removeAll(folder);
  }

  /** Whatever a scoring run has written. */
  async removeRun(tenant: Tenant, run: string): Promise<void> {
    await this.#removeAll(runFolder(tenant, run));
  }

  /** Records that were sent together, and their answers. */
  async removeBatch(tenant: Tenant, batch: string): Promise<void> {
    const folder = batchFolder(tenant, batch);
    await this.#giveUpAll(folder);
    await this.#removeAll(folder);
  }

  /** Whoever wrote a file may have died half way, and its parts are in no list of files. */
  async #giveUpAll(Prefix: string): Promise<void> {
    let after: { KeyMarker?: string | undefined; UploadIdMarker?: string | undefined } = {};
    for (let more = true; more; ) {
      const page = await this.#s3.send(new ListMultipartUploadsCommand({ Bucket: this.#bucket, Prefix, ...after }));
      for (const { Key, UploadId } of page.Uploads ?? [])
        if (Key?.startsWith(Prefix))
          await this.#s3
            .send(new AbortMultipartUploadCommand({ Bucket: this.#bucket, Key, UploadId }))
            .catch((error) => {
              if (!missing(error)) throw error;
            });
      after = { KeyMarker: page.NextKeyMarker, UploadIdMarker: page.NextUploadIdMarker };
      more = page.IsTruncated === true && after.KeyMarker !== undefined;
    }
  }

  /** Every file of a workspace, and the parts of those that were never finished. Gives back how many files there were. */
  async removeWorkspace(tenant: Tenant): Promise<number> {
    const folder = folderOf(tenant);
    await this.#giveUpAll(folder);
    return this.#removeAll(folder);
  }

  async #removeAll(prefix: string, which: (path: string) => boolean = () => true): Promise<number> {
    let removed = 0;
    for (let after: string | undefined; ; ) {
      const page = await this.#s3.send(
        new ListObjectsV2Command({ Bucket: this.#bucket, Prefix: prefix, ...(after ? { StartAfter: after } : {}) }),
      );
      const paths = (page.Contents ?? []).flatMap((o) => o.Key ?? []);
      if (paths.length === 0) return removed;
      after = paths.at(-1);
      const Objects = paths.filter(which).map((Key) => ({ Key }));
      if (Objects.length === 0) continue;
      const done = await this.#s3.send(
        new DeleteObjectsCommand({ Bucket: this.#bucket, Delete: { Objects, Quiet: true } }),
      );
      if (done.Errors?.length) throw new Error(`${done.Errors.length} files could not be removed`);
      removed += Objects.length;
    }
  }

  async #open(tenant: Tenant, path: string) {
    const { body, encryptedSize, tag } = await this.#get(path, `bytes=0-${HEADER - 1}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    return { key: await this.#key(tenant, path, Buffer.concat(chunks)), encryptedSize, tag };
  }

  async #newKey(tenant: Tenant, path: string): Promise<FileKey> {
    const [file] = await this.#newKeys(tenant, [path]);
    if (!file) throw new Error('The key was not made');
    return file;
  }

  #newKeys(tenant: Tenant, paths: string[]): Promise<(FileKey & { path: string })[]> {
    return this.#db.withTenant(tenant, async (tx) => {
      const version = await this.#vault.currentVersion(tx, tenant.orgId);
      const files = [];
      for (const path of paths) {
        const salt = Uint8Array.from(randomBytes(32));
        files.push({ path, version, salt, key: await this.#vault.fileKey(tx, tenant.orgId, version, path, salt) });
      }
      return files;
    });
  }

  #key(tenant: Tenant, path: string, start: Buffer): Promise<Uint8Array> {
    const { version, salt } = readHeader(start);
    return this.#db.withTenant(tenant, (tx) => this.#vault.fileKey(tx, tenant.orgId, version, path, salt));
  }

  /** With a `tag` it has to be the very file that had it. */
  async #get(path: string, Range?: string, tag?: string) {
    const answer = await this.#s3
      .send(
        new GetObjectCommand({
          Bucket: this.#bucket,
          Key: path,
          ...(Range ? { Range } : {}),
          ...(tag ? { IfMatch: tag } : {}),
        }),
      )
      .catch((error) => {
        if (missing(error)) throw new NoSuchFile(path);
        if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) throw new Replaced(path);
        throw error;
      });
    if (!answer.Body) throw new DamagedFile();
    return {
      body: answer.Body as unknown as AsyncIterable<Uint8Array>,
      encryptedSize: Number(answer.ContentRange?.split('/')[1] ?? answer.ContentLength),
      tag: answer.ETag,
    };
  }
}
