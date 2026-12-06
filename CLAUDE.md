# CompetencyApp: contributor and AI coding guidance

## Purpose

CompetencyApp is a mock health-record Progressive Web App (PWA) used as a
**measurement instrument** in a state-wide survey of frontline health workers
(ASHAs, ANMs) in Meghalaya. An interviewer gives the health worker a mock
case; the worker fills in, retrieves and navigates records in screens that
resemble apps they use (MOTHER App, NCD portal, U-WIN). The app silently
records interaction metrics (timing, corrections, menu use).

This is a **sub-survey**. The main survey runs on an external platform (ODK
or Survey Solutions), which generates the **respondent ID**. The interviewer
enters that ID here (or the main survey opens this app with `?rid=<ID>`).

The app uses **only synthetic, fictional data**. No real patient records,
no PII, no clinical decisions.

## Field constraints (shape every decision)

- 500 to 1,000+ assessments, many per phone, often with **no internet**.
- Interviewers' own **low-end Android** phones; interviewers have **low tech
  skills**, so every interviewer-facing step must be one obvious button.
- The survey is expensive: **data loss is the worst possible failure**.
- Project lead is new to app development: keep code plain, commented and
  readable. No frameworks, no build step, no package manager unless the
  owner asks.

## Architecture

```
CompetencyApp/
├── index.html            entry point (home screen + form screen)
├── css/style.css
├── js/vendor/            self-hosted libraries (localforage 1.10.0)
├── js/config.js          APP_VERSION, SCHEMA_VERSION, Supabase URL/key, timings
├── js/storage.js         IndexedDB stores, IDs, migration, persistent storage
├── js/sync.js            upload to Supabase (fetch, no library)
├── js/app.js             screens, form, telemetry, drafts, export, setup
├── assets/               app icons (needed for home-screen install)
├── service-worker.js     offline cache (all files local, no CDN)
├── manifest.json
├── docs/TESTING.md       release test checklist (run before every deploy)
├── tests/                optional automated smoke test (Playwright)
└── private/              GIT-IGNORED: Supabase setup, passphrase, archive
```

Script load order in index.html: vendor → config → storage → sync → app.

### Data safety model

1. **Draft autosave.** While a form is open its full state is saved to the
   `draft` store every 3 s, on every change and when the app is hidden.
   Home shows "Unfinished assessment → Continue" after any interruption.
   Back button and page close are guarded during an assessment.
2. **Verified save.** A finished record is written to the `records` store
   and read back before the draft is deleted. Save buttons lock during save.
3. **Separate stores.** `records`, `settings` (device code, interviewer ID,
   sync passphrase, sync/backup log) and `draft` never mix. v0.06 data in
   the old `assessments` store is migrated once and the old store is left
   untouched as an extra copy.
4. **Automatic, idempotent sync.** `sync.js` POSTs each unsent record to the
   database function `submit_assessment` (after save, on open, when back
   online, every 2 min). The server ignores a `recordId` it already has, so
   re-sending is always safe. A record is marked `syncedAt` only after the
   server confirms.
5. **Backups.** Supervisor tools → "Save backup file (CSV)". "Clear this
   phone" is refused while any record is unsent and always saves a backup
   first.
6. **Persistent storage** is requested; the app nags until installed.

### Record identity (every record)

`recordId` (UUID, primary key everywhere), `respondentId` (from main survey),
`respondentIdSource` (`typed` / `link`), `interviewerId` (set once per
phone), `deviceId` (6-char phone code, created once), `appVersion`,
`schemaVersion`, `startedAt` / `endedAt` (ISO, audit only), `tzOffsetMin`.

### Telemetry (all ms on the pause-aware active clock)

`totalTimeMs`; per field `_responseAtMs` (offset of first answer),
`_changedAfter` ("YES"), `_activeMs` (typed fields only); `navMenuOpens`;
`resumeCount`; `endedVia` (`submit` / `interviewer`). The Interviewer
options panel and time the app was closed are excluded from timing. The
health worker's ☰ app menu is part of the task and is NOT excluded.

### Adding a form field

Add the HTML input, add one line to `FORM_FIELDS` in app.js. Nothing else:
the CSV and the database (`record` JSON column) pick it up automatically.
If the meaning of fields changes, bump `SCHEMA_VERSION`.

## Versioning and the service worker cache (must do on every change)

Whenever any cached file changes, or files are added, removed or renamed:
1. Bump `APP_VERSION` in `js/config.js` (format `v0.NN`).
2. Set `APP_VERSION_TAG` in `service-worker.js` to the same value. The cache
   name is `competency-app-<version>`.
3. Update `FILES_TO_CACHE` if the file set changed.
Otherwise phones keep serving old files.

## Secrets

- Never commit the sync passphrase, the Supabase secret/service_role key,
  or collected data. They live in `private/` (git-ignored) or on phones.
- The Supabase URL and publishable key in `config.js` are public by design.
- The repo must stay public (GitHub Pages serves the app to interviewers).

## Commands

```bash
python -m http.server 8000          # serve locally, open http://localhost:8000
python -m http.server 8765 &        # then, if Node + Playwright are available:
node tests/smoke-test.js            # automated smoke test (Supabase mocked)
```

## Change guidelines

- Run `docs/TESTING.md` (and the smoke test if possible) before every deploy,
  in Chrome with a phone-sized viewport and on a real low-end Android phone.
- Keep `CLAUDE.md` and `README.md` up to date with every change; they are
  the only maintained docs (older docs are in `private/archive/`).
- Database changes: record the SQL in `private/SUPABASE_SETUP.md`.
- Deferred (agreed with owner, Dec 2026): form validation with error
  telemetry, scenario IDs and answer keys, more simulated apps/tasks.
