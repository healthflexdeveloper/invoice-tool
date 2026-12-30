/* Local storage (IndexedDB) + backup/restore helpers for the invoice desk. */

import { BILLED_TO_CLIENT } from "./billed-to.js";

export const DB_NAME = "invoice-desk";
export const DB_VERSION = 1;
const LAST_PROFILE_KEY = "invoiceDesk.lastProfileId";
const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
const SIGNATURE_TYPES = {
  "image/png": { magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ext: "png" },
  "image/jpeg": { magic: [0xff, 0xd8, 0xff], ext: "jpg" },
  "image/webp": { magic: null, ext: "webp" },
};

let dbPromise = null;

export function newId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch (e) { /* fall through */ }
  return "p-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

export function clean(value) {
  return String(value == null ? "" : value).trim();
}

/* ---------------------------------------------------------------- base64 */

export function bytesToBase64(bytes) {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function base64ToBytes(b64) {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const comma = res.indexOf(",");
      resolve(comma >= 0 ? res.slice(comma + 1) : "");
    };
    reader.onerror = () => reject(new Error("Could not read the signature image."));
    reader.readAsDataURL(blob);
  });
}

function bytesLookLike(bytes, mime) {
  if (mime === "image/png") {
    return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b);
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/webp") {
    const tag = (i) => String.fromCharCode(bytes[i] || 0);
    return bytes.length >= 12 && tag(0) + tag(1) + tag(2) + tag(3) === "RIFF"
      && tag(8) + tag(9) + tag(10) + tag(11) === "WEBP";
  }
  return false;
}

/* ---------------------------------------------------------------- ui prefs */

export function getLastProfileId() {
  try { return localStorage.getItem(LAST_PROFILE_KEY) || ""; } catch (e) { return ""; }
}

export function setLastProfileId(id) {
  try {
    if (id) localStorage.setItem(LAST_PROFILE_KEY, id);
    else localStorage.removeItem(LAST_PROFILE_KEY);
  } catch (e) { /* private mode */ }
}

/* ---------------------------------------------------------------- IndexedDB */

