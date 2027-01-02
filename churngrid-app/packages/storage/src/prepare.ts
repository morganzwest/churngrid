import { CreateBucketCommand, HeadBucketCommand, type S3Client } from '@aws-sdk/client-s3';

/** Whether storage answers, and holds this bucket. */
export const bucketAnswers = (s3: S3Client, Bucket: string): Promise<boolean> =>
  s3.send(new HeadBucketCommand({ Bucket }), { abortSignal: AbortSignal.timeout(5000) }).then(
    () => true,
    () => false,
  );

/**
 * Makes the buckets if they are not there. The one for anchors has object lock, which can only be set at the start. The
 * one for notes must not have it, because those hold IDs of people who were erased and have to go one day.
 */
export async function prepareBuckets(
  s3: S3Client,
  names: { files: string; anchors: string; notes?: string },
): Promise<void> {
  for (const [Bucket, ObjectLockEnabledForBucket] of [
    [names.files, false],
    [names.anchors, true],
    ...(names.notes ? [[names.notes, false] as const] : []),
  ] as const) {
    if (!(await bucketAnswers(s3, Bucket)))
      await s3.send(new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket }));
  }
}
