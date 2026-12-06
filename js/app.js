/*
  app.js — screens, the assessment form, telemetry, saving, export.
  Version: see APP_VERSION in config.js (single source of truth).

  ============================================================
  DATA SAFETY MODEL
  ============================================================
  - While a form is open, its full state (values, telemetry, clock) is
    autosaved as a DRAFT every few seconds, on every change, and whenever
    the app goes to the background. If the phone locks, the browser is
    killed or the battery dies, the home screen offers "Continue" on reopen.
  - On End & save / Submit, the finished record is written to the records
    store and read back before the draft is deleted. If that fails, the
    draft is kept and the interviewer sees an error.
  - Each record carries a UUID (recordId), the phone code (deviceId), the
    interviewer ID, the respondent ID from the main survey, app/schema
    version, and start/end date-times.
  - Sending to the server (sync.js) is automatic and safe to repeat.

  ============================================================
  TELEMETRY MODEL — read before auditing numbers
  ============================================================
  All metrics are milliseconds on the ACTIVE-TIME CLOCK: time since the
  form opened, minus time with the Interviewer options panel open, minus
  time the app was closed/interrupted (on resume the clock continues from
  where the draft left off).
    totalTimeMs                 active time from Start to save
    <field>_responseAtMs        active-time offset of the field's FIRST
                                non-empty answer; blank if never answered
    <field>_changedAfter        "YES" if changed after its first answer
    <field>_activeMs            typed fields only: total focused time
    navMenuOpens                times the health worker opened the ☰ menu
    resumeCount                 times the assessment was resumed after an
                                interruption (app closed / phone locked)
  startedAt / endedAt are wall-clock ISO times for audit only, not metrics.
*/

// ============================================================
// 1. FORM FIELDS
// ============================================================
// typed: true = text-like input that also gets _activeMs (focus time).
const FORM_FIELDS = [
  { key: "beneficiaryName", id: "patientName", type: "value", typed: true  },
  { key: "age",             id: "age",         type: "value", typed: true  },
  { key: "sex",             id: null,          type: "radio", name: "sex"  },
  { key: "mobile",          id: "mobile",      type: "value", typed: true  },
  { key: "village",         id: "village",     type: "value", typed: true  },
  { key: "visitDate",       id: "visitDate",   type: "value", typed: false },
  { key: "vaccine",         id: "vaccine",     type: "value", typed: false },
  { key: "dose",            id: "dose",        type: "value", typed: false },
  { key: "adverseReaction", id: null,          type: "radio", name: "adverse" },
];

// Fixed column order at the start of the CSV backup file.
const LEADING_COLUMNS = [
  "recordId", "respondentId", "respondentIdSource", "duplicateOnPhone",
  "interviewerId", "deviceId", "appVersion", "schemaVersion",
  "startedAt", "endedAt", "tzOffsetMin", "totalTimeMs", "endedVia",
  "resumeCount", "navMenuOpens", "syncedAt",
];

const $ = (id) => document.getElementById(id);

// ============================================================
// 2. STATE
// ============================================================
let session = null;   // the assessment in progress, or null
let tel = {};         // per-field telemetry
let paused = false;   // true while the Interviewer options panel is open
let saving = false;   // guards against double-tap on save
let ridFromLink = ""; // respondent ID passed in the URL (?rid=...)

// ---------- active-time clock (pause-aware) ----------
let clockStart = 0, pausedAccumMs = 0, pauseStartedAt = null;

function startClock(alreadyElapsedMs) {
  clockStart = Date.now() - (alreadyElapsedMs || 0);
  pausedAccumMs = 0;
  pauseStartedAt = null;
}
function pauseClock()  { if (pauseStartedAt === null) pauseStartedAt = Date.now(); }
function resumeClock() {
  if (pauseStartedAt !== null) {
    pausedAccumMs += Date.now() - pauseStartedAt;
    pauseStartedAt = null;
  }
}
function activeElapsedMs() {
  const now = (pauseStartedAt !== null) ? pauseStartedAt : Date.now();
  return now - clockStart - pausedAccumMs;
}

// ============================================================
// 3. TELEMETRY
// ============================================================
function initTelemetry() {
  tel = {};
  FORM_FIELDS.forEach((f) => {
    tel[f.key] = { responseAtMs: null, changedAfter: false, lastValue: "", activeMs: 0, focusStart: null };
  });
}

