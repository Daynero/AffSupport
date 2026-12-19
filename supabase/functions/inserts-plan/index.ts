import { servePaidStep } from '../_shared/paid-function.ts';
import { parseInsertsPlanRequest, planInsertsJob } from './handler.ts';

servePaidStep({
  // 400 phrases of 400 Cyrillic characters each fit; anything larger is not ours.
  maxBodyBytes: 512 * 1024,
  run: (body, deps) => planInsertsJob(parseInsertsPlanRequest(body), deps)
});
