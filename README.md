# Notepad

A personal, single-user notes app: yellow notepages in a horizontal workspace, offline-first,
with Markdown as the portable format so your notes never depend on this app.

> **Status: foundation (Phase 3).** The database, local-first store, retention job, sign-in and
> PWA shell are built and tested. The notepage workspace, editor, templates, Markdown
> import/export, sync engine and version history are the next build steps.
> See [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) for exactly what is done, tested and outstanding.

## What works today

- Email + password sign-in against Supabase (sign-ups disabled once your account exists).
- A local IndexedDB database per account, with folders, notes, trash/restore/purge, manual
  ordering and automatic titles implemented as a tested repository (`src/lib/local/repo.ts`).
- Every local change is queued in an outbox for the sync engine (the engine itself is not built yet).
- Postgres schema with Row Level Security, cycle-proof folders, server-side trash and restore
  functions, append-only version history, tombstones and a private attachments bucket.
- Daily retention job (`/api/cron/cleanup`) for the 120-day Trash rule and 180-day version pruning.
- Installable PWA shell: manifest, icons, service worker, safe-area handling.
- A status screen that reads real figures from the local database, so storage and offline
  behaviour can be checked on a phone before features are built on top.

## Setup

Requirements: Node 20+ (developed on 22), a Supabase project, a Vercel account.

```bash
npm install
cp .env.example .env.local      # then fill in the values
npm run dev
```

### 1. Supabase

1. Create a project.
2. Apply the migration: paste `supabase/migrations/20261221000001_init.sql` into the SQL editor
   and run it (or `supabase db push` if you use the Supabase CLI).
   It also creates the private `attachments` bucket and its policies.
3. Authentication → Users → add your user (email + password).
   Signing up creates your **Tasks** and **Projects** folders automatically.
4. Authentication → Sign In / Providers → turn **off** "Allow new users to sign up".
   This is a single-user app; do this before sharing the URL.
5. Project Settings → API: copy the project URL and anon key into `.env.local`, and the
   service-role key into `SUPABASE_SERVICE_ROLE_KEY`.

### 2. Environment variables

| Variable | Where | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | client + server | Public |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | client + server | Public; protected by RLS |
| `SUPABASE_SERVICE_ROLE_KEY` | **server only** | Bypasses RLS. Never prefix with `NEXT_PUBLIC_` |
| `CRON_SECRET` | **server only** | Random string; the cleanup route refuses to run without it |

### 3. Deploy to Vercel

1. Push this repository to GitHub and import it in Vercel.
2. Add the four environment variables above to the project.
3. Deploy. `vercel.json` schedules `/api/cron/cleanup` daily at 19:00 UTC; Vercel sends
   `Authorization: Bearer $CRON_SECRET` automatically.
   (Check your Vercel plan's cron limits; daily jobs are what this app needs.)

### 4. Install on iPhone

Open the deployed URL in **Safari**, tap Share → **Add to Home Screen**, then launch it from the
Home Screen and sign in *inside that installed app*. Installed apps have their own storage,
separate from Safari tabs, so sign in again there even if you already did in Safari.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit tests (Vitest + fake-indexeddb) |
| `npm run test:db` | Applies the migration to a throwaway local Postgres and runs the SQL tests (needs PostgreSQL installed locally, run as root/with the `postgres` OS user) |

## Data ownership and backups

Your notes live in three places: this device (IndexedDB), your Supabase project, and, once the
export feature lands, Markdown/ZIP backups you download. Browser storage can be cleared by the
browser, the OS or you, so don't treat it as your only copy. **Backup download and restore are not
built yet**; until they are, Supabase's own database backups are your safety net.

## Licence

No licence is included yet; that choice is yours. Suggestions:

- **MIT**: simplest and most permissive; anyone may reuse the code, including in closed products.
- **AGPL-3.0**: keeps modified hosted versions open source; stronger protection, less convenient for others to adopt.

## Known limitations (foundation stage)

See the "Known limitations" section of [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md).
