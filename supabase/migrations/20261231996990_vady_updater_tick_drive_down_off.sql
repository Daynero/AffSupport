-- The owner does not serve Google (Drive) spaces: «Оновлювач каталогів пів години без Drive» can
-- only be noise now. The class stays defined (its check and dossier are kept), it is switched off:
-- a pass runs enabled classes only, so it neither reports nor spends time. Switch it back on with
-- `update private.vady_classes set enabled = true where class = 'catalog.updater_tick_drive_down'`.
--
-- Additive: one data change in an existing table. Rollback: ROLLBACK.md.
begin;

update private.vady_classes set enabled = false where class = 'catalog.updater_tick_drive_down';

commit;
