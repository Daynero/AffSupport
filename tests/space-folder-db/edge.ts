// The edge function as the proofs run it: the code that Deno runs, in the process of the test, with the
// database of the job and an R2 that is not real. One module, so that both sides know the same errors.
export { TeamFunctionError } from '../../supabase/functions/_shared/errors.ts';
export { handleSpaceFolder } from '../../supabase/functions/space-folder/handler.ts';
export {
  importSpaceReadGrantKey,
  verifySpaceReadGrant
} from '../../packages/shared/dist/team/space-read-grant.js';
export {
  spaceContentId,
  spacePartCount,
  spacePartRange
} from '../../packages/shared/dist/team/space-storage.js';
