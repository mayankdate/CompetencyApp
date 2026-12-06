/*
  storage.js — everything saved on the phone (IndexedDB via localforage).

  Three separate stores, so settings can never be mistaken for records:
    records   — one entry per COMPLETED assessment, keyed by recordId (UUID)
    settings  — device ID, interviewer ID, sync passphrase, sync/backup log
    draft     — the single assessment currently in progress (autosaved)

  Older builds (v0.06 and earlier) kept records AND the passphrase in one
  store ("assessments"). migrateLegacyStore() copies them across once.
*/

const DB_NAME = "competency-app";
const recordsStore  = localforage.createInstance({ name: DB_NAME, storeName: "records" });
const settingsStore = localforage.createInstance({ name: DB_NAME, storeName: "settings" });
const draftStore    = localforage.createInstance({ name: DB_NAME, storeName: "draft" });
const DRAFT_KEY = "current";

// ---------- IDs ----------
function newUuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  // Fallback for older browsers: RFC 4122 v4 from getRandomValues.
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}

// Short, readable phone code shown to interviewers (e.g. "K7Q2MX").
// Avoids look-alike characters (0/O, 1/I/L).
function newDeviceCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => alphabet[x % alphabet.length]).join("");
}

// ---------- settings ----------
async function getSetting(key, fallback) {
  const v = await settingsStore.getItem(key);
  return (v === null || v === undefined) ? fallback : v;
}
async function setSetting(key, value) {
  await settingsStore.setItem(key, value);
}

// The device code is created once and never changes on this phone.
async function getDeviceId() {
  let id = await settingsStore.getItem("deviceId");
  if (!id) {
    id = newDeviceCode();
    await settingsStore.setItem("deviceId", id);
  }
  return id;
}

// ---------- records ----------
// Save, then read back to prove it is really on disk before we report
// success. Throws if anything goes wrong; callers must catch.
async function saveRecordVerified(record) {
  await recordsStore.setItem(record.recordId, record);
  const check = await recordsStore.getItem(record.recordId);
  if (!check || check.recordId !== record.recordId) {
    throw new Error("Record did not read back after saving.");
  }
}

async function getAllRecords() {
  const rows = [];
  await recordsStore.iterate((value) => {
    if (value && typeof value === "object" && value.recordId) rows.push(value);
  });
  rows.sort((a, b) => String(a.endedAt).localeCompare(String(b.endedAt)));
  return rows;
}

async function recordCounts() {
  let total = 0, waiting = 0;
  await recordsStore.iterate((value) => {
    if (!value || !value.recordId) return;
    total += 1;
    if (!value.syncedAt) waiting += 1;
  });
  return { total, waiting, sent: total - waiting };
}

// ---------- draft ----------
async function saveDraft(draft) { await draftStore.setItem(DRAFT_KEY, draft); }
async function loadDraft()      { return await draftStore.getItem(DRAFT_KEY); }
async function clearDraft()     { await draftStore.removeItem(DRAFT_KEY); }

// ---------- one-time migration from v0.06 and earlier ----------
async function migrateLegacyStore() {
  if (await settingsStore.getItem("legacyMigrated")) return 0;
  const legacy = localforage.createInstance({ name: DB_NAME, storeName: "assessments" });
  const entries = [];
  await legacy.iterate((value, key) => { entries.push([key, value]); });
  const deviceId = await getDeviceId();
  let moved = 0;

  for (const [key, value] of entries) {
    if (key === "__device_passphrase__") {
      if (value && !(await settingsStore.getItem("syncPassphrase"))) {
        await settingsStore.setItem("syncPassphrase", value);
      }
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const rec = Object.assign({}, value);
    rec.recordId = newUuid();
    rec.legacyId = value.id;                 // old millisecond id, kept for audit
    delete rec.id;
    delete rec.synced;
    rec.deviceId = deviceId;
    rec.interviewerId = "";
    rec.appVersion = "v0.06-or-earlier";
    rec.schemaVersion = 1;
    rec.endedAt = new Date(Number(value.id) || 0).toISOString();
    // Re-send everything to the new table so it is complete. Whether the
    // record had reached the OLD table is kept for the audit trail.
    rec.legacySynced = value.synced ? "YES" : "";
    rec.syncedAt = null;
    await saveRecordVerified(rec);
    moved += 1;
  }
  // Only after every record has been copied and verified do we mark the
  // migration done. The legacy store is left untouched as an extra backup.
  await settingsStore.setItem("legacyMigrated", new Date().toISOString());
  return moved;
}

// ---------- device protection ----------
// Ask the browser not to delete our data under storage pressure.
async function requestPersistentStorage() {
  if (!navigator.storage || !navigator.storage.persist) return "unsupported";
  try {
    if (await navigator.storage.persisted()) return "granted";
    return (await navigator.storage.persist()) ? "granted" : "denied";
  } catch (e) { return "unsupported"; }
}

async function freeStorageBytes() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  try {
    const e = await navigator.storage.estimate();
    return (e.quota || 0) - (e.usage || 0);
  } catch (e) { return null; }
}
