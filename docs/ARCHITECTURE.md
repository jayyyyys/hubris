# Architecture (foundation)

```
UI (React)  →  Repo (src/lib/local/repo.ts)  →  IndexedDB (Dexie, one DB per account)
                                                    │  outbox (ordered pending changes)
                                                    ▼
                                         Sync engine (next step)  ⇄  Supabase (Postgres + RLS, Storage, Auth)
Next.js route handlers: /api/cron/cleanup (service-role key lives only here)
```

## Rules the code follows
- The UI reads and writes only the local database. The network never blocks an edit.
- A change and its outbox entry are written in one local transaction. Consecutive unsent edits to the
  same row merge into one entry; entries already being pushed are never merged into.
- Row shapes are snake_case and identical locally and in Postgres, so sync needs no field mapping.
- IDs are client-generated UUIDs; ordering uses fractional string keys (`fractional-indexing`),
  compared byte-wise, so offline inserts and reorders rarely collide.

## Trash model
Trash is a view over `deleted_at`, not a folder row. Trashing a folder stamps the folder, every
nested folder and every note with the same `deleted_at` and a shared `deleted_root_id`; `parent_id`
and `sort_key` are untouched, so restore is exact. Things trashed earlier keep their own, earlier
timestamp and their own root. If the original parent is itself in the Trash at restore time, the item
goes to a top-level **Recovered** folder. Retention is measured from the original `deleted_at`.

## Server functions (all SECURITY INVOKER, so RLS applies)
`trash_note`, `trash_folder`, `restore_note`, `restore_folder_tree`, `purge_trash_root`,
`ensure_recovered_folder` (client); `expired_trash_roots`, `trash_root_attachment_paths`,
`prune_note_versions`, `prune_tombstones` (service role only).

## Sync design (to be built next)
Push: outbox operations in order. Row edits are field patches; note *content* is guarded by
`base_version`. Pull: rows with `change_seq` greater than the stored cursor (with overlap), plus
tombstones for permanent deletions. Metadata merges per field (last write wins); a genuine content
conflict keeps the server copy and saves the local text as a "(conflicted copy)" note. Triggers:
local change (debounced), `online`, `visibilitychange`, `pageshow`, launch, and Realtime hints.
iOS has no background sync, so sync runs only while the app is open.

## Open items for later steps
Markdown conversion (remark pipeline vs TipTap's extension, decided by a spike), attachments upload
queue, version-capture rules (≤1 autosave / 5 min, plus before restore, conflict, import).
