import { servePaidStep } from '../_shared/paid-function.ts';
import { findInsertsJob, parseReinsertFindJob } from './handler.ts';

servePaidStep({
  // 120 pictures of 48 KB each, and the little around them; anything larger is not ours.
  maxBodyBytes: 6 * 1024 * 1024,
  run: (body, deps) => findInsertsJob(parseReinsertFindJob(body), deps)
});
