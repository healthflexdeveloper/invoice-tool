/* Invoice desk front-end: drop receipts, review rows, generate a PDF — all in the browser. */

import { amountInWords, formatIndian, parseAmount } from "./money.js";
import { parsePdfBytes } from "./rapido-parser.js";
import { renderInvoice } from "./invoice-pdf.js";
import * as store from "./store.js";

const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

const state = {
  rows: [],
  busy: false,
  nextId: 1,
  digits: 2,
  profiles: [],
  selectedId: null,
  client: null,
  editingId: null,
  storageOK: true,
  sig: { pendingBlob: null, pendingMime: "", remove: false, previewUrl: "", currentUrl: "" },
  resultUrl: "",
  pendingImport: null,
};

const $ = (id) => document.getElementById(id);
const els = {
  issuer: $("issuerName"),
  profileSelect: $("profileSelect"),
  editProfile: $("editProfile"),
  invoiceNo: $("invoiceNo"),
  invoiceNoHint: $("invoiceNoHint"),
  date: $("invoiceDate"),
  dateHint: $("dateHint"),
  client: $("clientName"),
  editClient: $("editClient"),
  totalAmount: $("totalAmount"),
  totalWords: $("totalWords"),
  totalCount: $("totalCount"),
  setupPrompt: $("setupPrompt"),
  setupClient: $("setupClient"),
  setupProfile: $("setupProfile"),
  dropzone: $("dropzone"),
  fileInput: $("fileInput"),
  busy: $("busy"),
  message: $("message"),
  ledger: $("ledger"),
  rows: $("rows"),
  emptyState: $("emptyState"),
  addRow: $("addRow"),
  generate: $("generate"),
  openData: $("openData"),
  result: $("result"),
  profileDialog: $("profileDialog"),
  profileForm: $("profileForm"),
  profileDialogTitle: $("profileDialogTitle"),
  profileError: $("profileError"),
  profileSave: $("profileSave"),
  profileCancel: $("profileCancel"),
  pfName: $("pfName"),
  pfPan: $("pfPan"),
  pfSigner: $("pfSigner"),
  pfAccName: $("pfAccName"),
  pfAccNo: $("pfAccNo"),
  pfAccType: $("pfAccType"),
  pfIfsc: $("pfIfsc"),
  pfBank: $("pfBank"),
  pfBranch1: $("pfBranch1"),
  pfBranch2: $("pfBranch2"),
  pfBankPan: $("pfBankPan"),
  sigFile: $("sigFile"),
  sigChoose: $("sigChoose"),
  sigRemove: $("sigRemove"),
  sigImage: $("sigImage"),
  sigEmpty: $("sigPreviewEmpty"),
  clientDialog: $("clientDialog"),
  clientForm: $("clientForm"),
  clientError: $("clientError"),
  clientSave: $("clientSave"),
  clientCancel: $("clientCancel"),
  clName: $("clName"),
  clAddr1: $("clAddr1"),
  clAddr2: $("clAddr2"),
  clGst: $("clGst"),
  clPan: $("clPan"),
  dataDialog: $("dataDialog"),
  dataError: $("dataError"),
  dataClose: $("dataClose"),
  exportBackup: $("exportBackup"),
  importFile: $("importFile"),
  importChoose: $("importChoose"),
  importSummary: $("importSummary"),
  importConfirm: $("importConfirm"),
};

/* ---------------------------------------------------------------- helpers */

function padNo(n, minLen = 0) {
  return String(n).padStart(Math.max(state.digits, minLen), "0");
}

