/*
 * Bank-detail autofill: reads a screenshot of bank details with a locally
 * bundled OCR engine, then turns the recognised text into profile fields.
 * Nothing here talks to the network: the engine, language data and worker
 * are served from this site.
 */

const IFSC_BANKS = {
  SBIN: "State Bank of India",
  HDFC: "HDFC Bank",
  ICIC: "ICICI Bank",
  UTIB: "Axis Bank",
  KKBK: "Kotak Mahindra Bank",
  PUNB: "Punjab National Bank",
  BARB: "Bank of Baroda",
  CNRB: "Canara Bank",
  UBIN: "Union Bank of India",
  BKID: "Bank of India",
  IDIB: "Indian Bank",
  IOBA: "Indian Overseas Bank",
  CBIN: "Central Bank of India",
  UCBA: "UCO Bank",
  IBKL: "IDBI Bank",
  INDB: "IndusInd Bank",
  YESB: "Yes Bank",
  IDFB: "IDFC FIRST Bank",
  FDRL: "Federal Bank",
  SIBL: "South Indian Bank",
  AUBL: "AU Small Finance Bank",
  BDBL: "Bandhan Bank",
  PSIB: "Punjab & Sind Bank",
  JAKA: "Jammu & Kashmir Bank",
  KARB: "Karnataka Bank",
  KVBL: "Karur Vysya Bank",
  CIUB: "City Union Bank",
  RATN: "RBL Bank",
  DCBL: "DCB Bank",
  CSBK: "CSB Bank",
  DLXB: "Dhanlaxmi Bank",
  NTBL: "Nainital Bank",
  MAHB: "Bank of Maharashtra",
  IPOS: "India Post Payments Bank",
  PYTM: "Paytm Payments Bank",
  AIRP: "Airtel Payments Bank",
  JIPB: "Jio Payments Bank",
  FINB: "Fino Payments Bank",
  HSBC: "HSBC Bank",
  CITI: "Citibank",
  SCBL: "Standard Chartered Bank",
  DEUT: "Deutsche Bank",
};

const KNOWN_BANKS = Array.from(new Set(Object.values(IFSC_BANKS))).sort((a, b) => b.length - a.length);

const MINOR_WORDS = new Set(["of", "and", "for", "the", "in", "at", "on"]);
const ACRONYMS = new Set([
  "HDFC", "ICICI", "IDFC", "SBI", "PNB", "UCO", "IDBI", "RBL", "DCB", "CSB",
  "HSBC", "AU", "J&K", "SVC", "APGB", "KGB", "DCC", "BOB", "IOB", "CBI",
]);
const SALUTATION_RE = /^(?:MR|MRS|MS|M\/S|SHRI|SMT|SRI|DR|PROF)\.?\s+(?=\S)/i;

// Labels that can appear beside (or just above) bank details on passbooks,
// statements and net-banking screens. Longer labels come before shorter ones.
const LABEL_RE = new RegExp(
  "(?<![A-Za-z])(?:" +
    [
      "(?<branchAddress>branch\\s*address|branch\\s*addr\\.?)",
      "(?<ignore>branch\\s*code|micr(?:\\s*code)?|bsr\\s*code|swift(?:\\s*code)?|customer\\s*(?:id|care|service)|mobile(?:\\s*(?:no\\.?|number))?|phone(?:\\s*(?:no\\.?|number))?|contact(?:\\s*(?:no\\.?|number))?|e-?mail|dob|date\\s*of\\s*birth|nominee(?:\\s*name)?|father'?s\\s*name|mother'?s\\s*name|maiden\\s*name|bank\\s*address|registered\\s*office|corporate\\s*office|toll\\s*free|helpline|website|gst(?:\\s*in)?|cin|joint\\s*holder(?:\\s*name)?)",
      "(?<name>account\\s*(?:holder\\s*)?name|a\\/c\\s*name|acct\\.?\\s*name|holder\\s*name|customer\\s*name|name\\s*of\\s*(?:the\\s*)?account(?:\\s*holder)?|name)",
      "(?<accountNumber>account\\s*(?:no\\.?|number|#)|a\\/c\\s*(?:no\\.?|number|#)|acct\\.?\\s*(?:no\\.?|number|#)|account\\s*#)",
      "(?<ifsc>ifsc(?:\\s*code)?)",
      "(?<pan>pan(?:\\s*(?:no\\.?|number))?)",
      "(?<bankName>bank\\s*name)",
      "(?<branch>branch(?:\\s*name)?)",
      "(?<address>address)",
    ].join("|") +
    ")(?![A-Za-z])",
  "gi"
);

