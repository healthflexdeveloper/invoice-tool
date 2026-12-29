/* Read ride details from Rapido receipt PDFs in the browser (port of receipt_parser.py). */

const MONTHS = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};

const RIDE_ID_RE = /\bRD\d{10,}\b/;
const DATETIME_RE = /([A-Z][a-z]{2})\s+(\d{1,2})(?:st|nd|rd|th)\s+(\d{4}),\s*(\d{1,2}):(\d{2})\s*([AP]M)/;
const PRICE_RE = /Selected Price\s*₹\s*([0-9][0-9,]*)/;
const ANY_RUPEE_RE = /₹\s*([0-9][0-9,]*)/;

let pdfjsPromise = null;

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const existing = Array.from(document.scripts).find((s) => s.src === src);
    if (existing && existing.dataset.loaded === "1") {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => {
      s.dataset.loaded = "1";
      resolve();
    };
    s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      if (!globalThis.pdfjsLib) {
        await loadScriptOnce(new URL("./vendor/pdf.min.js", import.meta.url).href);
      }
      const lib = globalThis.pdfjsLib;
      if (!lib) throw new Error("pdf.js did not load");
      if (!lib.GlobalWorkerOptions.workerSrc) {
        lib.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.js", import.meta.url).href;
      }
      return lib;
    })();
    pdfjsPromise.catch(() => { pdfjsPromise = null; });
  }
  return pdfjsPromise;
}

function fail(note) {
  return { ok: false, provider: null, item: null, note };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/* Rebuild text lines (top-origin boxes, like PyMuPDF lines) from pdf.js text items. */
function extractLines(lib, viewport, textContent) {
  const chunks = [];
  for (const it of textContent.items || []) {
    const str = typeof it.str === "string" ? it.str : "";
    if (!str.trim()) continue;
    const tx = lib.Util.transform(viewport.transform, it.transform);
    const height = it.height || Math.hypot(tx[2], tx[3]) || 10;
    chunks.push({
      str,
      x: tx[4],
      baseline: tx[5],
      width: it.width || 0,
      height,
    });
  }
  chunks.sort((a, b) => (a.baseline - b.baseline) || (a.x - b.x));

  // Group chunks that share a baseline, then split column-separated runs into separate lines
  // (PyMuPDF reports each text block/line separately; pdf.js reports per show-text item).
  const rows = [];
  for (const c of chunks) {
    let row = null;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (Math.abs(c.baseline - rows[i].baseline) <= Math.max(1.5, 0.2 * Math.min(c.height, rows[i].height))) {
        row = rows[i];
        break;
      }
    }
    if (!row) {
      row = { baseline: c.baseline, chunks: [], height: c.height };
      rows.push(row);
    }
    row.chunks.push(c);
    row.height = Math.max(row.height, c.height);
  }

  const lines = [];
  for (const row of rows) {
    row.chunks.sort((a, b) => a.x - b.x);
    let run = [];
    let runEnd = null;
    const flush = () => {
      if (run.length) lines.push({ baseline: row.baseline, chunks: run });
      run = [];
      runEnd = null;
    };
    for (const c of row.chunks) {
      if (runEnd !== null) {
        const gap = c.x - runEnd;
        const ref = Math.max(10, Math.max(c.height, run[run.length - 1].height));
        if (gap > Math.max(15, 2.2 * ref)) flush();
      }
      run.push(c);
      runEnd = Math.max(runEnd === null ? c.x + c.width : runEnd, c.x + c.width);
    }
    flush();
  }

  const out = [];
  for (const line of lines) {
    let text = "";
    let prevEnd = null;
    let prevHeight = line.chunks[0].height;
    for (const c of line.chunks) {
      if (prevEnd !== null) {
        const gap = c.x - prevEnd;
        const lastChar = text.slice(-1);
        const firstChar = c.str.slice(0, 1);
        if (gap > 0.18 * Math.max(c.height, prevHeight) && lastChar !== " " && firstChar !== " ") {
          text += " ";
        }
      }
      text += c.str;
      prevEnd = c.x + c.width;
      prevHeight = c.height;
    }
    text = text.trim();
    if (!text) continue;
    const x0 = Math.min(...line.chunks.map((c) => c.x));
    const x1 = Math.max(...line.chunks.map((c) => c.x + c.width));
    const height = Math.max(...line.chunks.map((c) => c.height));
    out.push({
      text,
      x0,
      x1,
      y0: line.baseline - height * 0.9,
      y1: line.baseline + height * 0.25,
      baseline: line.baseline,
    });
  }
  return out;
}

function rowValue(lines, label) {
  const want = label.toLowerCase();
  for (const line of lines) {
    if (line.text.toLowerCase() !== want) continue;
    let best = null;
    let bestDy = 99.0;
    for (const other of lines) {
      if (other === line) continue;
      if (other.x0 > 300) {
        const dy = Math.abs(other.baseline - line.baseline);
        if (dy < bestDy) {
          best = other;
          bestDy = dy;
        }
      }
    }
    if (best && bestDy < 6) return best.text;
  }
  return null;
}

