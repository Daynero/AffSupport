-- Feature 094: one more place in the knowledge guide — «Змінити вміст» (091, wave 5: links, prices
-- and texts across catalogs). «Редагувати таблицю» (catalog-sheet) stays: progress and a video
-- already set for it are kept. Idempotent: applying it twice changes nothing.

begin;

insert into public.knowledge_places (place) values ('catalog-content')
on conflict (place) do nothing;

commit;