function stripSeparators(value) {
  return String(value || "")
    .replace(/^[\s:\-–—=#.,;]+/, "")
    .replace(/[\s,;:\-–—=#]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function titleCaseWord(word) {
  return word
    .toLowerCase()
    .replace(/(^|[-'’])([a-z])/g, (m, prefix, ch) => prefix + ch.toUpperCase());
}

function smartTitle(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text !== text.toUpperCase()) return text; // already has mixed/lower case
  return text
    .split(" ")
    .map((word, index) => {
      const letters = word.replace(/[^A-Za-z]/g, "");
      if (!letters) return word;
      if (ACRONYMS.has(word.toUpperCase())) return word.toUpperCase();
      if (index > 0 && MINOR_WORDS.has(letters.toLowerCase())) return word.toLowerCase();
      if (letters.length === 1) return word.toUpperCase();
      return titleCaseWord(word);
    })
    .join(" ");
}

function cleanPersonName(value) {
  let text = stripSeparators(value);
  if (!text) return "";
  // Strip a leading salutation only when another word follows it.
  text = text.replace(SALUTATION_RE, "");
  text = smartTitle(text);
  if (!text || /\d/.test(text)) return "";
  if (text.length < 2) return "";
  return text;
}

function digitsFrom(value) {
  const match = String(value || "").match(/\d[\d\s\-]*\d|\d/);
  if (!match) return "";
  const digits = match[0].replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 18) return "";
  return digits;
}

/* ---------------------------------------------------------------- IFSC / PAN */

function normalizeIfsc(raw) {
  let token = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (token.length !== 11) return "";
  const toLetter = { 0: "O", 1: "I", 2: "Z", 5: "S", 6: "G", 8: "B" };
  const first = token.slice(0, 4).split("").map((ch) => (/[A-Z]/.test(ch) ? ch : toLetter[ch] || ch)).join("");
  if (!/^[A-Z]{4}$/.test(first)) return "";
  let fifth = token[4];
  if (fifth === "O" || fifth === "Q" || fifth === "D") fifth = "0";
  if (fifth !== "0") return "";
  const rest = token.slice(5);
  if (!/^[A-Z0-9]{6}$/.test(rest)) return "";
  return first + fifth + rest;
}

function findIfscCandidates(lines) {
  const strict = [];
  const corrected = [];
  for (const line of lines) {
    const upper = line.toUpperCase();
    const tokens = upper.match(/[A-Z0-9]+/g) || [];
    const tryToken = (raw) => {
      const value = normalizeIfsc(raw);
      if (!value) return;
      const exact = /^[A-Z]{4}0[A-Z0-9]{6}$/.test(raw.toUpperCase().replace(/[^A-Z0-9]/g, ""));
      const entry = { value, known: Boolean(IFSC_BANKS[value.slice(0, 4)]) };
      if (exact) strict.push(entry);
      else corrected.push(entry);
    };
    for (const tok of tokens) {
      if (tok.length === 11) tryToken(tok);
    }
    // OCR sometimes puts a space inside the IFSC: join 2 or 3 adjacent tokens.
    for (let i = 0; i < tokens.length; i++) {
      for (let span = 2; span <= 3 && i + span <= tokens.length; span++) {
        const joined = tokens.slice(i, i + span).join("");
        if (joined.length === 11) tryToken(joined);
        else if (joined.length > 11) break;
      }
    }
  }
  const pick = (list) => {
    const known = list.find((e) => e.known);
    return (known || list[0] || null)?.value || "";
  };
  return pick(strict) || pick(corrected);
}

function normalizePan(raw) {
  const token = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (token.length !== 10) return "";
  const toLetter = { 0: "O", 1: "I", 2: "Z", 5: "S", 6: "G", 8: "B" };
  const toDigit = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", B: "8", G: "6" };
  const chars = token.split("");
  for (let i = 0; i < 5; i++) {
    if (/[0-9]/.test(chars[i])) chars[i] = toLetter[chars[i]] || chars[i];
  }
  for (let i = 5; i < 9; i++) {
    if (/[A-Z]/.test(chars[i])) chars[i] = toDigit[chars[i]] || chars[i];
  }
  if (/[0-9]/.test(chars[9])) chars[9] = toLetter[chars[9]] || chars[9];
  const value = chars.join("");
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value)) return "";
  // 4th character identifies the holder type in a real PAN.
  if (!"PCHFATBLJG".includes(value[3])) return "";
  return value;
}

function findPanCandidates(lines) {
  const exactList = [];
  const fixedList = [];
  for (const line of lines) {
    const tokens = (line.toUpperCase().match(/[A-Z0-9]+/g) || []);
    for (const tok of tokens) {
      const value = normalizePan(tok);
      if (!value) continue;
      const exact = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(tok);
      if (exact) exactList.push(value);
      else fixedList.push(value);
    }
  }
  return exactList[0] || fixedList[0] || "";
}

/* ---------------------------------------------------------------- text scan */

function labelMatches(line) {
  const out = [];
  const re = new RegExp(LABEL_RE.source, "gi");
  let m;
  while ((m = re.exec(line))) {
    const groups = m.groups || {};
    const cat = Object.keys(groups).find((k) => groups[k] !== undefined) || "";
    out.push({ cat, start: m.index, end: re.lastIndex });
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  // A label word with nothing after it at the end of a line (e.g. the
  // "Branch" in "Branch: MG Road Branch") belongs to the value before it.
  while (out.length > 1) {
    const last = out[out.length - 1];
    if (stripSeparators(line.slice(last.end))) break;
    out.pop();
  }
  return out;
}

function findKnownBank(text) {
  const upper = ` ${String(text || "").toUpperCase()} `;
  for (const canonical of KNOWN_BANKS) {
    if (upper.includes(` ${canonical.toUpperCase()} `) || upper.includes(` ${canonical.toUpperCase()}.`) || upper.includes(` ${canonical.toUpperCase()},`)) {
      return canonical;
    }
  }
  // Looser pass for text with punctuation like "HDFC BANK LTD".
  for (const canonical of KNOWN_BANKS) {
    if (upper.includes(canonical.toUpperCase())) return canonical;
  }
  return "";
}

function canonicalBank(value) {
  const known = findKnownBank(value);
  if (known) return known;
  let text = stripSeparators(value);
  text = text.replace(/\s+(?:LIMITED|LTD\.?)$/i, "").trim();
  if (!text) return "";
  return smartTitle(text);
}

function detectAccountType(upperText) {
  if (/\bCURRENT\b/.test(upperText)) return "Current Account";
  if (/\bSAVINGS?\b/.test(upperText)) return "Savings Account";
  if (/\bNRE\b/.test(upperText)) return "NRE Account";
  if (/\bNRO\b/.test(upperText)) return "NRO Account";
  if (/\bSALARY\b/.test(upperText)) return "Salary Account";
  return "";
}

export function parseBankDetails(rawText) {
  const lines = String(rawText || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[|]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const upperAll = lines.join("\n").toUpperCase();
  const labelData = lines.map(labelMatches);
  const plainLine = (i) => i >= 0 && i < lines.length && labelData[i].length === 0;

  const values = {
    name: [],
    accountNumber: [],
    ifsc: [],
    pan: [],
    bankName: [],
    branch: [],
    address: [],
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const matches = labelData[i];
    for (let m = 0; m < matches.length; m++) {
      const match = matches[m];
      if (match.cat === "ignore") continue;
      const catKey = match.cat === "branchAddress" ? "address" : match.cat;
      if (!(catKey in values)) continue;
      const nextStart = m + 1 < matches.length ? matches[m + 1].start : line.length;
      const sameLine = stripSeparators(line.slice(match.end, nextStart));
      const bucket = values[catKey];
      if (sameLine) {
        bucket.push({ value: sameLine, line: i });
        continue;
      }
      // Value on the following line(s).
      if (catKey === "address") {
        if (bucket.length) continue; // first address block wins
        const collected = [];
        for (let k = i + 1; k < lines.length && collected.length < 2; k++) {
          if (!plainLine(k)) break;
          collected.push(stripSeparators(lines[k]));
        }
        if (collected.length) bucket.push({ value: collected, line: i, multi: true });
      } else if (plainLine(i + 1)) {
        const next = stripSeparators(lines[i + 1]);
        if (next) bucket.push({ value: next, line: i + 1 });
      }
    }
  }

  /* ---- account name */
  let accountName = "";
  for (const entry of values.name) {
    const candidate = cleanPersonName(entry.value);
    if (candidate) {
      accountName = candidate;
      break;
    }
  }

  /* ---- account number */
  let accountNumber = "";
  for (const entry of values.accountNumber) {
    const digits = digitsFrom(entry.value);
    if (digits) {
      accountNumber = digits;
      break;
    }
  }
  if (!accountNumber) {
    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
      if (labelData[i].length) continue; // labelled/ignored lines were handled above
      const upper = lines[i].toUpperCase();
      if (/\b(MOBILE|PHONE|CUSTOMER|CONTACT|HELPLINE|TOLL|CARE|OFFICE|FAX)\b/.test(upper)) continue;
      const re = /\d[\d\s\-]*\d|\d/g;
      let match;
      while ((match = re.exec(lines[i]))) {
        const digits = match[0].replace(/\D/g, "");
        if (digits.length >= 9 && digits.length <= 18) {
          candidates.push({ digits, line: i });
        }
      }
    }
    if (candidates.length) {
      const withoutMobiles = candidates.filter((c) => !(c.digits.length === 10 && /^[6-9]/.test(c.digits)));
      const pool = withoutMobiles.length ? withoutMobiles : candidates;
      pool.sort((a, b) => b.digits.length - a.digits.length || a.line - b.line);
      accountNumber = pool[0].digits;
    }
  }

  /* ---- IFSC */
  let ifsc = "";
  for (const entry of values.ifsc) {
    const found = findIfscCandidates([entry.value]);
    if (found) {
      ifsc = found;
      break;
    }
  }
  if (!ifsc) ifsc = findIfscCandidates(lines);

  /* ---- PAN */
  let pan = "";
  for (const entry of values.pan) {
    const found = findPanCandidates([entry.value]);
    if (found) {
      pan = found;
      break;
    }
  }
  if (!pan) pan = findPanCandidates(lines);

  /* ---- bank name */
  let bankName = "";
  for (const entry of values.bankName) {
    const candidate = canonicalBank(entry.value);
    if (candidate) {
      bankName = candidate;
      break;
    }
  }
  if (!bankName) bankName = findKnownBank(upperAll);
  if (!bankName && ifsc) bankName = IFSC_BANKS[ifsc.slice(0, 4)] || "";

  /* ---- branch address */
  const branchName = (() => {
    for (const entry of values.branch) {
      const value = stripSeparators(entry.value);
      if (value && !/^\d+$/.test(value)) return value;
    }
    return "";
  })();
  let addressLines = [];
  const addrSource = values.address;
  if (addrSource.length) {
    const entry = addrSource[0];
    if (entry.multi) addressLines = entry.value.slice(0, 2);
    else addressLines = [entry.value];
    // A second plain line under a same-line Address label is a continuation.
    if (!entry.multi && plainLine(entry.line + 1)) {
      const cont = stripSeparators(lines[entry.line + 1]);
      if (cont) addressLines.push(cont);
    }
  }
  addressLines = addressLines.map(stripSeparators).filter(Boolean).slice(0, 2);
  let branchLines = ["", ""];
  if (branchName) {
    branchLines[0] = branchName;
    branchLines[1] = addressLines.length ? addressLines[addressLines.length - 1] : "";
  } else if (addressLines.length) {
    branchLines = [addressLines[0] || "", addressLines[1] || ""];
  }

  const accountType = detectAccountType(upperAll);
  let foundCount = 0;
  for (const value of [accountName, accountNumber, accountType, ifsc, bankName, pan]) {
    if (value) foundCount += 1;
  }
  if (branchLines[0] || branchLines[1]) foundCount += 1;

  return {
    account_name: accountName,
    account_number: accountNumber,
    account_type: accountType,
    ifsc,
    bank_name: bankName,
    branch_lines: branchLines,
    pan,
    foundCount,
  };
}

/* ---------------------------------------------------------------- screenshot OCR */

const OCR_MIN_WIDTH = 1500;
const OCR_MAX_DIM = 2600;
const OCR_START_TIMEOUT_MS = 120000;

let workerPromise = null;
let activeWorker = null;
let currentProgress = null;
let workerGeneration = 0;
let cancelActiveJob = null;

function ocrProgress(stage, progress) {
  if (!currentProgress) return;
  try {
    currentProgress({ stage, progress: typeof progress === "number" ? progress : 0 });
  } catch (err) {
    /* progress callbacks are best-effort */
  }
}

function statusToStage(status) {
  const value = String(status || "");
  if (value === "recognizing text") return "recognizing";
  return "loading";
}

function startupTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("OCR_TIMEOUT")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

async function getOcrWorker() {
  if (workerPromise) return workerPromise;
  const gen = workerGeneration;
  workerPromise = (async () => {
    const module = await import("./vendor/tesseract/tesseract.esm.min.js");
    const Tesseract = module.default || module;
    if (!Tesseract || typeof Tesseract.createWorker !== "function") {
      throw new Error("OCR_ENGINE");
    }
    const base = new URL("./vendor/tesseract/", import.meta.url).href;
    let failStartup;
    const startupFailure = new Promise((_, reject) => { failStartup = reject; });
    startupFailure.catch(() => {});
    let ready = false;
    const worker = await startupTimeout(
      Promise.race([
        Tesseract.createWorker("eng", 1, {
          workerPath: base + "worker.min.js",
          corePath: base,
          langPath: base + "lang",
          workerBlobURL: false,
          cacheMethod: "none",
          logger: (message) => {
            if (currentProgress) ocrProgress(statusToStage(message && message.status), message && message.progress);
          },
          errorHandler: (error) => {
            if (!ready) failStartup(error instanceof Error ? error : new Error(String(error || "OCR_START")));
          },
        }, {}),
        startupFailure,
      ]),
      OCR_START_TIMEOUT_MS
    );
    ready = true;
    if (gen !== workerGeneration) {
      try { await worker.terminate(); } catch (err) { /* ignore */ }
      throw new Error("OCR_CANCELLED");
    }
    activeWorker = worker;
    return worker;
  })().catch((err) => {
    if (gen === workerGeneration) workerPromise = null;
    throw err;
  });
  return workerPromise;
}

export async function disposeBankOcr() {
  workerGeneration += 1;
  const cancel = cancelActiveJob;
  cancelActiveJob = null;
  const worker = activeWorker;
  activeWorker = null;
  workerPromise = null;
  currentProgress = null;
  if (cancel) {
    try { cancel(new Error("OCR_CANCELLED")); } catch (err) { /* ignore */ }
  }
  if (worker) {
    try { await worker.terminate(); } catch (err) { /* ignore */ }
  }
}

async function prepareImageForOcr(blob) {
  if (!(typeof Blob !== "undefined" && blob instanceof Blob) || !blob.size) {
    throw new Error("OCR_IMAGE");
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    throw new Error("OCR_IMAGE");
  }
  const width = bitmap.width;
  const height = bitmap.height;
  if (!width || !height || width < 8 || height < 8) {
    if (typeof bitmap.close === "function") bitmap.close();
    throw new Error("OCR_IMAGE");
  }
  let scale = 1;
  if (width < OCR_MIN_WIDTH) scale = Math.min(3, OCR_MIN_WIDTH / width);
  const longest = Math.max(width, height) * scale;
  if (longest > OCR_MAX_DIM) scale *= OCR_MAX_DIM / longest;
  const canvasWidth = Math.max(1, Math.round(width * scale));
  const canvasHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    if (typeof bitmap.close === "function") bitmap.close();
    throw new Error("OCR_IMAGE");
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvasWidth, canvasHeight);
  if (typeof bitmap.close === "function") bitmap.close();

  // Convert to greyscale, invert dark-mode screenshots and add a little contrast.
  try {
    const imageData = ctx.getImageData(0, 0, canvasWidth, canvasHeight);
    const data = imageData.data;
    let sum = 0;
    let samples = 0;
    for (let i = 0; i < data.length; i += 4 * 23) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      samples += 1;
    }
    const invert = samples > 0 && sum / samples < 110;
    const contrast = 1.35;
    for (let i = 0; i < data.length; i += 4) {
      let lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (invert) lum = 255 - lum;
      lum = (lum - 128) * contrast + 128;
      if (lum < 0) lum = 0;
      else if (lum > 255) lum = 255;
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
      data[i + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
  } catch (err) {
    /* if pixel access fails, Tesseract can still try the plain canvas image */
  }

  return await new Promise((resolve, reject) => {
    canvas.toBlob((out) => {
      if (out && out.size) resolve(out);
      else reject(new Error("OCR_IMAGE"));
    }, "image/png");
  });
}

/*
 * Read a bank-details screenshot on this device and return the parsed fields.
 * Progress callbacks receive { stage: "preparing" | "loading" | "recognizing", progress }.
 */
export async function recognizeBankDetails(blob, options = {}) {
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};
  const emit = (stage, progress) => {
    try { onProgress({ stage, progress }); } catch (err) { /* ignore */ }
  };
  emit("preparing", 0);
  const prepared = await prepareImageForOcr(blob);
  emit("loading", 0);
  currentProgress = (info) => {
    if (!info) return;
    if (info.stage === "recognizing") emit("recognizing", info.progress || 0);
    else emit("loading", info.progress || 0);
  };
  let rejectJob;
  const jobCancelled = new Promise((_, reject) => { rejectJob = reject; });
  jobCancelled.catch(() => {});
  const cancelJob = () => rejectJob(new Error("OCR_CANCELLED"));
  cancelActiveJob = cancelJob;
  try {
    const worker = await Promise.race([getOcrWorker(), jobCancelled]);
    emit("recognizing", 0);
    const result = await Promise.race([worker.recognize(prepared), jobCancelled]);
    const text = String((result && result.data && result.data.text) || "");
    const parsed = parseBankDetails(text);
    return Object.assign({}, parsed, { rawText: text });
  } catch (err) {
    await disposeBankOcr();
    throw err;
  } finally {
    if (cancelActiveJob === cancelJob) cancelActiveJob = null;
    currentProgress = null;
  }
}
