import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandOutput,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { AnchorStore, Head } from '@churngrid/ledger';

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
  /**
   * Reads the first version of each. Object lock stops a version from being removed, but not a newer one from being
   * written over it or a marker from hiding it, so the newest is exactly the one not to trust.
   */
  async read(since?: Date): Promise<{ at: Date; heads: Head[] }[]> {
    const first = new Map<string, { id: string; at: number }>();
    // The names sort by time, so the list can begin at the first of the days asked for
    let marker: { KeyMarker?: string; VersionIdMarker?: string } | undefined = since
      ? { KeyMarker: `anchors/${since.toISOString().slice(0, 10)}` }
      : {};
    while (marker) {
      const page: ListObjectVersionsCommandOutput = await this.#s3.send(
        new ListObjectVersionsCommand({ Bucket: this.#bucket, Prefix: 'anchors/', ...marker }),
      );
      for (const { Key, VersionId, LastModified } of page.Versions ?? []) {
        if (!Key || !VersionId || !LastModified) continue;
        const known = first.get(Key);
        // Newest comes first, so of two written in the same second the later one listed is the older
        if (!known || LastModified.getTime() <= known.at) first.set(Key, { id: VersionId, at: LastModified.getTime() });
      }
      marker = page.IsTruncated
        ? {
            ...(page.NextKeyMarker ? { KeyMarker: page.NextKeyMarker } : {}),
            ...(page.NextVersionIdMarker ? { VersionIdMarker: page.NextVersionIdMarker } : {}),
          }
        : undefined;
    }
    const all = [...first].sort(([a], [b]) => (a < b ? -1 : 1));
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