function noteFieldValue(key, value) {
  if (!session) return;
  const t = tel[key];
  const v = (value === null || value === undefined) ? "" : String(value);
  if (v === t.lastValue) return;
  if (t.responseAtMs === null && v !== "") t.responseAtMs = activeElapsedMs();
  else if (t.responseAtMs !== null) t.changedAfter = true;
  t.lastValue = v;
  scheduleDraftSave();
}

function flushTypedFocus() {
  FORM_FIELDS.forEach((f) => {
    const t = tel[f.key];
    if (t && t.focusStart !== null) {
      t.activeMs += Date.now() - t.focusStart;
      t.focusStart = null;
    }
  });
}

function attachFieldListeners() {
  FORM_FIELDS.forEach((f) => {
    if (f.type === "radio") {
      document.querySelectorAll('input[name="' + f.name + '"]').forEach((el) => {
        el.addEventListener("change", () => noteFieldValue(f.key, el.value));
      });
      return;
    }
    const el = $(f.id);
    el.addEventListener("input",  () => noteFieldValue(f.key, el.value));
    el.addEventListener("change", () => noteFieldValue(f.key, el.value));
    if (f.typed) {
      el.addEventListener("focus", () => { if (!paused && session) tel[f.key].focusStart = Date.now(); });
      el.addEventListener("blur", () => {
        const t = tel[f.key];
        if (t && t.focusStart !== null) { t.activeMs += Date.now() - t.focusStart; t.focusStart = null; }
      });
    }
  });
}

function readField(f) {
  if (f.type === "radio") {
    const c = document.querySelector('input[name="' + f.name + '"]:checked');
    return c ? c.value : "";
  }
  return $(f.id).value;
}

function writeField(f, value) {
  if (f.type === "radio") {
    document.querySelectorAll('input[name="' + f.name + '"]').forEach((el) => { el.checked = (el.value === value); });
  } else {
    $(f.id).value = value || "";
  }
}

// ============================================================
// 4. DRAFT AUTOSAVE
// ============================================================
let draftTimer = null, draftInterval = null;

function buildDraft() {
  const values = {};
  FORM_FIELDS.forEach((f) => { values[f.key] = readField(f); });
  // Copy telemetry, counting any open focus time without changing state.
  const telCopy = {};
  FORM_FIELDS.forEach((f) => {
    const t = tel[f.key];
    const open = (t.focusStart !== null) ? Date.now() - t.focusStart : 0;
    telCopy[f.key] = { responseAtMs: t.responseAtMs, changedAfter: t.changedAfter,
                       lastValue: t.lastValue, activeMs: t.activeMs + open, focusStart: null };
  });
  return { session: Object.assign({}, session), values, tel: telCopy,
           activeMs: activeElapsedMs(), savedAt: new Date().toISOString() };
}

async function saveDraftNow() {
  if (!session) return;
  try { await saveDraft(buildDraft()); }
  catch (e) { showFormStatus("Warning: could not autosave. Do not close the app.", true); }
}

function scheduleDraftSave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 300);
}

function startAutosave() {
  stopAutosave();
  draftInterval = setInterval(saveDraftNow, AUTOSAVE_EVERY_MS);
}
function stopAutosave() {
  clearInterval(draftInterval); draftInterval = null;
  clearTimeout(draftTimer); draftTimer = null;
}

// Save immediately whenever the app is hidden (phone locked, app switched,
// call coming in). This is the most important moment to save.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveDraftNow();
});
window.addEventListener("pagehide", () => { saveDraftNow(); });

// Warn before the page is closed or reloaded during an assessment.
window.addEventListener("beforeunload", (e) => {
  if (session) { saveDraftNow(); e.preventDefault(); e.returnValue = ""; }
});

// Swallow the phone's Back button while the form is open, so it cannot
// close the app mid-assessment.
window.addEventListener("popstate", () => {
  if (session) history.pushState({ form: true }, "");
});

// ============================================================
// 5. SCREENS
// ============================================================
function showHome() {
  $("formScreen").classList.add("hidden");
  $("metaScreen").classList.remove("hidden");
  refreshHome();
}
function showForm() {
  $("metaScreen").classList.add("hidden");
  $("formScreen").classList.remove("hidden");
  window.scrollTo(0, 0);
  history.pushState({ form: true }, "");
}

