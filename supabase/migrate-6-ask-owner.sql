-- Ask the list owner a question (anonymously): remember which questions are answered.
-- Paste into Supabase > SQL Editor > New query, then click Run. Safe to run more than once.
alter table notifications add column if not exists answered_at timestamptz;
select count(*) as notifications from notifications;
