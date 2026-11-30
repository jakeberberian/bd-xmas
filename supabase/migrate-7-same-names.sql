-- Lets two people share a first name. Run once in Supabase > SQL Editor.
alter table people add column if not exists label text;
update people set label = name where label is null;
