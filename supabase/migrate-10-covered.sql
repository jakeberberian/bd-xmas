-- "I'm covering the whole gift" on group gifts.
-- Run once in Supabase > SQL Editor.
alter table claims add column if not exists covered boolean not null default false;