export function isStorageAvailable() {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

export function openDb() {
  if (!isStorageAvailable()) {
    return Promise.reject(new Error("Local storage is not available in this browser."));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("profiles")) {
          db.createObjectStore("profiles", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { try { db.close(); } catch (e) { /* ignore */ } };
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error("Could not open local storage."));
      req.onblocked = () => reject(new Error("Local storage is blocked by another tab."));
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

function reqDone(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Storage request failed."));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Storage transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("Storage transaction was aborted."));
  });
}

function sortProfiles(list) {
  return list.slice().sort((a, b) => {
    const ao = Number.isFinite(a.order) ? a.order : 0;
    const bo = Number.isFinite(b.order) ? b.order : 0;
    if (ao !== bo) return ao - bo;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

export async function listProfiles() {
  const db = await openDb();
  const tx = db.transaction("profiles", "readonly");
  const all = await reqDone(tx.objectStore("profiles").getAll());
  return sortProfiles(Array.isArray(all) ? all : []);
}

export async function saveProfile(profile) {
  const db = await openDb();
  const tx = db.transaction("profiles", "readwrite");
  tx.objectStore("profiles").put(profile);
  await txDone(tx);
  return profile;
}

/* ---------------------------------------------------------------- validation */

/** Validate the profile dialog input; mirrors the local tool's messages. */
export function validateProfileInput(raw, existingProfiles, originalId) {
  const name = clean(raw.name);
  if (!name) throw new Error("Add the name that should appear at the top of the invoice.");
  const bankIn = raw.bank || {};
  const branchRaw = Array.isArray(bankIn.branch_lines) ? bankIn.branch_lines : [bankIn.branch_lines || ""];
  const bank = {
    account_name: clean(bankIn.account_name),
    account_number: clean(bankIn.account_number),
    account_type: clean(bankIn.account_type),
    ifsc: clean(bankIn.ifsc).toUpperCase(),
    bank_name: clean(bankIn.bank_name),
    branch_lines: [clean(branchRaw[0]), clean(branchRaw[1])],
    pan: clean(bankIn.pan),
  };
  if (!bank.account_name) throw new Error("Add the account holder name for the bank details.");
  if (!bank.account_number) throw new Error("Add the bank account number.");
  if (!bank.ifsc) throw new Error("Add the IFSC code.");
  if (!bank.bank_name) throw new Error("Add the bank name.");

  const others = existingProfiles.filter((p) => p.id !== originalId);
  const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (!originalId) {
    if (others.some((p) => sameName(p.name, name))) {
      throw new Error("Someone with this name already exists. Pick them from the list to edit their details.");
    }
  } else {
    const original = existingProfiles.find((p) => p.id === originalId);
    if (!original) {
      throw new Error("That person is no longer in the list — close this and pick them again.");
    }
    if (!sameName(name, original.name) && others.some((p) => sameName(p.name, name))) {
      throw new Error("Someone else already uses that name. Choose a different name.");
    }
  }
  const pan = clean(raw.pan);
  if (!bank.pan) bank.pan = pan; // footer PAN falls back to the person's PAN
  return {
    name,
    pan,
    signer: clean(raw.signer) || name,
    bank,
  };
}

/* ---------------------------------------------------------------- backup */

/** Build the JSON backup object from what is stored in IndexedDB. */
export async function exportData() {
  const profiles = await listProfiles();
  const outProfiles = [];
  for (const p of profiles) {
    let signature = null;
    if (p.signature && p.signature.blob) {
      signature = {
        mime: p.signature.mime,
        dataBase64: await blobToBase64(p.signature.blob),
      };
    }
    outProfiles.push({
      name: p.name,
      pan: p.pan || "",
      signer: p.signer || p.name,
      bank: {
        account_name: p.bank?.account_name || "",
        account_number: p.bank?.account_number || "",
        account_type: p.bank?.account_type || "",
        ifsc: p.bank?.ifsc || "",
        bank_name: p.bank?.bank_name || "",
        branch_lines: Array.isArray(p.bank?.branch_lines) ? p.bank.branch_lines.slice(0, 2) : ["", ""],
        pan: p.bank?.pan || "",
      },
      nextInvoiceNo: Math.max(1, parseInt(p.nextInvoiceNo, 10) || 1),
      signature,
    });
  }
  return {
    app: "invoice-desk",
    version: 1,
    exportedAt: new Date().toISOString(),
    // Billed-to is fixed in the app; it is included for reference only and ignored on restore.
    client: {
      name: BILLED_TO_CLIENT.name,
      address_lines: BILLED_TO_CLIENT.address_lines.slice(),
      gst: BILLED_TO_CLIENT.gst,
      pan: BILLED_TO_CLIENT.pan,
    },
    profiles: outProfiles,
  };
}

/**
 * Validate an imported backup object and turn it into storable profiles.
 * Any client block in the file is ignored: billed-to is fixed in the app.
 * Throws an Error with a user-facing message when the file is not usable.
 */
export function normalizeBackup(obj, makeId = newId) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("This file is not an Invoice desk backup.");
  }
  if (obj.app !== "invoice-desk") {
    throw new Error("This file is not an Invoice desk backup.");
  }
  if (obj.version !== 1) {
    throw new Error("This backup was made by a different version of the invoice desk and can't be restored here.");
  }
  if (!Array.isArray(obj.profiles)) {
    throw new Error("This backup file is missing its billing people.");
  }

  const seen = new Set();
  const profiles = obj.profiles.map((raw, idx) => {
    if (!raw || typeof raw !== "object") {
      throw new Error(`Billing person ${idx + 1} in this backup is incomplete.`);
    }
    const name = clean(raw.name);
    if (!name) throw new Error(`Billing person ${idx + 1} in this backup has no name.`);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error(`This backup lists “${name}” more than once.`);
    seen.add(key);
    const bankIn = raw.bank && typeof raw.bank === "object" ? raw.bank : {};
    const branchRaw = Array.isArray(bankIn.branch_lines) ? bankIn.branch_lines : [];
    const bank = {
      account_name: clean(bankIn.account_name),
      account_number: clean(bankIn.account_number),
      account_type: clean(bankIn.account_type),
      ifsc: clean(bankIn.ifsc).toUpperCase(),
      bank_name: clean(bankIn.bank_name),
      branch_lines: [clean(branchRaw[0]), clean(branchRaw[1])],
      pan: clean(bankIn.pan),
    };
    if (!bank.account_name || !bank.account_number || !bank.ifsc || !bank.bank_name) {
      throw new Error(`The bank details for “${name}” in this backup are incomplete.`);
    }
    const pan = clean(raw.pan);
    if (!bank.pan) bank.pan = pan; // footer PAN falls back to the person's PAN
    let signature = null;
    if (raw.signature != null) {
      const sig = raw.signature;
      const mime = clean(sig.mime).toLowerCase();
      if (!SIGNATURE_TYPES[mime]) {
        throw new Error(`The signature for “${name}” in this backup is not a supported image.`);
      }
      if (typeof sig.dataBase64 !== "string" || !sig.dataBase64) {
        throw new Error(`The signature for “${name}” in this backup is empty.`);
      }
      let bytes;
      try {
        bytes = base64ToBytes(sig.dataBase64.replace(/\s+/g, ""));
      } catch (err) {
        throw new Error(`The signature for “${name}” in this backup could not be read.`);
      }
      if (!bytes.length || bytes.length > MAX_SIGNATURE_BYTES) {
        throw new Error(`The signature for “${name}” in this backup is empty or too large.`);
      }
      if (!bytesLookLike(bytes, mime)) {
        throw new Error(`The signature for “${name}” in this backup is not a valid image.`);
      }
      signature = { mime, bytes };
    }
    const next = parseInt(raw.nextInvoiceNo, 10);
    return {
      id: makeId(),
      name,
      pan,
      signer: clean(raw.signer) || name,
      bank,
      nextInvoiceNo: Number.isFinite(next) && next >= 1 ? next : 1,
      signature,
      createdAt: Date.now() + idx,
      order: idx,
    };
  });

  return { profiles };
}

/** Replace the stored billing people with the given normalized profiles. */
export async function importData(normalized) {
  const db = await openDb();
  const stored = normalized.profiles.map((p) => {
    let signature = null;
    if (p.signature) {
      signature = {
        blob: new Blob([p.signature.bytes], { type: p.signature.mime }),
        mime: p.signature.mime,
      };
    }
    return {
      id: p.id,
      name: p.name,
      pan: p.pan,
      signer: p.signer,
      bank: p.bank,
      nextInvoiceNo: p.nextInvoiceNo,
      signature,
      createdAt: p.createdAt,
      order: p.order,
    };
  });
  const tx = db.transaction("profiles", "readwrite");
  const profileStore = tx.objectStore("profiles");
  profileStore.clear();
  for (const p of stored) profileStore.put(p);
  await txDone(tx);
  return { profiles: sortProfiles(stored) };
}