// ============================================================
// 6. START / RESUME
// ============================================================
function openForm(newSession, draft) {
  session = newSession;
  saving = false;
  initTelemetry();
  FORM_FIELDS.forEach((f) => writeField(f, ""));
  if (draft) {
    FORM_FIELDS.forEach((f) => {
      writeField(f, draft.values[f.key]);
      if (draft.tel && draft.tel[f.key]) Object.assign(tel[f.key], draft.tel[f.key], { focusStart: null });
    });
  }
  paused = false;
  startClock(draft ? draft.activeMs : 0);
  $("activeRespondent").textContent = session.respondentId;
  setSaveButtonsEnabled(true);
  closeNav(); closeInterviewerPanel(true);
  $("formStatus").textContent = "";
  showForm();
  saveDraftNow();
  startAutosave();
}

$("startBtn").addEventListener("click", async () => {
  const interviewerId = await getSetting("interviewerId", "");
  if (!interviewerId) { showMetaStatus("Set up this phone first (interviewer ID and sync password).", true); return; }
  if (await loadDraft()) { showMetaStatus("Finish or delete the unfinished assessment first.", true); return; }

  const id = $("respondentId").value.trim();
  const idConfirm = $("respondentIdConfirm").value.trim();
  if (id === "") { showMetaStatus("Enter the respondent ID first.", true); return; }
  if (id !== idConfirm) { showMetaStatus("The two IDs do not match. Check and type again.", true); return; }

  const existing = (await getAllRecords()).filter((r) => r.respondentId === id).length;
  if (existing > 0 && !confirm("Respondent " + id + " already has " + existing +
      " saved assessment(s) on this phone.\n\nStart another one anyway?")) return;

  openForm({
    recordId: newUuid(),
    respondentId: id,
    respondentIdSource: (ridFromLink && id === ridFromLink) ? "link" : "typed",
    interviewerId: interviewerId,
    deviceId: await getDeviceId(),
    startedAt: new Date().toISOString(),
    resumeCount: 0,
    navMenuOpens: 0,
  }, null);
});

$("resumeDraftBtn").addEventListener("click", async () => {
  const draft = await loadDraft();
  if (!draft) { refreshHome(); return; }
  draft.session.resumeCount = (draft.session.resumeCount || 0) + 1;
  openForm(draft.session, draft);
});

$("discardDraftBtn").addEventListener("click", async () => {
  const draft = await loadDraft();
  if (!draft) { refreshHome(); return; }
  if (!confirm("Delete the unfinished assessment for " + draft.session.respondentId + "?\nThis cannot be undone.")) return;
  await clearDraft();
  showMetaStatus("Unfinished assessment deleted.", false);
  refreshHome();
});

// ============================================================
// 7. MENUS
// ============================================================
// App menu: part of the simulated app, so timing keeps running.
function openNav() {
  if (session) { session.navMenuOpens = (session.navMenuOpens || 0) + 1; scheduleDraftSave(); }
  $("navPane").classList.remove("hidden");
  $("navBackdrop").classList.remove("hidden");
}
function closeNav() {
  $("navPane").classList.add("hidden");
  $("navBackdrop").classList.add("hidden");
}
// Interviewer panel: pauses timing while open.
function openInterviewerPanel() {
  closeNav();
  flushTypedFocus();
  pauseClock();
  paused = true;
  $("ivPane").classList.remove("hidden");
  $("ivBackdrop").classList.remove("hidden");
  saveDraftNow();
}
function closeInterviewerPanel(silent) {
  $("ivPane").classList.add("hidden");
  $("ivBackdrop").classList.add("hidden");
  if (paused) { paused = false; resumeClock(); }
  if (!silent) saveDraftNow();
}

$("menuBtn").addEventListener("click", openNav);
$("navBackdrop").addEventListener("click", closeNav);
$("navCurrent").addEventListener("click", closeNav);
$("openInterviewerBtn").addEventListener("click", openInterviewerPanel);
$("ivBackdrop").addEventListener("click", () => closeInterviewerPanel(false));
$("resumeBtn").addEventListener("click", () => closeInterviewerPanel(false));

// ============================================================
// 8. END & SAVE
// ============================================================
function setSaveButtonsEnabled(on) {
  ["submitBtn", "endBtn", "discardBtn"].forEach((id) => { $(id).disabled = !on; });
}

