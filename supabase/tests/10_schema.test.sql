\set ON_ERROR_STOP on
do $$
declare
  a  constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  b  constant uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
  c1 constant uuid := '10000000-0000-0000-0000-000000000001';
  c2 constant uuid := '10000000-0000-0000-0000-000000000002';
  n1 constant uuid := '20000000-0000-0000-0000-000000000001';
  n2 constant uuid := '20000000-0000-0000-0000-000000000002';
  n3 constant uuid := '20000000-0000-0000-0000-000000000003';
  tasks uuid; projects uuid; rec uuid;
  v_cnt int; v_res jsonb; v_ts timestamptz; v_ts2 timestamptz; v_ver bigint; v_seq1 bigint; v_seq2 bigint;
  v_paths text[];
begin
  -- T1: signup seeds Tasks and Projects as ordinary folders plus a settings row
  perform t.as_admin();
  insert into auth.users (id) values (a), (b);
  select id into tasks from folders where user_id = a and name = 'Tasks';
  select id into projects from folders where user_id = a and name = 'Projects';
  assert tasks is not null and projects is not null, 'T1 seeded folders';
  assert exists (select 1 from settings where user_id = a), 'T1 settings row';
  select count(*) into v_cnt from folders where user_id = a and parent_id is null and deleted_at is null;
  assert v_cnt = 2, 'T1 two top-level folders';

  -- T2: RLS isolation
  perform t.as_user(b);
  select count(*) into v_cnt from folders where user_id = a;
  assert v_cnt = 0, 'T2 b cannot read a''s folders';
  perform t.expect_error(format('insert into folders (user_id, name, sort_key) values (%L, %L, %L)', a, 'evil', 'a0'), '42501');
  perform t.expect_error(format('insert into notes (user_id, folder_id, sort_key) values (%L, %L, %L)', b, tasks, 'a0'), '23503');
  perform t.as_anon();
  perform t.expect_error('select count(*) from folders', '42501');

  -- T3: nested hierarchy and cycle prevention
  perform t.as_user(a);
  insert into folders (id, user_id, parent_id, name, sort_key) values (c1, a, tasks, 'Inbox', 'a0');
  insert into folders (id, user_id, parent_id, name, sort_key) values (c2, a, c1, 'Deep', 'a0');
  insert into notes (id, user_id, folder_id, title, sort_key, content_text) values
    (n1, a, c2, 'Deep note', 'a0', 'hello'), (n2, a, tasks, 'Top note', 'a0', 'top'),
    (n3, a, projects, 'Early trash', 'a0', 'x');
  perform t.expect_error(format('update folders set parent_id = %L where id = %L', c2, tasks), '23514');
  perform t.expect_error(format('update folders set parent_id = %L where id = %L', c1, c1), '23514');
  perform t.expect_error(format('update folders set parent_id = %L where id = %L', c2, c1), '23514');
  update folders set parent_id = projects where id = c2;       -- legal move
  update folders set parent_id = c1 where id = c2;             -- and back
  assert (select parent_id from folders where id = c2) = c1, 'T3 move back';

  -- T4: server-authoritative bookkeeping
  select version, change_seq into v_ver, v_seq1 from notes where id = n2;
  update notes set title = 'Top note 2', version = 999, change_seq = 1 where id = n2;
  select version, change_seq into v_ver, v_seq2 from notes where id = n2;
  assert v_ver = 2 and v_seq2 > v_seq1, 'T4 version/change_seq are server-controlled';
  perform t.expect_error(format('update notes set user_id = %L where id = %L', b, n2), '42501');

  -- T5: trash a note on its own, then trash a whole folder tree
  perform trash_note(n3);
  select deleted_at into v_ts from notes where id = n3;
  assert (select deleted_root_id from notes where id = n3) = n3, 'T5 note is its own root';
  perform trash_folder(tasks);
  select count(*) into v_cnt from folders where deleted_root_id = tasks;
  assert v_cnt = 3, 'T5 tree has 3 folders';
  select count(*) into v_cnt from notes where deleted_root_id = tasks;
  assert v_cnt = 2, 'T5 tree has 2 notes';
  assert (select parent_id from folders where id = c2) = c1, 'T5 hierarchy preserved';
  assert (select count(distinct deleted_at) from folders where deleted_root_id = tasks) = 1, 'T5 one timestamp';
  perform t.expect_error(format('insert into folders (user_id, parent_id, name, sort_key) values (%L, %L, %L, %L)', a, tasks, 'x', 'a5'), '23514');
  perform t.expect_error(format('select trash_folder(%L)', tasks), 'P0002');

  -- T6: restore the whole tree exactly where it was
  v_res := restore_folder_tree(tasks);
  assert (v_res ->> 'moved_to_recovered') = 'false', 'T6 no recovery needed';
  select count(*) into v_cnt from folders where user_id = a and deleted_at is not null;
  assert v_cnt = 0, 'T6 all folders live';
  assert (select parent_id from folders where id = c1) = tasks, 'T6 parent preserved';
  assert (select folder_id from notes where id = n1) = c2, 'T6 note folder preserved';
  assert (select deleted_at from notes where id = n3) = v_ts, 'T6 other trash entry untouched';

  -- T7: original parent unavailable -> restored under Recovered, nothing lost
  perform trash_folder(c1);
  perform trash_folder(tasks);
  perform t.expect_error(format('select restore_folder_tree(%L)', c2), 'P0002');   -- not a root
  v_res := restore_folder_tree(c1);
  assert (v_res ->> 'moved_to_recovered') = 'true', 'T7 moved to Recovered';
  rec := (v_res ->> 'recovered_folder_id')::uuid;
  assert (select name from folders where id = rec) = 'Recovered', 'T7 Recovered exists';
  assert (select parent_id from folders where id = c1) = rec, 'T7 c1 under Recovered';
  assert (select deleted_at from notes where id = n1) is null, 'T7 nested note restored';
  assert (select deleted_at from folders where id = tasks) is not null, 'T7 Tasks still trashed';

  -- T8: restoring a single note out of a trashed tree
  v_res := restore_note(n2);
  assert (v_res ->> 'moved_to_recovered') = 'true', 'T8 note to Recovered';
  assert (select folder_id from notes where id = n2) = rec, 'T8 note in Recovered';
  assert (v_res ->> 'recovered_folder_id')::uuid = rec, 'T8 reuses Recovered folder';

  -- T9: version history is append-only for clients
  insert into note_versions (id, user_id, note_id, title, content, content_hash, created_at)
  values ('30000000-0000-0000-0000-000000000001', a, n1, 'v1', '{"type":"doc"}', 'h1', now() - interval '200 days'),
         ('30000000-0000-0000-0000-000000000002', a, n1, 'v2', '{"type":"doc"}', 'h2', now() - interval '190 days'),
         ('30000000-0000-0000-0000-000000000003', a, n1, 'v3', '{"type":"doc"}', 'h3', now() - interval '10 days'),
         ('30000000-0000-0000-0000-000000000004', a, n2, 'only', '{"type":"doc"}', 'h4', now() - interval '300 days');
  perform t.expect_error('delete from note_versions', '42501');
  perform t.expect_error('update note_versions set title = ''x''', '42501');

  -- T10: attachment constraints
  perform t.expect_error(format('insert into attachments (user_id, note_id, storage_path, filename, mime_type, size_bytes) values (%L, %L, %L, %L, %L, %s)',
    a, n1, a || '/' || n1 || '/big', 'big.pdf', 'application/pdf', 30000000), '23514');
  perform t.expect_error(format('insert into attachments (user_id, note_id, storage_path, filename, mime_type, size_bytes) values (%L, %L, %L, %L, %L, %s)',
    a, n1, b || '/' || n1 || '/stolen', 'x.pdf', 'application/pdf', 100), '23514');
  insert into attachments (id, user_id, note_id, storage_path, filename, mime_type, size_bytes)
  values ('40000000-0000-0000-0000-000000000001', a, n3, a || '/' || n3 || '/doc-1', 'doc.pdf', 'application/pdf', 1024);

  -- T11: retention uses the ORIGINAL deletion timestamp
  perform t.as_admin();
  -- n3 has been in the Trash since T5; make it 121 days old. Re-trash Tasks tree at 119 days.
  update notes set deleted_at = now() - interval '121 days' where id = n3;
  update folders set deleted_at = now() - interval '119 days' where deleted_root_id = tasks;
  update notes set deleted_at = now() - interval '119 days' where deleted_root_id = tasks;
  perform t.as_user(a);
  perform t.expect_error('select * from expired_trash_roots(now())', '42501');
  perform t.as_service();
  select count(*) into v_cnt from expired_trash_roots(now() - interval '120 days');
  assert v_cnt = 1, 'T11 only the 121-day-old root is expired';
  assert (select root_id from expired_trash_roots(now() - interval '120 days')) = n3, 'T11 root is n3';
  select array_agg(p) into v_paths from trash_root_attachment_paths(a, n3) p;
  assert v_paths = array[a || '/' || n3 || '/doc-1'], 'T11 attachment paths listed for storage cleanup';
  v_res := purge_trash_root(a, n3);
  assert (v_res ->> 'notes_deleted')::int = 1, 'T11 note purged';
  assert not exists (select 1 from attachments where note_id = n3), 'T11 attachment row gone';
  assert exists (select 1 from tombstones where user_id = a and entity = 'notes' and entity_id = n3), 'T11 tombstone notes';
  assert exists (select 1 from tombstones where user_id = a and entity = 'attachments'), 'T11 tombstone attachment';
  v_res := purge_trash_root(a, n3);
  assert (v_res ->> 'notes_deleted')::int = 0 and (v_res ->> 'folders_deleted')::int = 0, 'T11 idempotent';
  select count(*) into v_cnt from expired_trash_roots(now() - interval '120 days');
  assert v_cnt = 0, 'T11 nothing else expired';
  -- 120 days pass for the Tasks tree
  perform t.as_admin();
  update folders set deleted_at = now() - interval '121 days' where deleted_root_id = tasks;
  update notes set deleted_at = now() - interval '121 days' where deleted_root_id = tasks;
  perform t.as_service();
  v_res := purge_trash_root(a, tasks);
  assert (v_res ->> 'folders_deleted')::int >= 1, 'T11 folder tree purged';
  -- c1 was restored under Recovered and is outside the purged tree: must survive with its content
  assert exists (select 1 from folders where id = c1 and deleted_at is null), 'T11 restored folder survives';
  assert exists (select 1 from notes where id = n1 and deleted_at is null), 'T11 restored note survives';
  assert exists (select 1 from tombstones where user_id = a and entity = 'folders' and entity_id = tasks), 'T11 tombstone folder';

  -- T12: a user cannot purge someone else's trash
  perform t.as_user(b);
  perform t.expect_error(format('select purge_trash_root(%L, %L)', a, c1), '42501');

  -- T13: version pruning keeps each note's newest version
  perform t.as_service();
  select prune_note_versions(now() - interval '180 days') into v_cnt;
  assert v_cnt = 2, 'T13 two old versions pruned';
  assert exists (select 1 from note_versions where id = '30000000-0000-0000-0000-000000000003'), 'T13 recent kept';
  assert exists (select 1 from note_versions where id = '30000000-0000-0000-0000-000000000004'), 'T13 newest-only version kept even though old';

  -- T14: storage policies exist and tombstones are not client-writable
  assert (select count(*) from pg_policies where schemaname = 'storage' and policyname like 'attachments_%') = 3, 'T14 storage policies';
  perform t.as_user(a);
  perform t.expect_error(format('insert into tombstones (user_id, entity, entity_id) values (%L, %L, %L)', a, 'notes', n1), '42501');

  -- T15: sort keys use byte-wise collation (required by fractional indexing)
  assert (select count(*) from information_schema.columns
          where table_schema = 'public' and column_name = 'sort_key' and collation_name = 'C') = 2,
    'T15 sort_key columns use C collation';
  raise notice 'all schema tests passed';
end $$;
