-- Notepad: initial schema.
-- Single-user app, but every row is owned by an authenticated account (user_id) and
-- protected by Row Level Security. See docs/ARCHITECTURE.md for the design rationale.

------------------------------------------------------------------------------
-- Types and shared plumbing
------------------------------------------------------------------------------
create type public.note_status as enum ('active', 'completed');
create type public.version_reason as enum
  ('autosave', 'pre_restore', 'conflict', 'pre_import', 'pre_replace');

-- Global monotonic cursor used by clients to pull "everything changed since N".
-- Concurrent transactions can commit out of order; clients pull with a small overlap.
create sequence public.change_seq_seq as bigint;

-- Server-authoritative bookkeeping. Clients cannot forge version / updated_at / change_seq,
-- cannot change ownership, and cannot rewrite created_at.
create function public.touch_row() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id then
      raise exception 'user_id is immutable' using errcode = '42501';
    end if;
    new.created_at := old.created_at;
    new.version := old.version + 1;
  else
    new.version := 1;
  end if;
  new.updated_at := clock_timestamp();
  new.change_seq := nextval('public.change_seq_seq');
  return new;
end $$;

create function public.set_change_seq() returns trigger
language plpgsql as $$
begin
  new.change_seq := nextval('public.change_seq_seq');
  return new;
end $$;

------------------------------------------------------------------------------
-- Folders (Tasks and Projects are ordinary rows; Trash is a view over deleted_at)
------------------------------------------------------------------------------
create table public.folders (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  parent_id       uuid,
  name            text not null check (char_length(name) between 1 and 200),
  color           text check (color ~ '^#[0-9A-Fa-f]{6}$'),
  emoji           text check (char_length(emoji) between 1 and 16),
  sort_key        text not null collate "C",
  deleted_at      timestamptz,
  deleted_root_id uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         bigint not null default 1,
  change_seq      bigint not null default 0,
  unique (user_id, id),
  foreign key (user_id, parent_id) references public.folders (user_id, id) on delete cascade,
  check ((deleted_at is null) = (deleted_root_id is null))
);

create index folders_children_idx on public.folders (user_id, parent_id, sort_key)
  where deleted_at is null;
create index folders_sync_idx on public.folders (user_id, change_seq);
create index folders_trash_idx on public.folders (deleted_at) where deleted_at is not null;
create index folders_trash_root_idx on public.folders (user_id, deleted_root_id)
  where deleted_root_id is not null;

create function public.folders_guard_hierarchy() returns trigger
language plpgsql as $$
begin
  if new.parent_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.parent_id is not distinct from old.parent_id then
    return new;
  end if;
  if new.parent_id = new.id then
    raise exception 'a folder cannot be its own parent' using errcode = '23514';
  end if;
  -- Walk up from the proposed parent; reaching this folder means a cycle.
  if exists (
    with recursive ancestors as (
      select f.id, f.parent_id from public.folders f where f.id = new.parent_id
      union all
      select f.id, f.parent_id from public.folders f join ancestors a on f.id = a.parent_id
    )
    select 1 from ancestors where id = new.id
  ) then
    raise exception 'a folder cannot be moved into itself or one of its descendants'
      using errcode = '23514';
  end if;
  -- Live folders cannot be placed inside a folder that is in the Trash.
  if new.deleted_at is null and exists (
    select 1 from public.folders p where p.id = new.parent_id and p.deleted_at is not null
  ) then
    raise exception 'cannot place a folder inside a folder in the Trash' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger folders_guard before insert or update of parent_id on public.folders
  for each row execute function public.folders_guard_hierarchy();
create trigger folders_touch before insert or update on public.folders
  for each row execute function public.touch_row();