async function endAndSave(endedVia) {
  if (!session || saving) return;      // double-tap guard
  saving = true;
  setSaveButtonsEnabled(false);
  flushTypedFocus();

  const record = {
    recordId: session.recordId,
    respondentId: session.respondentId,
    respondentIdSource: session.respondentIdSource,
    interviewerId: session.interviewerId,
    deviceId: session.deviceId,
    appVersion: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    startedAt: session.startedAt,
    endedAt: new Date().toISOString(),
    tzOffsetMin: -new Date().getTimezoneOffset(),
    totalTimeMs: activeElapsedMs(),
    endedVia: endedVia,
    resumeCount: session.resumeCount || 0,
    navMenuOpens: session.navMenuOpens || 0,
    syncedAt: null,
  };
  FORM_FIELDS.forEach((f) => { record[f.key] = readField(f); });
  FORM_FIELDS.forEach((f) => {
    const t = tel[f.key];
    record[f.key + "_responseAtMs"] = (t.responseAtMs === null) ? "" : t.responseAtMs;
    record[f.key + "_changedAfter"] = t.changedAfter ? "YES" : "";
    if (f.typed) record[f.key + "_activeMs"] = t.activeMs;
  });

  try {
    await saveRecordVerified(record);
  } catch (e) {
    saving = false;
    setSaveButtonsEnabled(true);
    closeInterviewerPanel(false);   // keeps the draft
    showFormStatus("NOT SAVED. The phone could not store this assessment. Do not close the app; call your supervisor.", true);
    alert("The assessment could NOT be saved on this phone.\n\nDo not close the app. Call your supervisor.\n\n(" + (e && e.message ? e.message : e) + ")");
    return;
  }

  // The record is safely stored; now the draft can go.
  stopAutosave();
  session = null;
  try { await clearDraft(); } catch (e) { /* harmless: home screen will offer to delete it */ }
  closeInterviewerPanel(true);
  $("respondentId").value = "";
  $("respondentIdConfirm").value = "";
  $("ridNote").classList.add("hidden");
  showHome();
  showMetaStatus("Assessment saved on this phone.", false);
  tryBackgroundSync();
}

$("endBtn").addEventListener("click", () => endAndSave("interviewer"));
$("submitBtn").addEventListener("click", () => endAndSave("submit"));

$("discardBtn").addEventListener("click", async () => {
  if (!session) return;
  if (!confirm("Discard this assessment? Nothing will be saved.")) return;
  stopAutosave();
  session = null;
  await clearDraft();
  closeInterviewerPanel(true);
  showHome();
  showMetaStatus("Assessment discarded.", false);
});

