import { servePaidStep } from '../_shared/paid-function.ts';
import { createFakeClient, isFakeMode } from './fake-provider.ts';
import { landingTextJob, parseLandingTextJob } from './handler.ts';

servePaidStep({
  // A full question of pictures: LANDING_PICTURES_PER_ASK × LANDING_PICTURE_MAX_CHARS is 3.75 MiB.
  maxBodyBytes: 4 * 1024 * 1024,
  run: (body, deps) => landingTextJob(parseLandingTextJob(body), deps),
  standIn: () => {
    const mode = Deno.env.get('SOTY_LANDING_TEXT_PROVIDER');
    return isFakeMode(mode) ? createFakeClient(mode) : null;
  }
});
