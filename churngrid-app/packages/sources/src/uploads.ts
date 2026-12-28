import { createHash } from 'node:crypto';
import { Fault, type FileChoices, FileProfile, newId, type Refusal } from '@churngrid/contract';
import { and, asc, count, eq, gt, ne, schema, sql, type Tx } from '@churngrid/db';
import { enqueue, job } from '@churngrid/queue';
import type { Arriving } from '@churngrid/storage';
import type { Parts, Workspace } from './parts.ts';
import { gone, wrong } from './wrong.ts';

const { uploads, uploadPieces } = schema;
type Upload = typeof uploads.$inferSelect;
export const LARGEST = 5 * 1024 ** 3;
/** Whole pieces of the encrypted file, and more than the 5 MB that storage asks for. */
export const PIECE = 8 * 1024 * 1024;
/** In one workspace, before any of them is used. */
const MOST_WAITING = 20;
const MOST_LOOKS = 100;

const arriving = (u: Upload): Arriving => ({
  item: { kind: 'upload', upload: u.id },
  upload: u.storage,
  version: u.keyVersion,
  salt: u.salt,
});

export interface UploadState {
  id: string;
  name: string;
  size: number;
  status: Upload['status'];
  progress: number;
  choices: FileChoices;
  problem: Refusal | null;
  found: FileProfile | null;
}

/** Files on their way in. Each belongs to the person who sends it, and is gone after a day. */
export class Uploads {
  readonly #o: Pick<Parts, 'db' | 'store'>;
  constructor(o: Pick<Parts, 'db' | 'store'>) {
    this.#o = o;
  }

  /** Starts, or finds the one that was broken off. `have` are the pieces that are already here. */
  async start(
    tenant: Workspace,
    file: { name: string; size: number; modified: number },
  ): Promise<{ id: string; piece: number; have: number[] }> {
    const name = file.name.trim().slice(-200);
    if (!name) throw wrong('file', 'The file needs a name.');
    if (file.size === 0) throw wrong('file', 'This file is empty.');
    if (file.size > LARGEST) throw wrong('file', 'This file is larger than 5 GB, which is the most for one file.');
    const known = await this.#in(tenant, async (tx) => {
      const [same] = await tx
        .select()
        .from(uploads)
        .where(
          and(
            eq(uploads.person, tenant.actor.id),
            eq(uploads.name, name),
            eq(uploads.size, file.size),
            eq(uploads.modified, file.modified),
            eq(uploads.status, 'sending'),
            gt(uploads.expiresAt, sql`now()`),
          ),
        );
      if (same) return { id: same.id, piece: same.piece, have: (await arrived(tx, same.id)).map((p) => p.number) };
      const [waiting] = await tx.select({ n: count() }).from(uploads).where(ne(uploads.status, 'used'));
      if ((waiting?.n ?? 0) >= MOST_WAITING)
        throw new Fault(
          'too-many-requests',
          'Too many files are waiting in this workspace. Finish or close one first.',
        );
      return undefined;
    });
    if (known) return known;
    const id = newId('upload');
    const begun = await this.#o.store.begin(tenant, { kind: 'upload', upload: id });
    await this.#in(tenant, (tx) =>
      tx.insert(uploads).values({
        id,
        orgId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        person: tenant.actor.id,
        name,
        size: file.size,
        modified: file.modified,
        piece: PIECE,
        storage: begun.upload,
        keyVersion: begun.version,
        salt: begun.salt,
      }),
    );
    return { id, piece: PIECE, have: [] };
  }

  /** One piece, in any order and as often as the connection needs. */
  async piece(tenant: Workspace, id: string, number: number, bytes: Uint8Array): Promise<void> {
    const fingerprint = createHash('sha256').update(bytes).digest();
    const changed = () =>
      wrong('file', 'This file was changed while it was being sent. Save it, then choose it again.');
    const found = await this.#in(tenant, async (tx) => {
      const upload = await mine(tx, tenant, id);
      if (upload.status !== 'sending') throw changed();
      const from = number * upload.piece;
      if (from >= upload.size || bytes.length !== Math.min(upload.piece, upload.size - from)) throw changed();
      await tx
        .insert(uploadPieces)
        .values({ orgId: tenant.orgId, workspaceId: tenant.workspaceId, uploadId: id, number, fingerprint })
        .onConflictDoNothing();
      const [kept] = await tx.select().from(uploadPieces).where(at(id, number));
      // Written down before anything is encrypted, so that one place never holds two different pieces
      if (!kept || !fingerprint.equals(kept.fingerprint)) throw changed();
      return { upload, from, here: kept.receipt !== null };
    });
    if (found.here) return;
    const { upload, from } = found;
    const last = from + bytes.length === upload.size;
    const receipt = await this.#o.store.add(tenant, arriving(upload), { number, from, bytes, last });
    await this.#in(tenant, (tx) => tx.update(uploadPieces).set({ receipt }).where(at(id, number)));
  }

  /** Puts the pieces together and asks for a first look. Asking twice does it once. */
  async finish(tenant: Workspace, id: string): Promise<void> {
    const { upload, receipts } = await this.#in(tenant, async (tx) => {
      const upload = await mine(tx, tenant, id);
      return { upload, receipts: (await arrived(tx, id)).flatMap((p) => p.receipt ?? []) };
    });
    if (upload.status !== 'sending') return;
    if (receipts.length !== Math.ceil(upload.size / upload.piece))
      throw wrong('file', 'Some of the file has not arrived yet.');
    await this.#o.store.finish(tenant, arriving(upload), receipts);
    await this.#in(tenant, (tx) => this.#look(tx, tenant, upload, {}, ['sending']));
  }

  /** Reads the file again with what somebody corrected in the preview (FR-38). */
  async again(tenant: Workspace, id: string, choices: FileChoices): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const upload = await mine(tx, tenant, id);
      if (upload.look >= MOST_LOOKS) throw new Fault('too-many-requests', 'Add the file again to try something else.');
      if (!(await this.#look(tx, tenant, upload, choices, ['ready', 'refused'])))
        throw new Fault('not-allowed', 'This file is being read at the moment.');
    });
  }

  async state(tenant: Workspace, id: string): Promise<UploadState> {
    const { upload, progress } = await this.#in(tenant, async (tx) => {
      const upload = await mine(tx, tenant, id);
      return { upload, progress: upload.jobId ? ((await job(tx, upload.jobId))?.progress ?? 0) : 0 };
    });
    const { name, size, status, choices, problem } = upload;
    const found = status === 'ready' ? await lookOf(this.#o, tenant, upload) : null;
    return { id, name, size, status, progress, choices, problem, found };
  }

  /** Somebody thought better of it. A file that a source is made from stays until it has been copied. */
  async drop(tenant: Workspace, id: string): Promise<void> {
    const upload = await this.#in(tenant, (tx) => mine(tx, tenant, id));
    if (upload.status !== 'used') await removeUpload(this.#o, tenant, upload);
  }

  async #look(tx: Tx, tenant: Workspace, u: Upload, choices: FileChoices, from: Upload['status'][]): Promise<boolean> {
    const look = u.look + 1;
    if (!from.includes(u.status)) return false;
    const jobId = await enqueue(tx, tenant, {
      kind: 'look',
      refs: { upload: u.id, look },
      requestKey: `${u.id}/${look}`,
    });
    // Two requests at once both reach here. The second changes nothing, and its job is the same one
    await tx
      .update(uploads)
      .set({ status: 'looking', look, choices, jobId, problem: null })
      .where(and(eq(uploads.id, u.id), eq(uploads.look, u.look)));
    return true;
  }
  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
}