------------------------------------------------------------------------------
-- Notes
------------------------------------------------------------------------------
create table public.notes (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  folder_id       uuid not null,
  title           text not null default 'Untitled Note' check (char_length(title) <= 500),
  title_is_custom boolean not null default false,
  content         jsonb not null default '{"type":"doc","content":[]}'::jsonb
                  check (octet_length(content::text) <= 5000000),
  content_text    text not null default '' check (char_length(content_text) <= 1000000),
  status          public.note_status not null default 'active',
  sort_key        text not null collate "C",
  deleted_at      timestamptz,
  deleted_root_id uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         bigint not null default 1,
  change_seq      bigint not null default 0,
  unique (user_id, id),
  foreign key (user_id, folder_id) references public.folders (user_id, id) on delete cascade,
  check ((deleted_at is null) = (deleted_root_id is null))
);

create index notes_workspace_idx on public.notes (user_id, folder_id, sort_key)
  where deleted_at is null;
create index notes_status_idx on public.notes (user_id, status) where deleted_at is null;
create index notes_recent_idx on public.notes (user_id, updated_at desc) where deleted_at is null;
create index notes_sync_idx on public.notes (user_id, change_seq);
create index notes_trash_idx on public.notes (deleted_at) where deleted_at is not null;
create index notes_trash_root_idx on public.notes (user_id, deleted_root_id)
  where deleted_root_id is not null;

create trigger notes_touch before insert or update on public.notes
  for each row execute function public.touch_row();

------------------------------------------------------------------------------
-- Version history (append-only for clients)
------------------------------------------------------------------------------
create table public.note_versions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  note_id      uuid not null,
  title        text not null,
  content      jsonb not null check (octet_length(content::text) <= 5000000),
  content_hash text not null,
  reason       public.version_reason not null default 'autosave',
  meta         jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  change_seq   bigint not null default 0,
  foreign key (user_id, note_id) references public.notes (user_id, id) on delete cascade
);

create index note_versions_note_idx on public.note_versions (note_id, created_at desc);
create index note_versions_sync_idx on public.note_versions (user_id, change_seq);
create index note_versions_age_idx on public.note_versions (created_at);
create trigger note_versions_seq before insert on public.note_versions
  for each row execute function public.set_change_seq();

------------------------------------------------------------------------------
-- Templates (built-in templates ship with the app; customised copies live here)
------------------------------------------------------------------------------
create table public.templates (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 200),
  category   text not null default 'General' check (char_length(category) between 1 and 100),
  content    jsonb not null check (octet_length(content::text) <= 5000000),
  is_builtin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version    bigint not null default 1,
  change_seq bigint not null default 0
);
create index templates_sync_idx on public.templates (user_id, change_seq);
create trigger templates_touch before insert or update on public.templates
  for each row execute function public.touch_row();

------------------------------------------------------------------------------
-- Attachments (metadata only; bytes live in the private "attachments" bucket)
------------------------------------------------------------------------------
create table public.attachments (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  note_id      uuid not null,
  storage_path text not null unique,
  filename     text not null check (char_length(filename) between 1 and 255),
  mime_type    text not null check (mime_type ~ '^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$'),
  size_bytes   bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  uploaded_at  timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  version      bigint not null default 1,
  change_seq   bigint not null default 0,
  -- Objects must live under the owner's own prefix, matching the storage policies below.
  check (storage_path like user_id::text || '/%'),
  foreign key (user_id, note_id) references public.notes (user_id, id) on delete cascade
);
create index attachments_note_idx on public.attachments (note_id);
create index attachments_sync_idx on public.attachments (user_id, change_seq);
create trigger attachments_touch before insert or update on public.attachments
  for each row execute function public.touch_row();

------------------------------------------------------------------------------
-- Settings
------------------------------------------------------------------------------
create table public.settings (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  settings       jsonb not null default '{}'::jsonb,
  last_workspace jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  version        bigint not null default 1,
  change_seq     bigint not null default 0
);
create trigger settings_touch before insert or update on public.settings
  for each row execute function public.touch_row();

