import { servePaidStep } from '../_shared/paid-function.ts';
import { createFakeClient, isFakeMode } from '../transcript-translate/fake-provider.ts';
import { parseStudioTranslateJob, studioTranslateJob } from './handler.ts';

servePaidStep({
  // SHADOW_ASK's 60 000 characters are at most 240 KB, and as many again for their escapes.
  maxBodyBytes: 512 * 1024,
  run: (body, deps) => studioTranslateJob(parseStudioTranslateJob(body), deps),
  standIn: () => {
    const mode = Deno.env.get('SOTY_TRANSLATION_PROVIDER');
    return isFakeMode(mode) ? createFakeClient(mode) : null;
  }
});
