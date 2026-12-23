import { servePaidStep } from '../_shared/paid-function.ts';
import { createFakeClient, isFakeMode } from './fake-provider.ts';
import { landingTextJob, parseLandingTextJob } from './handler.ts';

servePaidStep({
  // One question's text is far smaller; the room is for a block repeated on hundreds of pages.
  maxBodyBytes: 4 * 1024 * 1024,
  run: (body, deps) => landingTextJob(parseLandingTextJob(body), deps),
  standIn: () => {
    const mode = Deno.env.get('SOTY_LANDING_TEXT_PROVIDER');
    return isFakeMode(mode) ? createFakeClient(mode) : null;
  }
});
