-- Connect 4 Game: the skill used by online matches (api/match.js), 0 to 1
-- with 1 the best, or null when this browser has no ranked history here.
-- Paste into the Supabase SQL editor and run. Safe to run again.
--
-- A leaderboard row has no client_key of its own, but each row points at the
-- game it was submitted for, and that game's host_key is the browser that
-- started it. host_key is also the one that submits a computer game and a
-- network game's Red side, so those wins link to a browser; a Yellow win in
-- a network game was submitted from the guest's browser and does not.
--
-- The measure is this browser's best linked score, as a percentile of every
-- name's best score on the leaderboard (connect4_leaderboard_best): the share
-- of names it beats, counting a tie as half. Higher scores are better.
create or replace function connect4_match_skill(p_client_key text)
returns real
language sql
stable
as $$
  with mine as (
    select max(l.score) as best
    from connect4_leaderboard l
    join connect4_games g on g.id = l.game_id
    where g.host_key = p_client_key
      and (g.mode = 'computer' or l.side = 'r')
  )
  select (
    (count(*) filter (where b.score < mine.best))
    + 0.5 * (count(*) filter (where b.score = mine.best))
  )::real / nullif(count(*), 0)
  from mine, connect4_leaderboard_best b
  where mine.best is not null
  group by mine.best;
$$;

revoke all on function connect4_match_skill(text) from public, anon, authenticated;
grant execute on function connect4_match_skill(text) to service_role;
