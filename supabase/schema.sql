-- Physics Walkie-Talkie — Supabase tables.
-- Run once, and again after an update adds a table (existing data is kept):
-- Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- The "walkie_" prefix keeps these tables apart from any other project that
-- shares the same free Supabase database.

create table if not exists public.walkie_rooms (
  code      text primary key,             -- 4-character room frequency
  state     jsonb not null,               -- level, stars, times, seats
  saved_at  timestamptz not null default now()
);

create table if not exists public.walkie_exam_attempts (
  key            text primary key,        -- phase|ROOM|call sign
  phase          text not null check (phase in ('pre', 'post')),
  name           text not null,
  room_code      text,
  score          int  not null,
  total          int  not null,
  concept_score  int  not null,
  vocab_score    int  not null,
  retake         boolean not null default false,
  submitted_at   timestamptz not null,
  answers        jsonb not null default '[]'::jsonb
);

-- Finished campaigns for the time leaderboard.
create table if not exists public.walkie_leaderboard (
  key            text primary key,        -- ROOM|campaign start
  team           text not null,           -- call signs
  total_seconds  numeric not null,        -- sum of the best time per mission
  finished_at    timestamptz not null
);

-- Only the game server (service_role key) may read or write. With RLS on and no
-- policies, the public anon key sees nothing, so student answers stay private.
alter table public.walkie_rooms enable row level security;
alter table public.walkie_exam_attempts enable row level security;
alter table public.walkie_leaderboard enable row level security;

-- Pre/post side by side for each student: Table Editor -> walkie_exam_results
-- -> Export to CSV gives the research spreadsheet.
create or replace view public.walkie_exam_results
with (security_invoker = true) as
select
  coalesce(pre.room_code, post.room_code)       as room_code,
  coalesce(pre.name, post.name)                 as student,
  pre.score                                     as pre_score,
  post.score                                    as post_score,
  post.score - pre.score                        as gain,
  pre.concept_score                             as pre_concept,
  post.concept_score                            as post_concept,
  pre.vocab_score                               as pre_vocab,
  post.vocab_score                              as post_vocab,
  pre.submitted_at                              as pre_at,
  post.submitted_at                             as post_at
from (select * from public.walkie_exam_attempts where phase = 'pre') pre
full join (select * from public.walkie_exam_attempts where phase = 'post') post
  on  coalesce(pre.room_code, '') = coalesce(post.room_code, '')
  and lower(pre.name) = lower(post.name);
