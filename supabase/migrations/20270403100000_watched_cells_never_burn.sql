-- Чарунки for a watched video (20270401100000) never burn; what the referral program gives does, after
-- three months (20270326100000). Both are rows of one wallet, and only the last day tells them apart: the
-- atlas pays past `ai_grant_bonus_cells`, so its rows have none. Here that is a rule of the wallet and not
-- a habit of one function: a payout of the atlas with a last day is refused, loudly.

-- It takes a table people pay through: rather fail and be run again than hold everyone up behind one lock.
set lock_timeout = '1950ms';

alter table private.ai_credit_bonuses
  add constraint ai_credit_bonuses_watched_stay_check
  check (expires_on is null or note is null or note not like 'atlas video %');

reset lock_timeout;
