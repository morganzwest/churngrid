import { S3Client } from '@aws-sdk/client-s3';

/** The one place a storage client is made. No endpoint means Amazon S3 itself. */
export function connectStorage(options: {
  endpoint?: string;
  region: string;
  keyId: string;
  secret: string;
}): S3Client {
  return new S3Client({
    region: options.region,
    credentials: { accessKeyId: options.keyId, secretAccessKey: options.secret },
    ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
    // Otherwise the checksum of an empty file is signed into every address a job is given to write to.
    // Our own encryption already notices a changed byte
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}
