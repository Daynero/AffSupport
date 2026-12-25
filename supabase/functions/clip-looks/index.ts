import { AwsClient } from 'npm:aws4fetch@1.0.20';
import { servePaidStep } from '../_shared/paid-function.ts';
import { readSpaceR2Config, SpaceR2 } from '../_shared/r2-space.ts';
import { clipLooksJob, parseClipLooksJob } from './handler.ts';

/** The bucket of this environment, where the hover sprites are; null until R2_SPACE_* are set. */
function spaceBucket(): SpaceR2 | null {
  const config = readSpaceR2Config(key => Deno.env.get(key));
  if (!config) return null;
  return new SpaceR2(
    config,
    new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto'
    }),
    (input, init) => fetch(input, init)
  );
}

servePaidStep({
  // A few ids and nothing else: the pictures are read from the bucket, never sent by the page.
  maxBodyBytes: 8 * 1024,
  run: (body, deps) => clipLooksJob(parseClipLooksJob(body), { ...deps, bucket: spaceBucket() })
});