const at = (id: string, number: number) => and(eq(uploadPieces.uploadId, id), eq(uploadPieces.number, number));
const arrived = async (tx: Tx, id: string) =>
  (await tx.select().from(uploadPieces).where(eq(uploadPieces.uploadId, id)).orderBy(asc(uploadPieces.number))).filter(
    (p) => p.receipt !== null,
  );
/** An upload is private to the person who sends it, until it is a source. */
export async function mine(tx: Tx, tenant: Workspace, id: string): Promise<Upload> {
  const [upload] = await tx
    .select()
    .from(uploads)
    .where(and(eq(uploads.id, id), eq(uploads.person, tenant.actor.id), gt(uploads.expiresAt, sql`now()`)));
  if (!upload) throw gone();
  return upload;
}

/** It is no longer anybody's to change or drop, and it is deleted within a day whatever happens. */
export async function useUpload(tx: Tx, id: string): Promise<void> {
  const taken = await tx
    .update(uploads)
    .set({ status: 'used', expiresAt: sql`now() + interval '24 hours'` })
    .where(and(eq(uploads.id, id), eq(uploads.status, 'ready')))
    .returning({ id: uploads.id });
  if (!taken[0]) throw new Fault('not-allowed', 'This file was already used. Add it again.');
}
/** It has done its work. */
export const forgetUpload = (tx: Tx, id: string) =>
  tx.update(uploads).set({ expiresAt: sql`now()` }).where(eq(uploads.id, id));

/** What the latest look found. */
export async function lookOf(o: Pick<Parts, 'store'>, tenant: Workspace, u: Upload): Promise<FileProfile> {
  const bytes = await o.store.readAll(tenant, { kind: 'look', of: u.id, number: u.look });
  return FileProfile.parse(JSON.parse(bytes.toString('utf8')));
}

export async function removeUpload(o: Pick<Parts, 'db' | 'store'>, tenant: Workspace, upload: Upload): Promise<void> {
  // The files first. If this stops half way, the row is still there to say what is left
  if (upload.status === 'sending') await o.store.giveUp(tenant, arriving(upload));
  await o.store.removeUpload(tenant, upload.id);
  await o.db.withTenant(tenant, (tx) => tx.delete(uploads).where(eq(uploads.id, upload.id)));
}