function shortPlace(address) {
  const parts = String(address || "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  if (/^\d+$/.test(parts[0]) && parts[1]) return parts[0] + ", " + parts[1];
  return parts[0];
}

function todayStr() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${d.getFullYear()}`;
}

function showError(text) {
  els.message.textContent = text;
  els.message.hidden = false;
}

function clearError() {
  els.message.hidden = true;
  els.message.textContent = "";
}

function setHint(el, text, isError) {
  el.textContent = text;
  el.classList.toggle("error", Boolean(isError));
}

function showDialogError(el, text) {
  el.textContent = text;
  el.hidden = false;
}

function hideDialogError(el) {
  el.hidden = true;
  el.textContent = "";
}

function openDialog(dialog) {
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
}

function closeDialog(dialog) {
  if (typeof dialog.close === "function") {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.className = "visually-hidden";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 20000);
}

/* ---------------------------------------------------------------- profiles */

function findProfile(id) {
  return state.profiles.find((p) => p.id === id) || null;
}

function sortProfilesInState() {
  state.profiles.sort((a, b) => {
    const ao = Number.isFinite(a.order) ? a.order : 0;
    const bo = Number.isFinite(b.order) ? b.order : 0;
    if (ao !== bo) return ao - bo;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

function selectProfileById(id) {
  const p = findProfile(id);
  if (!p) return;
  state.selectedId = p.id;
  store.setLastProfileId(p.id);
  els.profileSelect.value = p.id;
  els.editProfile.hidden = false;
  els.invoiceNo.value = padNo(p.nextInvoiceNo);
  els.invoiceNo.dataset.auto = "yes";
  els.invoiceNo.removeAttribute("aria-invalid");
  els.issuer.textContent = p.name;
  setHint(els.invoiceNoHint, "Next number for " + p.name, false);
}

function renderProfileOptions(preferredId) {
  els.profileSelect.textContent = "";
  state.profiles.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    els.profileSelect.appendChild(opt);
  });
  const addOpt = document.createElement("option");
  addOpt.value = "__new__";
  addOpt.textContent = "+ Add someone new…";
  els.profileSelect.appendChild(addOpt);

  const wanted = preferredId || store.getLastProfileId();
  let target = wanted ? findProfile(wanted) : null;
  if (!target && state.profiles.length) target = state.profiles[0];
  if (target) {
    selectProfileById(target.id);
  } else {
    state.selectedId = null;
    els.invoiceNo.value = "";
    els.editProfile.hidden = true;
    els.issuer.textContent = "Invoice desk";
    setHint(els.invoiceNoHint, "", false);
  }
}

function updateClientStub() {
  els.client.textContent = state.client && state.client.name ? state.client.name : "Not set";
}

function updateSetupPrompt() {
  const needClient = !state.client;
  const needProfile = state.profiles.length === 0;
  els.setupPrompt.hidden = !(needClient || needProfile);
  els.setupClient.hidden = !needClient;
  els.setupProfile.hidden = !needProfile;
}

/* ---------------------------------------------------------------- profile dialog */

function revokeSigUrls() {
  for (const key of ["previewUrl", "currentUrl"]) {
    if (state.sig[key]) {
      try { URL.revokeObjectURL(state.sig[key]); } catch (e) { /* ignore */ }
      state.sig[key] = "";
    }
  }
}

function renderSignaturePreview() {
  const s = state.sig;
  const src = s.previewUrl || (!s.remove ? s.currentUrl : "");
  if (src) {
    els.sigImage.src = src;
    els.sigImage.hidden = false;
    els.sigEmpty.hidden = true;
  } else {
    els.sigImage.removeAttribute("src");
    els.sigImage.hidden = true;
    els.sigEmpty.hidden = false;
  }
  els.sigRemove.hidden = !src;
}

function fillProfileDialog(profile) {
  state.editingId = profile ? profile.id : null;
  els.profileDialogTitle.textContent = profile ? "Edit issuer & bank details" : "Add a new person";
  const bank = (profile && profile.bank) || {};
  const branches = bank.branch_lines || [];
  els.pfName.value = profile ? profile.name : "";
  els.pfPan.value = profile ? (profile.pan || "") : "";
  els.pfSigner.value = profile ? (profile.signer || "") : "";
  els.pfAccName.value = bank.account_name || "";
  els.pfAccNo.value = bank.account_number || "";
  els.pfAccType.value = bank.account_type || "";
  els.pfIfsc.value = bank.ifsc || "";
  els.pfBank.value = bank.bank_name || "";
  els.pfBranch1.value = branches[0] || "";
  els.pfBranch2.value = branches[1] || "";
  els.pfBankPan.value = bank.pan || "";
  revokeSigUrls();
  state.sig = {
    pendingBlob: null,
    pendingMime: "",
    remove: false,
    previewUrl: "",
    currentUrl: profile && profile.signature && profile.signature.blob
      ? URL.createObjectURL(profile.signature.blob)
      : "",
  };
  els.sigFile.value = "";
  hideDialogError(els.profileError);
  els.profileSave.disabled = false;
  renderSignaturePreview();
}

function openProfileDialog(profile) {
  fillProfileDialog(profile);
  openDialog(els.profileDialog);
  requestAnimationFrame(() => els.pfName.focus());
}

function closeProfileDialog() {
  closeDialog(els.profileDialog);
  revokeSigUrls();
  state.sig = { pendingBlob: null, pendingMime: "", remove: false, previewUrl: "", currentUrl: "" };
  if (els.profileSelect.value === "__new__" && state.selectedId) {
    els.profileSelect.value = state.selectedId;
  }
}

function pngMagic(bytes) {
  const m = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.length >= 8 && m.every((b, i) => bytes[i] === b);
}

function jpgMagic(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function webpMagic(bytes) {
  if (bytes.length < 12) return false;
  const tag = (i) => String.fromCharCode(bytes[i]);
  return tag(0) + tag(1) + tag(2) + tag(3) === "RIFF" && tag(8) + tag(9) + tag(10) + tag(11) === "WEBP";
}

function allowedSigKindByName(file) {
  const lower = (file.name || "").toLowerCase();
  const type = (file.type || "").toLowerCase();
  if (type === "image/png" || lower.endsWith(".png")) return "png";
  if (type === "image/jpeg" || type === "image/jpg" || lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "jpg";
  if (type === "image/webp" || lower.endsWith(".webp")) return "webp";
  return "";
}

async function webpToPng(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    throw new Error("Could not read that WebP image. Try a PNG or JPG instead.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not convert that WebP image. Try a PNG or JPG instead.");
  ctx.drawImage(bitmap, 0, 0);
  if (typeof bitmap.close === "function") bitmap.close();
  const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!out) throw new Error("Could not convert that WebP image. Try a PNG or JPG instead.");
  return out;
}

async function handleSigFile(file) {
  if (!file) return;
  hideDialogError(els.profileError);
  const allowed = allowedSigKindByName(file);
  if (!allowed) {
    showDialogError(els.profileError, "Use a PNG, JPG or WebP image for the signature.");
    return;
  }
  if (file.size > MAX_SIGNATURE_BYTES) {
    showDialogError(els.profileError, "That signature image is over 2 MB. Use a smaller PNG or JPG.");
    return;
  }
  if (!file.size) {
    showDialogError(els.profileError, "Signature image is empty. Upload a PNG or JPG.");
    return;
  }
  let head;
  try {
    head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  } catch (err) {
    showDialogError(els.profileError, "Could not read that image. Try another file.");
    return;
  }
  let blob = file;
  let mime = "";
  try {
    if (pngMagic(head)) mime = "image/png";
    else if (jpgMagic(head)) mime = "image/jpeg";
    else if (webpMagic(head)) mime = "image/webp";
    else {
      showDialogError(els.profileError, "Signature file is not a valid PNG, JPG or WebP image.");
      return;
    }
    if (mime === "image/webp") {
      blob = await webpToPng(file);
      mime = "image/png";
    }
  } catch (err) {
    showDialogError(els.profileError, err.message || "Could not read that image. Try another file.");
    return;
  }
  const s = state.sig;
  if (s.previewUrl) {
    try { URL.revokeObjectURL(s.previewUrl); } catch (e) { /* ignore */ }
  }
  s.pendingBlob = blob;
  s.pendingMime = mime;
  s.remove = false;
  s.previewUrl = URL.createObjectURL(blob);
  renderSignaturePreview();
}

async function saveProfileSubmit(e) {
  e.preventDefault();
  hideDialogError(els.profileError);
  const existing = state.editingId ? findProfile(state.editingId) : null;
  let input;
  try {
    input = store.validateProfileInput({
      name: els.pfName.value,
      pan: els.pfPan.value,
      signer: els.pfSigner.value,
      bank: {
        account_name: els.pfAccName.value,
        account_number: els.pfAccNo.value,
        account_type: els.pfAccType.value,
        ifsc: els.pfIfsc.value,
        bank_name: els.pfBank.value,
        branch_lines: [els.pfBranch1.value, els.pfBranch2.value],
        pan: els.pfBankPan.value,
      },
    }, state.profiles, existing ? existing.id : null);
  } catch (err) {
    showDialogError(els.profileError, err.message || "Could not save these details.");
    return;
  }

  const s = state.sig;
  let signature;
  if (s.pendingBlob) signature = { blob: s.pendingBlob, mime: s.pendingMime };
  else if (s.remove) signature = null;
  else signature = existing && existing.signature ? existing.signature : null;

  const maxOrder = state.profiles.reduce((m, p) => Math.max(m, Number.isFinite(p.order) ? p.order : 0), 0);
  const profile = {
    id: existing ? existing.id : store.newId(),
    name: input.name,
    pan: input.pan,
    signer: input.signer,
    bank: input.bank,
    nextInvoiceNo: existing ? existing.nextInvoiceNo : 1,
    signature,
    createdAt: existing ? existing.createdAt : Date.now(),
    order: existing ? existing.order : maxOrder + 1,
  };

  els.profileSave.disabled = true;
  try {
    await store.saveProfile(profile);
    if (existing) {
      const idx = state.profiles.findIndex((p) => p.id === existing.id);
      if (idx >= 0) state.profiles[idx] = profile;
    } else {
      state.profiles.push(profile);
    }
    sortProfilesInState();
    closeProfileDialog();
    renderProfileOptions(profile.id);
    updateSetupPrompt();
    clearError();
  } catch (err) {
    showDialogError(els.profileError, "Could not save these details. " + (err.message || ""));
    els.profileSave.disabled = false;
  }
}

/* ---------------------------------------------------------------- client dialog */

function openClientDialog() {
  const c = state.client || { name: "", address_lines: ["", ""], gst: "", pan: "" };
  els.clName.value = c.name || "";
  els.clAddr1.value = (c.address_lines && c.address_lines[0]) || "";
  els.clAddr2.value = (c.address_lines && c.address_lines[1]) || "";
  els.clGst.value = c.gst || "";
  els.clPan.value = c.pan || "";
  hideDialogError(els.clientError);
  els.clientSave.disabled = false;
  openDialog(els.clientDialog);
  requestAnimationFrame(() => els.clName.focus());
}

function closeClientDialog() {
  closeDialog(els.clientDialog);
}

async function saveClientSubmit(e) {
  e.preventDefault();
  hideDialogError(els.clientError);
  let client;
  try {
    client = store.validateClientInput({
      name: els.clName.value,
      address_lines: [els.clAddr1.value, els.clAddr2.value],
      gst: els.clGst.value,
      pan: els.clPan.value,
    });
  } catch (err) {
    showDialogError(els.clientError, err.message || "Could not save these details.");
    return;
  }
  els.clientSave.disabled = true;
  try {
    await store.saveClient(client);
    state.client = client;
    closeClientDialog();
    updateClientStub();
    updateSetupPrompt();
    clearError();
  } catch (err) {
    showDialogError(els.clientError, "Could not save these details. " + (err.message || ""));
    els.clientSave.disabled = false;
  }
}

/* ---------------------------------------------------------------- rows */

function newRow(data) {
  return Object.assign({
    id: state.nextId++,
    checked: true,
    desc: "",
    sub: "",
    amount: "",
    ride_id: "",
    source: "",
    note: "",
    flag: "",
    needsManual: false,
    duplicate: false,
  }, data);
}

function markDuplicates() {
  const counts = {};
  state.rows.forEach((r) => {
    if (r.ride_id) counts[r.ride_id] = (counts[r.ride_id] || 0) + 1;
  });
  state.rows.forEach((r) => {
    if (r.needsManual) {
      r.flag = r.note || "Could not read this receipt — fill in the ride yourself.";
    } else if (r.ride_id && counts[r.ride_id] > 1) {
      r.flag = "This ride is already in the list.";
    } else {
      r.flag = "";
    }
    r.duplicate = Boolean(r.ride_id && counts[r.ride_id] > 1);
  });
}

function renderRows() {
  els.rows.textContent = "";
  state.rows.forEach((row) => {
    const tr = document.createElement("tr");
    tr.dataset.id = String(row.id);
    if (!row.checked) tr.classList.add("is-off");

    const tdCheck = document.createElement("td");
    tdCheck.className = "check";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = row.checked;
    cb.setAttribute("aria-label", "Include this ride in the invoice");
    cb.addEventListener("change", () => {
      row.checked = cb.checked;
      tr.classList.toggle("is-off", !row.checked);
      updateTotals();
    });
    tdCheck.appendChild(cb);

    const tdDesc = document.createElement("td");
    const desc = document.createElement("input");
    desc.className = "desc";
    desc.type = "text";
    desc.placeholder = "What was the ride?";
    desc.setAttribute("aria-label", "Ride description");
    desc.value = row.desc;
    desc.addEventListener("input", () => { row.desc = desc.value; desc.classList.remove("invalid"); });
    const sub = document.createElement("input");
    sub.className = "sub";
    sub.type = "text";
    sub.placeholder = "Route (optional)";
    sub.setAttribute("aria-label", "Route");
    sub.value = row.sub;
    sub.addEventListener("input", () => { row.sub = sub.value; });
    tdDesc.appendChild(desc);
    tdDesc.appendChild(sub);
    if (row.flag) {
      const flag = document.createElement("span");
      flag.className = "flag";
      flag.textContent = row.flag;
      tdDesc.appendChild(flag);
    }

    const tdAmount = document.createElement("td");
    const amount = document.createElement("input");
    amount.className = "amount";
    amount.type = "text";
    amount.inputMode = "numeric";
    amount.placeholder = "0";
    amount.setAttribute("aria-label", "Amount in rupees");
    amount.value = row.amount;
    amount.addEventListener("input", () => {
      row.amount = amount.value;
      amount.classList.remove("invalid");
      updateTotals();
    });
    tdAmount.appendChild(amount);

    const tdRemove = document.createElement("td");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.setAttribute("aria-label", "Remove this ride");
    remove.title = "Remove this ride";
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      state.rows = state.rows.filter((r) => r.id !== row.id);
      markDuplicates();
      renderRows();
      updateTotals();
    });
    tdRemove.appendChild(remove);

    tr.append(tdCheck, tdDesc, tdAmount, tdRemove);
    els.rows.appendChild(tr);
  });

  const hasRows = state.rows.length > 0;
  els.ledger.hidden = !hasRows;
  els.emptyState.hidden = hasRows;
}

function updateTotals() {
  let total = 0;
  let count = 0;
  let waiting = 0;
  state.rows.forEach((r) => {
    if (!r.checked) return;
    const n = parseAmount(r.amount);
    if (Number.isNaN(n)) { waiting += 1; return; }
    total += n;
    count += 1;
  });
  els.totalAmount.textContent = "₹" + formatIndian(total);
  els.totalWords.textContent = "Rupees " + amountInWords(total) + " Only";
  if (state.rows.length === 0) {
    els.totalCount.textContent = "No rides added yet";
  } else if (waiting > 0) {
    els.totalCount.textContent = count + " ride" + (count === 1 ? "" : "s") + " ready · " + waiting + " waiting for an amount";
  } else {
    els.totalCount.textContent = count + " ride" + (count === 1 ? "" : "s") + " on this invoice";
  }
}

/* ---------------------------------------------------------------- upload */

function setGenerateDisabled() {
  els.generate.disabled = Boolean(state.busy) || !state.storageOK;
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) {
    showError("Those files aren't PDFs. Drop the Rapido receipt PDFs saved from the app.");
    return;
  }
  clearError();
  els.result.hidden = true;
  state.busy = true;
  els.busy.hidden = false;
  setGenerateDisabled();
  try {
    const before = state.rows.length;
    for (const f of pdfs) {
      let res;
      try {
        const buf = await f.arrayBuffer();
        res = await parsePdfBytes(new Uint8Array(buf), f.name);
      } catch (err) {
        res = {
          filename: f.name,
          ok: false,
          provider: null,
          item: null,
          note: `Could not read ${f.name} — enter it manually.`,
        };
      }
      if (res && res.ok && res.item) {
        const it = res.item;
        state.rows.push(newRow({
          checked: true,
          desc: "Rapido Cab – " + it.when,
          sub: it.ride_id + " · " + shortPlace(it.from) + " → " + shortPlace(it.to),
          amount: String(it.amount),
          ride_id: it.ride_id,
          source: res.filename || "",
        }));
      } else {
        state.rows.push(newRow({
          checked: true,
          desc: "",
          sub: "",
          amount: "",
          needsManual: true,
          note: (res && res.note) || "Could not read this receipt — fill in the ride yourself.",
          source: (res && res.filename) || f.name,
        }));
      }
    }
    markDuplicates();
    renderRows();
    updateTotals();
    const manual = state.rows.find((r) => r.needsManual && !r.desc);
    if (manual) {
      const input = els.rows.querySelector('tr[data-id="' + manual.id + '"] .desc');
      if (input) input.focus();
    }
    if (state.rows.length > before && files.length > pdfs.length) {
      const skipped = files.length - pdfs.length;
      showError(skipped + " non-PDF file" + (skipped === 1 ? " was" : "s were") + " skipped.");
    }
  } catch (err) {
    showError((err && err.message) || "Could not read those receipts.");
  } finally {
    state.busy = false;
    els.busy.hidden = true;
    setGenerateDisabled();
    els.fileInput.value = "";
  }
}

/* ---------------------------------------------------------------- generate */

function validDate(str) {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(str);
  if (!m) return false;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || y < 2000) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function showResult(res, invoiceNo, profileName) {
  if (state.resultUrl) {
    try { URL.revokeObjectURL(state.resultUrl); } catch (e) { /* ignore */ }
    state.resultUrl = "";
  }
  const blob = new Blob([res.bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  state.resultUrl = url;

  const banner = els.result;
  banner.textContent = "";
  banner.classList.remove("error");
  banner.hidden = false;

  const strong = document.createElement("strong");
  strong.textContent = "Invoice " + invoiceNo + " for " + profileName + " is ready";
  const name = document.createElement("span");
  name.textContent = res.filename + " · ₹" + formatIndian(res.total) + (res.pages > 1 ? " · " + res.pages + " pages" : "");

  const actions = document.createElement("span");
  actions.className = "banner-actions";
  const open = document.createElement("a");
  open.href = url;
  open.target = "_blank";
  open.rel = "noopener";
  open.textContent = "Open PDF";
  const download = document.createElement("a");
  download.href = url;
  download.download = res.filename;
  download.textContent = "Download PDF";
  actions.append(open, download);

  banner.append(strong, name, actions);
}

async function generate() {
  clearError();
  els.result.hidden = true;
  if (!state.storageOK) return;
  if (!state.selectedId) {
    showError("Add who is billing before generating an invoice.");
    openProfileDialog(null);
    return;
  }
  const profile = findProfile(state.selectedId);
  if (!profile) {
    showError("Choose who is billing before generating the invoice.");
    return;
  }

  let ok = true;
  const noRaw = els.invoiceNo.value.trim();
  const number = /^\d+$/.test(noRaw) ? parseInt(noRaw, 10) : NaN;
  let invoiceNo = "";
  if (!Number.isFinite(number) || number <= 0) {
    els.invoiceNo.setAttribute("aria-invalid", "true");
    setHint(els.invoiceNoHint, "Use a whole number, e.g. 02", true);
    ok = false;
  } else {
    invoiceNo = padNo(number, noRaw.length);
    els.invoiceNo.removeAttribute("aria-invalid");
    setHint(els.invoiceNoHint, "Next number for " + profile.name, false);
  }

  const dateStr = els.date.value.trim();
  if (!validDate(dateStr)) {
    els.date.setAttribute("aria-invalid", "true");
    setHint(els.dateHint, "Use DD-MM-YYYY, e.g. 29-12-2026", true);
    ok = false;
  } else {
    els.date.removeAttribute("aria-invalid");
    setHint(els.dateHint, "DD-MM-YYYY", false);
  }

  const included = state.rows.filter((r) => r.checked);
  if (!included.length) {
    showError("Add at least one ride before generating an invoice.");
    return;
  }

  const items = [];
  let firstBad = null;
  included.forEach((r) => {
    const desc = r.desc.trim();
    const amount = parseAmount(r.amount);
    if (!desc || Number.isNaN(amount)) {
      r.flag = !desc ? "Add a description for this ride." : "Enter an amount greater than zero.";
      if (!firstBad) firstBad = r;
    } else if (!r.duplicate) {
      r.flag = "";
    }
    if (desc && !Number.isNaN(amount)) {
      items.push({ desc, sub: r.sub.trim(), amount });
    }
  });

  if (firstBad) {
    renderRows();
    const tr = els.rows.querySelector('tr[data-id="' + firstBad.id + '"]');
    if (tr) {
      const target = tr.querySelector(Number.isNaN(parseAmount(firstBad.amount)) ? ".amount" : ".desc");
      if (target) target.focus();
    }
    showError("Some rows still need details. They're marked in red below.");
    return;
  }
  if (!ok) return;

  state.busy = true;
  setGenerateDisabled();
  try {
    const pdfProfile = {
      name: profile.name,
      pan: profile.pan || "",
      signer: profile.signer || profile.name,
      bank: profile.bank,
    };
    if (profile.signature && profile.signature.blob) {
      try {
        const bytes = new Uint8Array(await profile.signature.blob.arrayBuffer());
        pdfProfile.signature = { mime: profile.signature.mime, bytes };
      } catch (e) { /* print without signature if it can't be read */ }
    }
    const res = await renderInvoice({
      invoiceNo,
      dateStr,
      items,
      profile: pdfProfile,
      client: state.client || { name: "", address_lines: ["", ""], gst: "", pan: "" },
    });

    const nextNo = Math.max(Number(profile.nextInvoiceNo) || 1, number + 1);
    profile.nextInvoiceNo = nextNo;
    try {
      await store.saveProfile(profile);
    } catch (e) {
      showError("The invoice was created, but the next invoice number could not be saved in this browser.");
    }

    showResult(res, invoiceNo, profile.name);
    state.rows = [];
    renderRows();
    updateTotals();
    els.invoiceNo.value = padNo(profile.nextInvoiceNo);
    els.invoiceNo.dataset.auto = "yes";
    els.invoiceNo.removeAttribute("aria-invalid");
    setHint(els.invoiceNoHint, "Next number for " + profile.name, false);
  } catch (err) {
    showError((err && err.message) || "Could not generate the invoice.");
  } finally {
    state.busy = false;
    setGenerateDisabled();
  }
}

/* ---------------------------------------------------------------- backup / restore */

function resetImportUi() {
  state.pendingImport = null;
  hideDialogError(els.dataError);
  els.importSummary.hidden = true;
  els.importSummary.textContent = "";
  els.importConfirm.hidden = true;
  els.importConfirm.disabled = false;
  els.importFile.value = "";
}

function openDataDialog() {
  resetImportUi();
  els.exportBackup.disabled = false;
  openDialog(els.dataDialog);
}

function closeDataDialog() {
  closeDialog(els.dataDialog);
  resetImportUi();
}

async function exportBackup() {
  els.exportBackup.disabled = true;
  hideDialogError(els.dataError);
  try {
    const data = await store.exportData();
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
    triggerDownload(blob, "invoice-desk-backup.json");
  } catch (err) {
    showDialogError(els.dataError, (err && err.message) || "Could not create the backup file.");
  } finally {
    els.exportBackup.disabled = false;
  }
}

async function importFileChanged() {
  hideDialogError(els.dataError);
  els.importSummary.hidden = true;
  els.importSummary.textContent = "";
  els.importConfirm.hidden = true;
  state.pendingImport = null;
  const file = els.importFile.files && els.importFile.files[0];
  els.importFile.value = "";
  if (!file) return;
  try {
    let text;
    try {
      text = await file.text();
    } catch (e) {
      throw new Error("Could not read that file. Try choosing it again.");
    }
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      throw new Error("That file isn't an Invoice desk backup (it isn't valid JSON).");
    }
    const normalized = store.normalizeBackup(obj);
    state.pendingImport = normalized;
    const n = normalized.profiles.length;
    els.importSummary.textContent = `This backup has ${n} billing ${n === 1 ? "person" : "people"} and client “${normalized.client.name}”. Restoring it replaces everything saved in this browser.`;
    els.importSummary.hidden = false;
    els.importConfirm.hidden = false;
  } catch (err) {
    showDialogError(els.dataError, (err && err.message) || "Could not read that backup file.");
  }
}

async function confirmImport() {
  const normalized = state.pendingImport;
  if (!normalized) return;
  hideDialogError(els.dataError);
  els.importConfirm.disabled = true;
  try {
    for (const p of normalized.profiles) {
      if (p.signature && p.signature.mime === "image/webp") {
        const blob = new Blob([p.signature.bytes], { type: "image/webp" });
        const png = await webpToPng(blob);
        p.signature = { mime: "image/png", bytes: new Uint8Array(await png.arrayBuffer()) };
      }
    }
    const result = await store.importData(normalized);
    state.profiles = result.profiles;
    state.client = result.client;
    state.pendingImport = null;
    closeDataDialog();
    updateClientStub();
    updateSetupPrompt();
    updateTotals();
    renderProfileOptions(state.profiles.length ? state.profiles[0].id : "");
    clearError();
  } catch (err) {
    showDialogError(els.dataError, (err && err.message) || "Could not restore this backup.");
    els.importConfirm.disabled = false;
  }
}

/* ---------------------------------------------------------------- wiring */

function applyStorageBlocked() {
  state.storageOK = false;
  els.setupPrompt.hidden = true;
  els.editProfile.hidden = true;
  els.editClient.disabled = true;
  els.openData.disabled = true;
  els.generate.disabled = true;
  els.profileSelect.disabled = true;
  showError("Your browser is blocking local storage for this page (for example in private mode or with site data turned off). Profiles, client details and backups can't be saved here. Allow site data for this page, then reload.");
}

function wireEvents() {
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener("change", () => handleFiles(els.fileInput.files));

  ["dragenter", "dragover"].forEach((evt) => {
    els.dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropzone.classList.add("is-dragging");
    });
  });
  ["dragleave", "dragend"].forEach((evt) => {
    els.dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropzone.classList.remove("is-dragging");
    });
  });
  els.dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropzone.classList.remove("is-dragging");
    handleFiles(e.dataTransfer ? e.dataTransfer.files : []);
  });
  ["dragover", "drop"].forEach((evt) => {
    window.addEventListener(evt, (e) => {
      if (!els.dropzone.contains(e.target)) e.preventDefault();
    });
  });

  els.setupClient.addEventListener("click", openClientDialog);
  els.setupProfile.addEventListener("click", () => openProfileDialog(null));
  els.editClient.addEventListener("click", openClientDialog);

  els.addRow.addEventListener("click", () => {
    const row = newRow({ checked: true });
    state.rows.push(row);
    renderRows();
    updateTotals();
    const input = els.rows.querySelector('tr[data-id="' + row.id + '"] .desc');
    if (input) input.focus();
  });
  els.generate.addEventListener("click", generate);
  els.openData.addEventListener("click", openDataDialog);

  [els.invoiceNo, els.date].forEach((input) => {
    input.addEventListener("input", () => {
      input.removeAttribute("aria-invalid");
      if (input === els.date) {
        els.date.dataset.touched = "yes";
        setHint(els.dateHint, "DD-MM-YYYY", false);
      }
      if (input === els.invoiceNo) {
        els.invoiceNo.dataset.auto = "no";
        const p = findProfile(state.selectedId);
        setHint(els.invoiceNoHint, "Next number for " + (p ? p.name : "this person"), false);
      }
    });
  });

  /* profile picker + dialog */
  els.profileSelect.addEventListener("change", () => {
    if (els.profileSelect.value === "__new__") {
      openProfileDialog(null);
    } else {
      selectProfileById(els.profileSelect.value);
    }
  });
  els.editProfile.addEventListener("click", () => {
    const p = findProfile(state.selectedId);
    if (p) openProfileDialog(p);
  });
  els.profileCancel.addEventListener("click", closeProfileDialog);
  els.profileDialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeProfileDialog();
  });
  els.profileForm.addEventListener("submit", saveProfileSubmit);

  els.sigChoose.addEventListener("click", () => els.sigFile.click());
  els.sigFile.addEventListener("change", () => {
    const file = els.sigFile.files && els.sigFile.files[0];
    els.sigFile.value = "";
    handleSigFile(file);
  });
  els.sigRemove.addEventListener("click", () => {
    const s = state.sig;
    if (s.previewUrl) {
      try { URL.revokeObjectURL(s.previewUrl); } catch (e) { /* ignore */ }
      s.previewUrl = "";
    }
    s.pendingBlob = null;
    s.pendingMime = "";
    s.remove = true;
    renderSignaturePreview();
  });

  /* client dialog */
  els.clientCancel.addEventListener("click", closeClientDialog);
  els.clientDialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeClientDialog();
  });
  els.clientForm.addEventListener("submit", saveClientSubmit);

  /* data dialog */
  els.dataClose.addEventListener("click", closeDataDialog);
  els.dataDialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeDataDialog();
  });
  els.exportBackup.addEventListener("click", exportBackup);
  els.importChoose.addEventListener("click", () => els.importFile.click());
  els.importFile.addEventListener("change", importFileChanged);
  els.importConfirm.addEventListener("click", confirmImport);
}

async function init() {
  wireEvents();
  els.date.value = todayStr();
  updateTotals();
  renderRows();

  try {
    if (!store.isStorageAvailable()) throw new Error("Local storage is not available.");
    await store.openDb();
    const [profiles, client] = await Promise.all([store.listProfiles(), store.getClient()]);
    state.profiles = profiles;
    state.client = client;
  } catch (err) {
    state.profiles = [];
    state.client = null;
    applyStorageBlocked();
  }

  if (state.storageOK) {
    updateClientStub();
    updateSetupPrompt();
    renderProfileOptions("");
    updateTotals();
    renderRows();
  }
  document.body.dataset.ready = "true";
}

init().catch((err) => {
  showError("Something went wrong while starting the invoice desk. Reload the page to try again.");
  document.body.dataset.ready = "true";
  // Surface unexpected startup failures in the console for troubleshooting.
  if (globalThis.console && console.error) console.error(err);
});
