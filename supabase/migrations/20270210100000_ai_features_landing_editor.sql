-- The landing editor (097): two paid steps. `landing_analyze` finds the names and prices of a landing
-- and declines new ones; `landing_translate` translates its text. Two rows in the register of paid
-- features; the ledger and the job journal are shared.
insert into private.ai_features (id) values ('landing_analyze'), ('landing_translate');
