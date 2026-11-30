-- Hardening: pin the search path on the admin functions and index the foreign keys
-- that deletes and lookups walk through.
alter function admin_usage() set search_path = public;
alter function admin_insights() set search_path = public;
create index if not exists claims_person_idx on claims(person);
create index if not exists comments_author_idx on comments(author);
create index if not exists comments_family_idx on comments(family_id);
create index if not exists reactions_person_idx on reactions(person);
create index if not exists notifications_comment_idx on notifications(comment_id);
create index if not exists notifications_item_idx on notifications(item_id);
create index if not exists notifications_from_idx on notifications(from_person);
create index if not exists shop_done_for_idx on shop_done(for_person);
create index if not exists shop_extras_for_idx on shop_extras(for_person);
