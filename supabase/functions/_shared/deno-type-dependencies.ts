// The local Supabase CLI mounts external modules from runtime imports only.
// Deno also resolves @deno-types/@ts-self-types while constructing its graph.
// Keep these generated declaration modules in both graphs; they emit no code.
import '../../../packages/shared/dist/team/contract.d.ts';
import '../../../packages/shared/dist/team/transport.d.ts';
import '../../../packages/shared/dist/team/material-category.d.ts';
import '../../../packages/shared/dist/team/catalog-images.d.ts';

import '../../../packages/shared/dist/team/catalog-video-foreground.d.ts';
import '../../../packages/shared/dist/team/catalog-video-r2.d.ts';
import '../../../packages/shared/dist/team/catalog-publication-source.d.ts';
import '../../../packages/shared/dist/team/catalog-global-images.d.ts';
import '../../../packages/shared/dist/team/catalog-global-alias.d.ts';
import '../../../packages/shared/dist/team/transcript-translation.d.ts';
// 064: the launch assistant and credits.
import '../../../packages/shared/dist/team/ai-credits.d.ts';
import '../../../packages/shared/dist/team/assistant.d.ts';
import '../../../packages/shared/dist/team/assistant-apply.d.ts';
import '../../../packages/shared/dist/team/launches/defaults-merge.d.ts';
import '../../../packages/shared/dist/team/launches/fields.d.ts';
import '../../../packages/shared/dist/team/launches/naming.d.ts';
// 064: the assistant's money tools read the Accounts report.
import '../../../packages/shared/dist/team/agent-finance.d.ts';
import '../../../packages/shared/dist/team/agent-finance-report.d.ts';
// 073: the catalog image optimizer and the R2 worker strip metadata on the way out.
import '../../../packages/shared/dist/media-file-names.d.ts';
import '../../../packages/shared/dist/media-metadata.d.ts';
// 057: the space bucket client, the read grant and the storage journal.
import '../../../packages/shared/dist/team/space-storage.d.ts';
import '../../../packages/shared/dist/team/space-storage-md5.d.ts';
import '../../../packages/shared/dist/team/space-read-grant.d.ts';
// 057: the space's transcripts and reads, and the re-stitch settings and variation sets of an
// R2 catalog (phase 4a).
import '../../../packages/shared/dist/team/transcript.d.ts';
import '../../../packages/shared/dist/team/space-read.d.ts';
// Public share links of R2 files (share-links): the read side the space-storage function imports.
import '../../../packages/shared/dist/team/space-share-read.d.ts';
import '../../../packages/shared/dist/team/space-share-clean.d.ts';
import '../../../packages/shared/dist/team/space-share-refusal.d.ts';
import '../../../packages/shared/dist/team/restitch.d.ts';
import '../../../packages/shared/dist/team/catalog-video-set.d.ts';
// Auto-inserts: the folder plan.
import '../../../packages/shared/dist/inserts.d.ts';
import '../../../packages/shared/dist/inserts-captions.d.ts';
import '../../../packages/shared/dist/inserts-ask.d.ts';
import '../../../packages/shared/dist/clip-looks.d.ts';
// 086/088: the shared tail video pool and its ready copies; the re-insert search question.
import '../../../packages/shared/dist/team/tail-pool.d.ts';
import '../../../packages/shared/dist/team/tail-copies.d.ts';
import '../../../packages/shared/dist/reinsert-ask.d.ts';
// The Studio's shadow subtitles: the question and its price.
import '../../../packages/shared/dist/studio-shadow.d.ts';
// 097: the landing editor's questions and the model they are about.
import '../../../packages/shared/dist/landing-editor/types.d.ts';
import '../../../packages/shared/dist/landing-editor/template.d.ts';
import '../../../packages/shared/dist/landing-editor/edits.d.ts';
import '../../../packages/shared/dist/landing-editor/size.d.ts';
import '../../../packages/shared/dist/landing-editor/view.d.ts';
import '../../../packages/shared/dist/landing-editor/project.d.ts';
import '../../../packages/shared/dist/landing-editor/ask.d.ts';
// 097: the landing editor asks whether the caller has a bought space.
import '../../../packages/shared/dist/team/tariffs.d.ts';
import '../../../packages/shared/dist/team/recovery.d.ts';
// The mcp function: a Launch from an agent's words.
import '../../../packages/shared/dist/team/launches.d.ts';
import '../../../packages/shared/dist/team/launches/creative-patch.d.ts';
import '../../../packages/shared/dist/team/launches/persistence.d.ts';