// ============================================================
// 9. HOME SCREEN
// ============================================================
function fmtTime(iso) {
  if (!iso) return "never";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

async function refreshHome() {
  try {
    const [interviewerId, passphrase, deviceId, draft, counts, lastOk, lastErr, lastBackupAt, lastBackupCount] = await Promise.all([
      getSetting("interviewerId", ""), getSetting("syncPassphrase", ""), getDeviceId(), loadDraft(),
      recordCounts(), getSetting("lastSyncOkAt", ""), getSetting("lastSyncError", ""),
      getSetting("lastBackupAt", ""), getSetting("lastBackupCount", 0),
    ]);
    const isSetUp = !!(interviewerId && passphrase);

    $("deviceLine").textContent = "Interviewer: " + (interviewerId || "not set") + "  •  Phone code: " + deviceId;
    if (!isSetUp && !setupOpenedManually) {
      $("setupCard").classList.remove("hidden");
      $("cancelSetupBtn").classList.add("hidden");
    }
    $("draftCard").classList.toggle("hidden", !draft);
    if (draft) $("draftRespondent").textContent = draft.session.respondentId;
    $("startCard").classList.toggle("hidden", !!draft || !interviewerId);

    const head = $("statusHeadline");
    if (counts.total === 0) {
      head.textContent = "No assessments saved yet.";
      head.className = "headline";
    } else if (counts.waiting === 0) {
      head.textContent = "✓ All " + counts.total + " assessment(s) sent to the server.";
      head.className = "headline ok";
    } else {
      head.textContent = counts.total + " saved on this phone  •  " + counts.waiting + " waiting to send";
      head.className = "headline pending";
    }
    $("statusDetail").textContent = "Last sent to server: " + fmtTime(lastOk) +
      (counts.waiting > 0 ? ". Sending happens automatically when there is internet." : "");
    $("syncError").textContent = (counts.waiting > 0 && lastErr) ? lastErr : "";
    $("lastBackup").textContent = "Last backup file: " + (lastBackupAt ? fmtTime(lastBackupAt) + " (" + lastBackupCount + " records)" : "never");
    $("versionInfo").textContent = "Version " + APP_VERSION + "  •  " +
      (navigator.serviceWorker && navigator.serviceWorker.controller ? "works offline ✓" : "offline mode not ready yet");
    await refreshWarnings();
  } catch (e) {
    showMetaStatus("Could not read phone storage: " + (e && e.message ? e.message : e), true);
  }
}

async function refreshWarnings() {
  const box = $("warnings");
  const msgs = [];
  if (!(navigator.serviceWorker && navigator.serviceWorker.controller)) {
    msgs.push("Offline mode is not ready. Keep internet on, then close and reopen the app once.");
  }
  if (persistState === "denied") {
    msgs.push("This phone may delete app data when storage is low. Install the app on the home screen to protect it.");
  }
  const free = await freeStorageBytes();
  if (free !== null && free < LOW_STORAGE_WARN_BYTES) {
    msgs.push("Phone storage is almost full. Free up space before the next assessment.");
  }
  box.innerHTML = "";
  msgs.forEach((m) => { const p = document.createElement("p"); p.className = "warning"; p.textContent = m; box.appendChild(p); });
}

let metaStatusTimer = null;
function showMetaStatus(msg, isError) {
  const el = $("metaStatus");
  el.textContent = msg;
  el.style.color = isError ? "#b42318" : "#027a48";
  clearTimeout(metaStatusTimer);
  if (!isError) metaStatusTimer = setTimeout(() => { el.textContent = ""; }, 6000);
}
function showFormStatus(msg, isError) {
  const el = $("formStatus");
  el.textContent = msg;
  el.style.color = isError ? "#b42318" : "#027a48";
}

// ============================================================
// 10. SETUP
// ============================================================
let setupOpenedManually = false;

$("saveSetupBtn").addEventListener("click", async () => {
  const iv = $("interviewerIdInput").value.trim();
  const pass = $("passphraseInput").value.trim();
  const hadPass = !!(await getSetting("syncPassphrase", ""));
  if (!iv) { showMetaStatus("Enter the interviewer ID.", true); return; }
  if (!pass && !hadPass) { showMetaStatus("Enter the sync password.", true); return; }
  await setSetting("interviewerId", iv);
  if (pass) await setSetting("syncPassphrase", pass);
  $("passphraseInput").value = "";
  $("setupCard").classList.add("hidden");
  setupOpenedManually = false;
  showMetaStatus("Phone set up.", false);
  await refreshHome();
  tryBackgroundSync();
});

$("changeSetupBtn").addEventListener("click", async () => {
  setupOpenedManually = true;
  $("interviewerIdInput").value = await getSetting("interviewerId", "");
  $("passphraseInput").value = "";
  $("passphraseInput").placeholder = "Leave blank to keep the current password";
  $("cancelSetupBtn").classList.remove("hidden");
  $("setupCard").classList.remove("hidden");
  $("supervisorTools").open = false;
  window.scrollTo(0, 0);
});
$("cancelSetupBtn").addEventListener("click", () => {
  setupOpenedManually = false;
  $("setupCard").classList.add("hidden");
  refreshHome();
});

// ============================================================
// 11. BACKUP FILE (CSV)
// ============================================================
function csvCell(v) {
  const s = (v === undefined || v === null) ? "" : String(v);
  return '"' + s.replace(/"/g, '""') + '"';
}

async function exportCsv() {
  const rows = await getAllRecords();
  if (rows.length === 0) return 0;

  const idCounts = {};
  rows.forEach((r) => { idCounts[r.respondentId] = (idCounts[r.respondentId] || 0) + 1; });

  const keySet = new Set(LEADING_COLUMNS);
  rows.forEach((r) => Object.keys(r).forEach((k) => keySet.add(k)));
  const headers = Array.from(keySet);

  const lines = [headers.map(csvCell).join(",")];
  rows.forEach((r) => {
    const e = Object.assign({}, r, { duplicateOnPhone: idCounts[r.respondentId] > 1 ? "YES" : "" });
    lines.push(headers.map((h) => csvCell(e[h])).join(","));
  });

  const deviceId = await getDeviceId();
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) + "_" + pad(now.getHours()) + pad(now.getMinutes());
  const filename = "competency_" + deviceId + "_" + stamp + "_" + rows.length + "records.csv";

  const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);

  await setSetting("lastBackupAt", now.toISOString());
  await setSetting("lastBackupCount", rows.length);
  return rows.length;
}

$("exportBtn").addEventListener("click", async () => {
  try {
    const n = await exportCsv();
    showMetaStatus(n === 0 ? "Nothing to back up yet." :
      "Backup file with " + n + " record(s) saved to the phone's Downloads folder.", n === 0);
    refreshHome();
  } catch (e) {
    showMetaStatus("Backup failed: " + (e && e.message ? e.message : e), true);
  }
});