------------------------------------------------------------------------------
-- Tombstones: lets other devices learn about permanent deletions via the same cursor
------------------------------------------------------------------------------
create table public.tombstones (
  user_id    uuid not null references auth.users (id) on delete cascade,
  entity     text not null check (entity in ('folders', 'notes', 'templates', 'attachments')),
  entity_id  uuid not null,
  deleted_at timestamptz not null default now(),
  change_seq bigint not null default nextval('public.change_seq_seq'),
  primary key (user_id, entity, entity_id)
);
create index tombstones_sync_idx on public.tombstones (user_id, change_seq);

create function public.record_tombstone() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.tombstones (user_id, entity, entity_id)
  values (old.user_id, tg_table_name, old.id)
  on conflict do nothing;
  return old;
end $$;
revoke all on function public.record_tombstone() from public, anon, authenticated;

create trigger folders_tombstone after delete on public.folders
  for each row execute function public.record_tombstone();
create trigger notes_tombstone after delete on public.notes
  for each row execute function public.record_tombstone();
create trigger templates_tombstone after delete on public.templates
  for each row execute function public.record_tombstone();
create trigger attachments_tombstone after delete on public.attachments
  for each row execute function public.record_tombstone();

------------------------------------------------------------------------------
-- Row Level Security: a user can only ever touch their own rows
------------------------------------------------------------------------------
alter table public.folders       enable row level security;
alter table public.notes         enable row level security;
alter table public.note_versions enable row level security;
alter table public.templates     enable row level security;
alter table public.attachments   enable row level security;
alter table public.settings      enable row level security;
alter table public.tombstones    enable row level security;

create policy folders_owner   on public.folders   for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy notes_owner     on public.notes     for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy templates_owner on public.templates for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy attachments_owner on public.attachments for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy settings_owner  on public.settings  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Versions are append-only for clients (no update, no delete: never lose the only copy).
create policy note_versions_select on public.note_versions for select to authenticated
  using (user_id = (select auth.uid()));
create policy note_versions_insert on public.note_versions for insert to authenticated
  with check (user_id = (select auth.uid()));

-- Tombstones are read-only for clients; they are written by a trigger.
create policy tombstones_select on public.tombstones for select to authenticated
  using (user_id = (select auth.uid()));

-- Supabase grants broad default privileges to API roles; narrow them explicitly (defence in depth
-- on top of RLS). Anonymous visitors get nothing.
revoke all on public.folders, public.notes, public.note_versions, public.templates,
  public.attachments, public.settings, public.tombstones from anon;
revoke all on public.folders, public.notes, public.note_versions, public.templates,
  public.attachments, public.settings, public.tombstones from authenticated;
grant select, insert, update, delete on public.folders, public.notes, public.templates,
  public.attachments, public.settings to authenticated;
grant select, insert on public.note_versions to authenticated;
grant select on public.tombstones to authenticated;

------------------------------------------------------------------------------
-- Trash operations (each runs as one transaction; SECURITY INVOKER so RLS applies)
------------------------------------------------------------------------------
create function public.ensure_recovered_folder(p_user uuid) returns uuid
language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from folders
  where user_id = p_user and parent_id is null and name = 'Recovered' and deleted_at is null
  order by created_at limit 1;
  if v_id is null then
    insert into folders (user_id, name, sort_key)
    values (
      p_user, 'Recovered',
      coalesce((select max(sort_key) from folders
                where user_id = p_user and parent_id is null and deleted_at is null), 'a0') || 'V'
    )
    returning id into v_id;
  end if;
  return v_id;
end $$;

create function public.trash_note(p_id uuid) returns void
language plpgsql set search_path = public as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  update notes set deleted_at = clock_timestamp(), deleted_root_id = p_id
  where id = p_id and user_id = v_user and deleted_at is null;
  if not found then
    raise exception 'note not found or already in the Trash' using errcode = 'P0002';
  end if;
end $$;

