-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Row level security is on with no policies, so only the game's server (service key) can read or write.

create table if not exists quiz_plays (
  date text not null,
  player text not null,
  doc jsonb not null,
  created_at timestamptz not null default now(),
  primary key (date, player)
);

create table if not exists quiz_ratings (
  date text not null,
  asker text not null,
  doc jsonb not null,
  primary key (date, asker)
);

create table if not exists quiz_appeals (
  date text not null,
  cid text not null,
  answer text not null,
  doc jsonb,
  primary key (date, cid, answer)
);

create table if not exists quiz_judge (
  date text primary key,
  doc jsonb not null
);

create table if not exists quiz_scores (
  date text primary key,
  doc jsonb not null
);

create table if not exists quiz_locks (
  key text primary key,
  expires_at timestamptz not null
);

alter table quiz_plays enable row level security;
alter table quiz_ratings enable row level security;
alter table quiz_appeals enable row level security;
alter table quiz_judge enable row level security;
alter table quiz_scores enable row level security;
alter table quiz_locks enable row level security;
