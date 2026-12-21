-- Feature 094: «Редагувати таблицю» (catalog-sheet) leaves the knowledge guide. The window is
-- gone (091, wave 5); «Змінити вміст» (catalog-content) took its place. The foreign keys of
-- knowledge_videos and knowledge_guide_progress have no cascade, so their rows for the place go
-- first. Idempotent: applying it twice changes nothing.

begin;

delete from public.knowledge_guide_progress where place = 'catalog-sheet';
delete from public.knowledge_videos where place = 'catalog-sheet';
delete from public.knowledge_places where place = 'catalog-sheet';

commit;
