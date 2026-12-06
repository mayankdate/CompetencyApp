/*
  config.js — settings shared by every other script. Loaded first.

  APP_VERSION must match APP_VERSION_TAG in service-worker.js.
  Bump BOTH whenever any cached file changes (see CLAUDE.md).

  SCHEMA_VERSION is stored on every record. Bump it when the meaning or
  set of record fields changes, so exports from different builds can be
  told apart in analysis.
*/
const APP_VERSION = "v0.07";
const SCHEMA_VERSION = 2;

// Supabase connection. These two values are PUBLIC by design: with them,
// anyone can only call the `submit_assessment` database function, which
// rejects any call without the correct sync passphrase. The passphrase is
// never in this repo; supervisors type it into each phone at setup.
// Setup instructions live in the git-ignored private/ folder.
const SUPABASE_URL = "https://pqodsibfleqbzamiacgn.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_lZ3VPsAJxoKz4nrXR12MmQ_p35-NfXY";
const SUPABASE_SUBMIT_FN = "submit_assessment";

// Behaviour tuning.
const AUTOSAVE_EVERY_MS = 3000;          // draft autosave while a form is open
const AUTO_SYNC_EVERY_MS = 2 * 60 * 1000; // background sync attempt interval
const SYNC_TIMEOUT_MS = 20000;           // give up on one upload after this
const LOW_STORAGE_WARN_BYTES = 25 * 1024 * 1024;