-- Moves a folder, every nested folder and every note inside them to the Trash.
-- Hierarchy (parent_id) and ordering (sort_key) are untouched so restore is exact.
-- Items that were already in the Trash keep their own, earlier deletion timestamp.
create function public.trash_folder(p_id uuid) returns void
language plpgsql set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_now  timestamptz := clock_timestamp();
  v_ids  uuid[];
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from folders where id = p_id and user_id = v_user and deleted_at is null) then
    raise exception 'folder not found or already in the Trash' using errcode = 'P0002';
  end if;
  with recursive tree as (
    select id from folders where id = p_id and user_id = v_user and deleted_at is null
    union all
    select f.id from folders f join tree t on f.parent_id = t.id
    where f.user_id = v_user and f.deleted_at is null
  )
  select array_agg(id) into v_ids from tree;
  update folders set deleted_at = v_now, deleted_root_id = p_id where id = any (v_ids);
  update notes set deleted_at = v_now, deleted_root_id = p_id
  where user_id = v_user and folder_id = any (v_ids) and deleted_at is null;
end $$;

create function public.restore_folder_tree(p_root uuid) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_user   uuid := auth.uid();
  v_parent uuid;
  v_rec    uuid;
  v_moved  boolean := false;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select parent_id into v_parent from folders
  where id = p_root and user_id = v_user and deleted_root_id = p_root;
  if not found then
    raise exception 'not a folder at the top of a Trash entry' using errcode = 'P0002';
  end if;
  -- Original parent unavailable (itself in the Trash)? Restore under "Recovered" instead.
  if v_parent is not null and exists (
    select 1 from folders where id = v_parent and deleted_at is not null
  ) then
    v_rec := public.ensure_recovered_folder(v_user);
    update folders set parent_id = v_rec where id = p_root;
    v_moved := true;
  end if;
  update folders set deleted_at = null, deleted_root_id = null
  where user_id = v_user and deleted_root_id = p_root;
  update notes set deleted_at = null, deleted_root_id = null
  where user_id = v_user and deleted_root_id = p_root;
  return jsonb_build_object('moved_to_recovered', v_moved, 'recovered_folder_id', v_rec);
end $$;

create function public.restore_note(p_id uuid) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_user   uuid := auth.uid();
  v_folder uuid;
  v_rec    uuid;
  v_moved  boolean := false;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select folder_id into v_folder from notes
  where id = p_id and user_id = v_user and deleted_at is not null;
  if not found then
    raise exception 'note not found in the Trash' using errcode = 'P0002';
  end if;
  if exists (select 1 from folders where id = v_folder and deleted_at is not null) then
    v_rec := public.ensure_recovered_folder(v_user);
    update notes set folder_id = v_rec where id = p_id;
    v_moved := true;
  end if;
  update notes set deleted_at = null, deleted_root_id = null where id = p_id;
  return jsonb_build_object('moved_to_recovered', v_moved, 'recovered_folder_id', v_rec);
end $$;

------------------------------------------------------------------------------
-- Permanent deletion and retention.
-- The cron route lists expired roots, deletes their storage objects, then calls
-- purge_trash_root. Every step is idempotent. Expiry is measured from the ORIGINAL
-- deleted_at, which is never rewritten by cleanup runs.
------------------------------------------------------------------------------
create function public.expired_trash_roots(p_cutoff timestamptz)
returns table (user_id uuid, root_id uuid, kind text, deleted_at timestamptz)
language sql stable set search_path = public as $$
  select f.user_id, f.id, 'folder', f.deleted_at from folders f
  where f.deleted_root_id = f.id and f.deleted_at < p_cutoff
  union all
  select n.user_id, n.id, 'note', n.deleted_at from notes n
  where n.deleted_root_id = n.id and n.deleted_at < p_cutoff
$$;

create function public.trash_root_attachment_paths(p_user uuid, p_root uuid)
returns setof text
language sql stable set search_path = public as $$
  select a.storage_path from attachments a
  join notes n on n.id = a.note_id and n.user_id = a.user_id
  where a.user_id = p_user and n.deleted_root_id = p_root
$$;

