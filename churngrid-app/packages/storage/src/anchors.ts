import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandOutput,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { AnchorStore, Head } from '@churngrid/ledger';

/**
 * The first version of each file in a bucket. Object lock stops a version from being removed, but not a newer one from
 * being written over it or a marker from hiding it, so the newest is exactly the one not to trust.
 */
export async function firstVersions(s3: S3Client, Bucket: string, since?: Date) {
  const first = new Map<string, { id: string; at: number; size: number }>();
  // The names sort by time, so the list can begin at the first of the days asked for
  let marker: { KeyMarker?: string; VersionIdMarker?: string } | undefined = since
    ? { KeyMarker: `anchors/${since.toISOString().slice(0, 10)}` }
    : {};
  while (marker) {
    const page: ListObjectVersionsCommandOutput = await s3.send(
      new ListObjectVersionsCommand({ Bucket, Prefix: 'anchors/', ...marker }),
    );
    for (const { Key, VersionId, LastModified, Size = 0 } of page.Versions ?? []) {
      if (!Key || !VersionId || !LastModified) continue;
      const [known, at] = [first.get(Key), LastModified.getTime()];
      // Newest comes first, so of two written in the same second the later one listed is the older
      if (!known || at <= known.at) first.set(Key, { id: VersionId, at, size: Size });
    }
    marker = page.IsTruncated
      ? {
          ...(page.NextKeyMarker ? { KeyMarker: page.NextKeyMarker } : {}),
          ...(page.NextVersionIdMarker ? { VersionIdMarker: page.NextVersionIdMarker } : {}),
        }
      : undefined;
  }
  return first;
}

/**
 * Fingerprints of the audit chains in a bucket with object lock. Until they expire nobody can change or remove one,
 * the storage account's own administrator included (FR-110). They hold no text and no names, so they are not encrypted.
 */
export class LockedAnchors implements AnchorStore {
  readonly #s3: S3Client;
  readonly #bucket: string;
  readonly #days: number;
  constructor(options: { s3: S3Client; bucket: string; days: number }) {
    this.#s3 = options.s3;
    this.#bucket = options.bucket;
    this.#days = options.days;
  }
  async write(at: Date, heads: Head[]): Promise<void> {
    await this.#s3.send(
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: `anchors/${at.toISOString()}.json`,
        Body: JSON.stringify({ at, heads }),
        ContentType: 'application/json',
        // Amazon asks for one with every locked file
        ChecksumAlgorithm: 'SHA256',
        ObjectLockMode: 'COMPLIANCE',
        ObjectLockRetainUntilDate: new Date(at.getTime() + this.#days * 86_400_000),
      }),
    );
  }
  async read(since?: Date): Promise<{ at: Date; heads: Head[] }[]> {
    const all = [...(await firstVersions(this.#s3, this.#bucket, since))].sort(([a], [b]) => (a < b ? -1 : 1));
    const found: { at: Date; heads: Head[] }[] = [];
    // Twenty at a time, because there is one for every hour
    for (let i = 0; i < all.length; i += 20)
      found.push(
        ...(await Promise.all(
          all.slice(i, i + 20).map(async ([Key, { id }]) => {
            const answer = await this.#s3.send(new GetObjectCommand({ Bucket: this.#bucket, Key, VersionId: id }));
            const { at, heads } = JSON.parse((await answer.Body?.transformToString()) ?? '');
            return { at: new Date(at), heads };
          }),
        )),
      );
    return found;
  }
}