function addressesFrom(lines) {
  let bottomOfPriceBox = null;
  for (const line of lines) {
    if (line.text === "Selected Price") {
      bottomOfPriceBox = line.y1;
      break;
    }
  }
  const candidates = lines.filter((ln) => (
    ln.x0 >= 50 && ln.x0 <= 62
    && bottomOfPriceBox !== null
    && ln.y0 > bottomOfPriceBox + 20
    && ln.y0 < 408
  ));
  if (candidates.length < 2) return null;
  candidates.sort((a, b) => a.y0 - b.y0);
  const groups = [];
  for (const ln of candidates) {
    if (!groups.length || ln.y0 - groups[groups.length - 1][groups[groups.length - 1].length - 1].y0 > 30) {
      groups.push([ln]);
    } else {
      groups[groups.length - 1].push(ln);
    }
  }
  if (groups.length !== 2) return null;
  const joined = groups.map((g) => g.map((ln) => ln.text).join(" ").trim());
  return [joined[0], joined[1]];
}

function parseRapido(lines, text) {
  const rideMatch = RIDE_ID_RE.exec(text);
  const dtMatch = DATETIME_RE.exec(text);
  const priceMatch = PRICE_RE.exec(text) || ANY_RUPEE_RE.exec(text);
  if (!rideMatch || !dtMatch || !priceMatch) {
    return fail("Rapido receipt is missing ride ID, time or price — enter it manually.");
  }

  const addresses = addressesFrom(lines);
  if (!addresses) {
    return fail("Could not read pickup/drop addresses from this Rapido receipt — enter it manually.");
  }

  const [, mon, day, year, hour, minute, ampm] = dtMatch;
  const month = MONTHS[mon];
  if (!month) {
    return fail("Unrecognised date on Rapido receipt — enter it manually.");
  }
  const dayI = parseInt(day, 10);
  const yearI = parseInt(year, 10);
  const hourI = parseInt(hour, 10);
  const minuteI = parseInt(minute, 10);
  const hour24 = (hourI % 12) + (ampm === "PM" ? 12 : 0);
  const check = new Date(yearI, month - 1, dayI, hour24, minuteI);
  if (check.getFullYear() !== yearI || check.getMonth() !== month - 1 || check.getDate() !== dayI
      || check.getHours() !== hour24 || check.getMinutes() !== minuteI) {
    return fail("Invalid date on Rapido receipt — enter it manually.");
  }

  const suffix = ({ 1: "st", 21: "st", 31: "st", 2: "nd", 22: "nd", 3: "rd", 23: "rd" })[dayI] || "th";
  const when = `${dayI}${suffix} ${mon} ${yearI}, ${hour}:${minute} ${ampm}`;
  const amount = parseInt(priceMatch[1].replace(/,/g, ""), 10);
  const [pickup, drop] = addresses;
  return {
    ok: true,
    provider: "Rapido",
    note: "",
    item: {
      provider: "Rapido",
      ride_id: rideMatch[0],
      datetime: `${yearI}-${pad2(month)}-${pad2(dayI)}T${pad2(hour24)}:${pad2(minuteI)}`,
      when,
      amount,
      from: pickup,
      to: drop,
      driver: rowValue(lines, "Driver name") || "",
      vehicle: rowValue(lines, "Vehicle Number") || "",
      customer: rowValue(lines, "Customer Name") || "",
    },
  };
}

async function parseWithLib(lib, bytes, filename) {
  let doc;
  try {
    doc = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  } catch (err) {
    return { ...fail(`Could not open ${filename} as a PDF — enter it manually.`), filename };
  }
  try {
    if (doc.numPages < 1) {
      return fail(`Could not open ${filename} as a PDF — enter it manually.`);
    }
    const pageLines = [];
    const pageTexts = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const lines = extractLines(lib, viewport, content);
      pageLines.push(lines);
      pageTexts.push(lines.map((ln) => ln.text).join("\n"));
    }
    const text = pageTexts.join("\n");
    if (text.includes("Booking History") && text.includes("Selected Price") && text.includes("Rapido")) {
      const res = parseRapido(pageLines[0], text);
      res.filename = filename;
      return res;
    }
    const res = text.includes("Uber")
      ? fail("Uber receipts are not supported yet — enter the amount manually.")
      : fail("Not a recognised Rapido receipt — enter the ride manually.");
    res.filename = filename;
    return res;
  } catch (err) {
    const name = (err && err.name) || "Error";
    const res = fail(`Could not read this file (${name}) — enter it manually.`);
    res.filename = filename;
    return res;
  } finally {
    try { await doc.destroy(); } catch (e) { /* ignore */ }
  }
}

/**
 * Parse one Rapido receipt PDF. Mirrors parse_pdf_bytes() in receipt_parser.py.
 * @param {Uint8Array} bytes
 * @param {string} filename
 */
export async function parsePdfBytes(bytes, filename = "upload.pdf") {
  if (!bytes || bytes.length === 0) {
    return { ...fail(`Could not open ${filename} as a PDF — enter it manually.`), filename };
  }
  let lib;
  try {
    lib = await getPdfJs();
  } catch (err) {
    return { ...fail(`Could not read this file (${(err && err.name) || "Error"}) — enter it manually.`), filename };
  }
  return parseWithLib(lib, bytes, filename);
}
