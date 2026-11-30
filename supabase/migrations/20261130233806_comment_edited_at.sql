-- Lets people edit their own comments and shows an "edited" mark.
alter table comments add column if not exists edited_at timestamptz;
