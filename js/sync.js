/*
  sync.js — sends completed assessments to the central Supabase database.

  Local-first: every assessment is saved on the phone BEFORE any upload is
  tried, so nothing depends on the network. Uploading is retried
  automatically (after each save, on app open, when the network returns,
  and every few minutes). A record is marked sent (syncedAt) only after
  the server confirms it.

  How the upload works: one HTTPS call per record to a database function
  (`submit_assessment`). The function checks the sync passphrase and stores
  the record. If the same record arrives twice (e.g. the confirmation was
  lost on a weak network and the phone retried), the server keeps one copy:
  the record's UUID is unique in the table. Re-sending is therefore always
  safe. Server SQL is in private/SUPABASE_SETUP.md (not in git).

  No Supabase library is needed; this uses the browser's built-in fetch().
*/

let syncInProgress = false;

// Turn a technical failure into words an interviewer can act on.
function explainSyncError(status, bodyText) {
  if (status === 0) return "No internet connection.";
  if (/passphrase/i.test(bodyText || "")) return "Wrong sync password on this phone. Ask your supervisor to set it again.";
  if (status === 401 || status === 403) return "Server refused the upload (key or password). Ask your supervisor.";
  if (status === 404) return "Server is not set up for uploads yet. Ask your supervisor.";
  if (status >= 500) return "Server problem (" + status + "). Data is safe on this phone; it will retry.";
  return "Upload failed (" + status + "). Data is safe on this phone; it will retry.";
}

async function uploadOne(record, passphrase) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
  try {
    const res = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + SUPABASE_SUBMIT_FN, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ p_passphrase: passphrase, p_record: record }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (res.ok) return { ok: true };
    const text = await res.text().catch(() => "");
    return { ok: false, status: res.status, message: explainSyncError(res.status, text) };
  } catch (e) {
    return { ok: false, status: 0, message: explainSyncError(0, "") };
  } finally {
    clearTimeout(timer);
  }
}

// Push all unsent records. Never throws. Returns a summary for the UI.
async function syncNow() {
  if (syncInProgress) return { skipped: true };
  syncInProgress = true;
  const result = { pushed: 0, failed: 0, noPassphrase: false, error: "" };
  try {
    const passphrase = await getSetting("syncPassphrase", "");
    if (!passphrase) { result.noPassphrase = true; return result; }

    const unsent = (await getAllRecords()).filter((r) => !r.syncedAt);
    for (const record of unsent) {
      // Send the record without local-only bookkeeping fields.
      const payload = Object.assign({}, record);
      delete payload.syncedAt;
      const r = await uploadOne(payload, passphrase);
      if (r.ok) {
        record.syncedAt = new Date().toISOString();
        await recordsStore.setItem(record.recordId, record);
        result.pushed += 1;
      } else {
        result.failed += 1;
        result.error = r.message;
        // A wrong password or no network will fail every record; stop early.
        if (r.status === 0 || r.status === 401 || r.status === 403 || /password/i.test(r.message)) break;
      }
    }

    await setSetting("lastSyncAttemptAt", new Date().toISOString());
    if (result.failed === 0) {
      await setSetting("lastSyncOkAt", new Date().toISOString());
      await setSetting("lastSyncError", "");
    } else {
      await setSetting("lastSyncError", result.error);
    }
    return result;
  } catch (e) {
    result.failed += 1;
    result.error = "Unexpected error: " + (e && e.message ? e.message : e);
    try { await setSetting("lastSyncError", result.error); } catch (_) {}
    return result;
  } finally {
    syncInProgress = false;
  }
}