// ============================================================
// 12. CLEAR PHONE (supervisor only)
// ============================================================
// Allowed only when every record has reached the server. A backup file
// is downloaded first. Phone code, interviewer and password are kept.
$("clearBtn").addEventListener("click", async () => {
  const c = await recordCounts();
  if (c.total === 0) { showMetaStatus("There are no records to clear.", true); return; }
  if (c.waiting > 0) {
    showMetaStatus("Cannot clear: " + c.waiting + " record(s) have not reached the server yet. Send them first.", true);
    return;
  }
  const typed = prompt("This deletes all " + c.total + " assessment(s) from this phone.\n" +
                       "They are already on the server. A backup file will be saved first.\n\n" +
                       "Type DELETE to continue.");
  if (typed === null) return;
  if (typed.trim().toUpperCase() !== "DELETE") { showMetaStatus("Not cleared.", true); return; }

  const n = await exportCsv();
  if (!confirm("A backup file with " + n + " record(s) was saved.\n\nPress OK to delete the records from this phone.")) {
    showMetaStatus("Clear cancelled. Records kept.", false); return;
  }
  await recordsStore.clear();
  showMetaStatus("Phone cleared. Backup file was saved first.", false);
  refreshHome();
});

// ============================================================
// 13. SYNC WIRING
// ============================================================
async function tryBackgroundSync(manual) {
  const r = await syncNow();
  if (manual) {
    if (r.skipped) showMetaStatus("Already sending…", false);
    else if (r.noPassphrase) showMetaStatus("Set the sync password first (Supervisor tools).", true);
    else if (r.failed > 0) showMetaStatus("Sent " + r.pushed + ", not sent " + r.failed + ". " + r.error, true);
    else if (r.pushed > 0) showMetaStatus("Sent " + r.pushed + " assessment(s) to the server.", false);
    else showMetaStatus("Nothing new to send.", false);
  }
  if (!session) refreshHome();
}

$("syncNowBtn").addEventListener("click", async () => {
  $("syncNowBtn").disabled = true;
  showMetaStatus("Sending…", false);
  try { await tryBackgroundSync(true); } finally { $("syncNowBtn").disabled = false; }
});

window.addEventListener("online", () => tryBackgroundSync());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !session) tryBackgroundSync();
});
setInterval(() => tryBackgroundSync(), AUTO_SYNC_EVERY_MS);

// ============================================================
// 14. INSTALL, OFFLINE, STORAGE PROTECTION
// ============================================================
let deferredInstall = null;
let persistState = "unknown";

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e;
  $("installBtn").classList.remove("hidden");
});
$("installBtn").addEventListener("click", async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  $("installBtn").classList.add("hidden");
  persistState = await requestPersistentStorage();
  refreshHome();
});
window.addEventListener("appinstalled", async () => {
  persistState = await requestPersistentStorage();
  refreshHome();
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("service-worker.js").catch((err) => console.log("Service worker failed:", err));
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!session) refreshHome(); });
}

// ============================================================
// 15. INIT
// ============================================================
// A survey app (ODK, Survey Solutions) can open this app with the ID in the
// link: https://<site>/CompetencyApp/?rid=SVY-04821 . The ID is pre-filled
// in both boxes; the interviewer still checks it before starting.
function readRespondentIdFromLink() {
  const p = new URLSearchParams(location.search);
  const rid = (p.get("rid") || p.get("respondent_id") || "").trim();
  if (!rid) return;
  ridFromLink = rid;
  $("respondentId").value = rid;
  $("respondentIdConfirm").value = rid;
  const note = $("ridNote");
  note.textContent = "ID received from the survey link. Check it is correct before starting.";
  note.classList.remove("hidden");
  // Remove it from the address so a later reload does not reuse it.
  history.replaceState(null, "", location.pathname);
}

async function init() {
  attachFieldListeners();
  readRespondentIdFromLink();
  try {
    const moved = await migrateLegacyStore();
    if (moved > 0) showMetaStatus(moved + " assessment(s) from the old version were kept and will be re-sent.", false);
  } catch (e) {
    showMetaStatus("Could not upgrade old data: " + (e && e.message ? e.message : e) + ". Do not clear this phone; call your supervisor.", true);
  }
  persistState = await requestPersistentStorage();
  showHome();
  tryBackgroundSync();
}

init();
