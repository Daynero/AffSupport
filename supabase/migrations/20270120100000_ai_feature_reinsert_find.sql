-- Replace inserts in a finished video (088): the paid step that finds which pictures of a video are
-- inserts. One row in the register of paid features; the ledger and the job journal are shared.
insert into private.ai_features (id) values ('reinsert_find');
