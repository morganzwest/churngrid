import { CreateBucketCommand, HeadBucketCommand, type S3Client } from '@aws-sdk/client-s3';

/** Makes the two buckets if they are not there. The one for anchors has object lock, which can only be set at the start. */
export async function prepareBuckets(s3: S3Client, names: { files: string; anchors: string }): Promise<void> {
  for (const [Bucket, ObjectLockEnabledForBucket] of [
    [names.files, false],
    [names.anchors, true],
  ] as const) {
    const there = await s3.send(new HeadBucketCommand({ Bucket })).then(
      () => true,
      () => false,
    );
    if (!there) await s3.send(new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket }));
  }
}