create function public.purge_trash_root(p_user uuid, p_root uuid) returns jsonb
language plpgsql set search_path = public as $$
declare v_notes int; v_folders int;
begin
  if auth.uid() is not null and p_user is distinct from auth.uid() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from notes where user_id = p_user and deleted_root_id = p_root;
  get diagnostics v_notes = row_count;
  -- Folder deletes cascade to nested folders, remaining notes, versions and attachment rows.
  delete from folders where user_id = p_user and deleted_root_id = p_root;
  get diagnostics v_folders = row_count;
  return jsonb_build_object('notes_deleted', v_notes, 'folders_deleted', v_folders);
end $$;

create function public.prune_note_versions(p_cutoff timestamptz) returns bigint
language plpgsql set search_path = public as $$
declare v_count bigint;
begin
  -- Never remove the newest version of a note, however old it is.
  delete from note_versions v
  where v.created_at < p_cutoff
    and exists (select 1 from note_versions n
                where n.note_id = v.note_id and n.created_at > v.created_at);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

create function public.prune_tombstones(p_cutoff timestamptz) returns bigint
language plpgsql set search_path = public as $$
declare v_count bigint;
begin
  delete from tombstones where deleted_at < p_cutoff;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Server-only maintenance functions.
revoke all on function public.expired_trash_roots(timestamptz) from public, anon, authenticated;
revoke all on function public.trash_root_attachment_paths(uuid, uuid) from public, anon, authenticated;
revoke all on function public.prune_note_versions(timestamptz) from public, anon, authenticated;
revoke all on function public.prune_tombstones(timestamptz) from public, anon, authenticated;
grant execute on function public.expired_trash_roots(timestamptz) to service_role;
grant execute on function public.trash_root_attachment_paths(uuid, uuid) to service_role;
grant execute on function public.prune_note_versions(timestamptz) to service_role;
grant execute on function public.prune_tombstones(timestamptz) to service_role;

-- Client-callable operations.
revoke all on function public.ensure_recovered_folder(uuid) from public, anon;
revoke all on function public.trash_note(uuid) from public, anon;
revoke all on function public.trash_folder(uuid) from public, anon;
revoke all on function public.restore_folder_tree(uuid) from public, anon;
revoke all on function public.restore_note(uuid) from public, anon;
revoke all on function public.purge_trash_root(uuid, uuid) from public, anon;
grant execute on function public.ensure_recovered_folder(uuid) to authenticated, service_role;
grant execute on function public.trash_note(uuid) to authenticated;
grant execute on function public.trash_folder(uuid) to authenticated;
grant execute on function public.restore_folder_tree(uuid) to authenticated;
grant execute on function public.restore_note(uuid) to authenticated;
grant execute on function public.purge_trash_root(uuid, uuid) to authenticated, service_role;

------------------------------------------------------------------------------
-- First-run workspace: Tasks and Projects are seeded as ordinary folders.
------------------------------------------------------------------------------
create function public.seed_user_workspace(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into settings (user_id) values (p_user) on conflict do nothing;
  if not exists (select 1 from folders where user_id = p_user) then
    insert into folders (user_id, name, sort_key, emoji) values
      (p_user, 'Tasks', 'a0', '✅'),
      (p_user, 'Projects', 'a1', '📁');
  end if;
end $$;
revoke all on function public.seed_user_workspace(uuid) from public, anon, authenticated;

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.seed_user_workspace(new.id);
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill for accounts that already exist when this migration is applied.
select public.seed_user_workspace(id) from auth.users;

------------------------------------------------------------------------------
-- Private attachment storage. Guarded so the migration also runs on plain Postgres.
------------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'attachments', 'attachments', false, 26214400,
      array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
            'application/pdf', 'text/plain', 'text/markdown', 'text/csv',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'application/zip']
    )
    on conflict (id) do nothing;

    execute $p$create policy attachments_read on storage.objects for select to authenticated
      using (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text)$p$;
    execute $p$create policy attachments_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text)$p$;
    execute $p$create policy attachments_delete on storage.objects for delete to authenticated
      using (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text)$p$;
  end if;
end $$;

-- Realtime lets a second open device learn about changes quickly (pull remains the source of truth).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.folders, public.notes, public.templates, public.attachments, public.tombstones;
  end if;
end $$;
