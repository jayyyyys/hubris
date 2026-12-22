# Requirements tracker

Legend: ✅ verified by automated tests · 🟡 built, **not yet verified** on a real iPhone or against a
real Supabase project · ⬜ not started.

**Evidence so far**
- Unit/integration tests (Vitest + fake-indexeddb): local repository, ordering, titles, folder tree,
  retention job, sync engine against an in-memory fake cloud (two simulated devices), error mapping.
- SQL tests: the migration applied to PostgreSQL 16 with Supabase stand-ins (15 test groups).
- Real-browser tests: 37 checks in headless Chromium against the production build (service worker,
  offline opening, folder/note creation, Markdown shortcuts, persistence across reload, trash/restore,
  phone and desktop layouts).
- **Never run:** on a real iPhone/Safari, against a real Supabase project, or on Vercel.

## 2. Stack
| Item | Status |
|---|---|
| Next.js, React, strict TypeScript, Tailwind, Dexie, Lucide, TipTap | ✅ |
| Supabase client/Auth/Storage/Realtime | 🟡 written, never run against a live project |
| Framer Motion, dnd-kit | ⬜ not installed until drag/animation work |

## 3. Folders
| Item | Status |
|---|---|
| Create, rename, colour, single emoji icon, unlimited nesting | ✅ (unit + browser) |
| Move folder with contents; cycle prevention (UI picker, repo, Postgres) | ✅ |
| Delete = whole tree to Trash | ✅ |
| Sidebar with Home, Tasks/Projects (ordinary folders), nested expand/collapse, Trash, add folder | ✅ browser |
| Mobile drawer instead of a permanent sidebar | ✅ browser (Chromium phone emulation) |
| Empty-folder plus symbol creates a notepage | ✅ browser |
| Reorder folders by dragging | ⬜ (ordering exists in the data layer; no drag UI) |

## 4. Notepages
| Item | Status |
|---|---|
| Create, edit, Active/Completed toggle (upper right), stays in folder, editable | ✅ |
| Automatic title; manual title never overwritten; clearing it restores suggestions | ✅ |
| Move between folders | ✅ |

## 5. Workspace and gestures
| Item | Status |
|---|---|
| Phone: one page fills the width, neighbours peek, swipe/scroll-snap navigation, focus indicator | ✅ in Chromium emulation; 🟡 real iPhone |
| Desktop: several portrait pages, horizontal scroll, wheel over gutter scrolls sideways | ✅ / 🟡 |
| Tap a neighbouring page to focus it | ✅ |
| Safe areas, `dvh`, no hard-coded device sizes | ✅ CSS; 🟡 real device |
| On-screen keyboard handling (visualViewport), landscape tuning | ⬜ |
| Long-press reorder, drag-and-drop, lift animation | ⬜ |
| Swipe-down-to-Trash and tear-off animation | ⬜ (a Trash button does the same job meanwhile; focus moves to the next page on the right ✅) |

## 6. Trash
| Item | Status |
|---|---|
| Soft delete, exact restore, "Recovered" fallback, permanent delete + confirmation | ✅ |
| 120-day retention from original timestamp, idempotent server job | ✅ SQL + unit; 🟡 on Vercel |
| Trash screen with days remaining | ✅ browser |

## 7. Editor
| Item | Status |
|---|---|
| Headings, bold, italic, strike, code, bullet/numbered lists, blockquote, rule, undo/redo | ✅ (StarterKit) |
| Markdown shortcuts (`# `, `- `, `**bold**`) | ✅ browser |
| Formatting toolbar, underline, text colour, highlight, checklists, tables, links UI, images, attachments | ⬜ |

## 8. Templates — ⬜
## 9. Dashboard
| Item | Status |
|---|---|
| Active/completed counts from stored records, folder overview, recent notes, sort, quick actions | ✅ browser |
| Last workspace restored after first launch, Home always available | ✅ browser |

## 10. Visual system — 🟡 yellow ruled paper, margin rule, soft shadows, system font, restrained chrome; needs on-device review and polish
## 11. Database — ✅ plain Postgres 16; 🟡 on real Supabase
## 12. Markdown import/export, backups — ⬜
## 13. Offline
| Item | Status |
|---|---|
| Open offline from the cached shell | ✅ Chromium; 🟡 iOS |
| Create/edit/reorder-data/status/trash offline; data survives reload | ✅ browser |
| Storage persistence request; quota error is a typed, visible error | ✅ / 🟡 |
## 14. Sync
| Item | Status |
|---|---|
| Outbox, push in order, retry, crash recovery, idempotent re-send | ✅ (fake cloud) |
| Pull with cursor + overlap, tombstones, trash/restore/purge propagation | ✅ (fake cloud) |
| Per-field merge; text edited on both devices → both kept as "(conflicted copy)" | ✅ (fake cloud) |
| Session-expired and server-refusal states with Retry | ✅ (fake cloud) |
| Status indicator (saving/syncing/synced/offline/failed) | ✅ unit; browser shows Offline |
| Supabase adapter, Realtime hints | 🟡 never run against Supabase |
## 15. Version history — table and pruning ✅; capture, viewing, restoring ⬜
## 16. Security
| Item | Status |
|---|---|
| RLS everywhere, forged ownership/version rejected, append-only versions | ✅ SQL |
| Service-role key server-only; cron fails closed | ✅ |
| Sign-ups disabled, bucket policies on real Storage | ⬜ manual / 🟡 |
| Upload and import validation | ⬜ |
## 17. PWA — manifest, icons, service worker, standalone meta ✅ (served, cached, offline load verified in Chromium); Add to Home Screen on iPhone ⬜ (needs your device)
## 19. Tests still to write — editor features, templates, Markdown round-trips, import/export, drag/gesture tests, accessibility audit, iPad/landscape viewports

## Decisions made (approved defaults)
System font in v1 · email + password, sign-ups off · Tasks/Projects ordinary deletable folders ·
local-first build order · free-tier design, 25 MB attachment cap · no dark mode in v1 · repo handed over.

## Known limitations
- The first sign-in on a device needs a connection. Opening the app offline later works from the local copy.
- On a brand-new device, folders from the cloud appear after the first successful sync.
- Permanent deletion on one device wins over unsent edits to that item on another.
- While a trash/restore request is still queued, a pull can briefly show the old state.
- Desktop focus follows clicks (not scroll position); keyboard navigation between pages isn't built.
- `change_seq` can commit out of order; pulls re-read a 50-number overlap to cover it.
- A device offline for 180+ days may miss deletions and need a full re-sync.
- The service worker keeps one cache generation; old hashed assets aren't trimmed yet.
- Sign-out deletes the local database (the user is warned about unsynced changes first).
