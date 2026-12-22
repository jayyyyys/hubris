# Requirements tracker

Legend: ✅ built and verified by automated tests · 🟡 built, **not yet verified** in a real browser,
on a device, or against a real Supabase project · ⬜ not started.

Test evidence at this stage: 41 unit tests (Vitest, fake-indexeddb), 15 SQL test groups on
PostgreSQL 16 with Supabase stand-ins, a production `next build`, and HTTP checks of the served
app. **No real iPhone, real browser, or real Supabase project has been used yet.**

## 2. Stack
| Item | Status |
|---|---|
| Next.js, React, strict TypeScript, Tailwind | ✅ builds and typechecks |
| Supabase client / Auth / Storage | 🟡 code written; never run against a live project |
| Dexie over IndexedDB | ✅ |
| TipTap, Framer Motion, dnd-kit, Lucide | ⬜ deliberately not installed until the features that need them |

## 3–4. Folders and notepages (data layer)
| Item | Status |
|---|---|
| Folder CRUD, colour, single-emoji icon, nesting, manual order | ✅ local repo + Postgres |
| Move folders, cycle prevention (client and server) | ✅ |
| Notes: create, edit, status toggle, move, reorder | ✅ |
| Automatic title from first line; manual title is never overwritten | ✅ |
| Sidebar, folder workspace, empty-folder plus, notepage UI | ⬜ |

## 5. Workspace and gestures — ⬜ (carousel, desktop layout, interactions, reorder animation)

## 6. Trash
| Item | Status |
|---|---|
| Soft delete of notes and whole folder trees, hierarchy kept | ✅ Postgres functions + local mirror |
| Restore with original parent/order/status/timestamps; "Recovered" fallback | ✅ |
| Permanent delete of a tree (versions, attachment rows) | ✅ |
| 120-day retention from the original timestamp, idempotent | ✅ SQL tests + cleanup unit tests |
| Storage objects removed before rows | ✅ against a fake client; 🟡 against real Storage |
| Cron route authenticated, fails closed without `CRON_SECRET` | ✅ HTTP-checked |
| Cron actually running on Vercel | 🟡 |
| Trash screen, swipe-to-trash animation, confirm dialog | ⬜ |

## 7–8. Editor and templates — ⬜ (placeholders and built-in templates not started)
## 9. Dashboard — 🟡 counts (active/completed/folders) are real queries shown on the status screen; dashboard UI ⬜
## 10. Visual system — 🟡 paper, ruled lines, margin rule, tokens and system font exist on the sign-in and status screens only

## 11. Database
| Item | Status |
|---|---|
| Tables, indexes, constraints, RLS, triggers, transactions (functions) | ✅ on plain Postgres 16 |
| Same migration on real Supabase (auth schema, Realtime, Storage) | 🟡 guarded blocks exist; unverified |

## 12. Markdown, export, import, backups — ⬜
## 13. Offline
| Item | Status |
|---|---|
| Every change persisted locally in one transaction with its outbox entry | ✅ |
| Data survives closing/reopening the database | ✅ (simulated) |
| Quota errors surface as a typed, user-visible error | ✅ (typed error); 🟡 UI banner is minimal |
| Request persistent storage and show status | 🟡 |
| App shell opens offline (service worker) | 🟡 precache targets verified to resolve; not run in a browser |
| Offline sign-in for the last account | 🟡 |

## 14. Sync — outbox queueing ✅; push, pull, conflict handling, Realtime, indicators ⬜
## 15. Version history — table, append-only RLS, pruning ✅; capture, viewing, restoring ⬜
## 16. Security
| Item | Status |
|---|---|
| RLS on every table, user-owned rows, forged version/ownership rejected | ✅ |
| Service-role key only in `server-only` code; not in client bundle | ✅ build-checked |
| Private bucket with per-user path policies | 🟡 policies exist; tested against a stub only |
| Sign-ups disabled | ⬜ manual dashboard step (see README) |
| Upload and import validation | ⬜ |

## 17. PWA
| Item | Status |
|---|---|
| Manifest, icons, standalone meta, safe-area CSS, viewport-fit | ✅ served and checked |
| Add to Home Screen on iPhone, keyboard/visualViewport handling | ⬜ needs your device |

## 19. Tests still to write
Editor, templates, Markdown round-trips, sync/conflict simulations, import/export, Playwright
end-to-end (mobile/tablet/desktop viewports), accessibility.

## Decisions made (approved defaults)
System font in v1 · email + password, sign-ups off · Tasks/Projects are ordinary deletable folders ·
local-first build order · free-tier design, 25 MB attachment cap · no dark mode in v1 · repo handed
over for you to push.

## Known limitations
- `change_seq` values can commit out of order under concurrency; the sync engine will pull with an
  overlap window.
- A device offline for more than 180 days may miss deletions (tombstones are pruned) and will need a
  full re-sync.
- The service worker keeps one cache generation; hashed assets from older deployments are not
  trimmed yet.
- The fractional-indexing keys and C-collated `sort_key` columns must stay in step; don't change
  the column collation.
- Sign-out deletes the local database; unsynced changes are lost (the user is warned first).
