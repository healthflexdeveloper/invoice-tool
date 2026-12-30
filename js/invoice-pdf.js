/* Draw the invoice PDF in the browser with pdf-lib (port of invoice.py). */

import { amountInWords, formatIndian } from "./money.js";

export const PAGE_W = 595.5;
export const PAGE_H = 842.25;

// Layout constants traced from the reference invoice (top-origin points).
const TITLE_BASELINE = 47.3;
const INVOICE_RIGHT = 509.5;
const INVOICE_BASELINE = 95.3;
const DATE_BASELINE = 106.6;
const LEFT = 72.1;

const TO_BASELINE = 141.9;
const CLIENT_NAME_BASELINE = 153.9;
const ADDR_START = 165.2;
const ADDR_STEP = 12.0;
const GST_BASELINE = 189.2;
const PAN_BASELINE = 201.2;
const SUBJECT_BASELINE = 235.7;

const TABLE_X0 = 65.325;
const TABLE_X1 = 546.7;
const TABLE_XMID = 459.975;
const TABLE_TOP = 252.22;
const HEADER_H = 36.03;
const TOTAL_H = 18.75;
const ITEMS_MIN_H = 72.83;
const AMOUNT_CENTER = 507.0;
const ORIG_TABLE_BOTTOM = 379.83;
const MAX_TABLE_BOTTOM = 497.83;
const CONT_TABLE_TOP = 90.0;

const WORDS_OFFSET = 54.77; // eslint-disable-line no-unused-vars
const NOTE_OFFSET = 96.07; // eslint-disable-line no-unused-vars
const BANKHDR_OFFSET = 121.67; // eslint-disable-line no-unused-vars
const BANK_ROW_OFFSETS = [26.2, 39.0, 51.7, 65.3, 79.5, 93.0, 118.5];
const BRANCH_LINE2_OFFSET = 105.8;

const THANKING_BASELINE = 762.7;
const SIGNER_BASELINE = 776.2;
// Box where an uploaded signature is fitted (bottom-aligned, preserving aspect ratio).
const SIGNATURE_BOX = [74.0, 778.0, 172.0, 826.0]; // x0, y0(top), x1, y1(top)

export const DEFAULT_PATTERN = "Invoice - {no} - {mon} - {year}.pdf";
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function outputFilename(dateStr, pattern = DEFAULT_PATTERN, invoiceNo = "") {
  const parts = String(dateStr).split("-");
  if (parts.length !== 3) throw new Error("Date must be DD-MM-YYYY");
  const day = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10);
  const year = parseInt(parts[2], 10);
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31) || Number.isNaN(year)) {
    throw new Error("Invalid date");
  }
  const name = String(pattern)
    .replace(/\{no\}/g, invoiceNo)
    .replace(/\{mon\}/g, MONTH_ABBR[month - 1])
    .replace(/\{year\}/g, String(year));
  return name.replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------ vendor libs */

let libsPromise = null;

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const existing = Array.from(document.scripts).find((s) => s.src === src);
    if (existing && existing.dataset.loaded === "1") {
      resolve();
      return;
    }
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Could not load " + src)), { once: true });
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => { s.dataset.loaded = "1"; resolve(); };
    s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

async function getLibs() {
  if (!libsPromise) {
    libsPromise = (async () => {
      if (!globalThis.PDFLib) await loadScriptOnce(new URL("./vendor/pdf-lib.min.js", import.meta.url).href);
      if (!globalThis.fontkit) await loadScriptOnce(new URL("./vendor/fontkit.umd.min.js", import.meta.url).href);
      const lib = globalThis.PDFLib;
      if (!lib) throw new Error("pdf-lib did not load");
      return lib;
    })();
    libsPromise.catch(() => { libsPromise = null; });
  }
  return libsPromise;
}

/* Fonts are loaded once per base URL; a failure falls back to built-in Times. */
const fontCache = new Map();

function loadFontData(baseUrl) {
  const base = baseUrl || new URL("../fonts/", import.meta.url).href;
  if (fontCache.has(base)) return fontCache.get(base);
  const promise = (async () => {
    const [reg, bold] = await Promise.all([
      fetch(new URL("Caladea-Regular.ttf", base)).then((r) => {
        if (!r.ok) throw new Error("Could not load invoice font");
        return r.arrayBuffer();
      }),
      fetch(new URL("Caladea-Bold.ttf", base)).then((r) => {
        if (!r.ok) throw new Error("Could not load invoice font");
        return r.arrayBuffer();
      }),
    ]);
    return { regular: new Uint8Array(reg), bold: new Uint8Array(bold) };
  })();
  fontCache.set(base, promise);
  promise.catch(() => { if (fontCache.get(base) === promise) fontCache.delete(base); });
  return promise;
}

/* ------------------------------------------------------------ layout helpers */

function rowHeight(item) {
  return item.sub ? 33.5 : 24.0;
}

function itemsHeight(items) {
  return Math.max(ITEMS_MIN_H, 6.0 + items.reduce((sum, it) => sum + rowHeight(it), 0));
}

function paginate(items) {
  const pages = [];
  let remaining = items.slice();
  let first = true;
  while (remaining.length) {
    const top = first ? TABLE_TOP : CONT_TABLE_TOP;
    const finalCap = MAX_TABLE_BOTTOM - top - HEADER_H - TOTAL_H;
    if (itemsHeight(remaining) <= finalCap) {
      pages.push({ top, items: remaining, last: true });
      break;
    }
    const nonFinalCap = MAX_TABLE_BOTTOM - top - HEADER_H;
    let take = 0;
    let acc = 6.0;
    for (const it of remaining) {
      const h = rowHeight(it);
      if (take && Math.max(ITEMS_MIN_H, acc + h) > nonFinalCap) break;
      acc += h;
      take += 1;
    }
    pages.push({ top, items: remaining.slice(0, take), last: false });
    remaining = remaining.slice(take);
    first = false;
  }
  return pages;
}

function ordinalSegments(text) {
  const out = [];
  let pos = 0;
  const re = /(\d+)(st|nd|rd|th)\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > pos) out.push([text.slice(pos, m.index), false]);
    out.push([m[1], false]);
    out.push([m[2], true]);
    pos = m.index + m[0].length;
  }
  if (pos < text.length) out.push([text.slice(pos), false]);
  return out;
}

/* ------------------------------------------------------------ rendering */

/**
 * Render the invoice and return the PDF bytes plus summary info.
 *
 * @param {object} opts
 * @param {string} opts.invoiceNo      zero-padded invoice number, e.g. "02"
 * @param {string} opts.dateStr        DD-MM-YYYY
 * @param {Array<{desc:string, sub:string, amount:number}>} opts.items
 * @param {object} opts.profile        { name, pan, signer, bank, signature?: { mime, bytes } }
 * @param {object} opts.client         { name, address_lines: [l1, l2], gst, pan }
 * @param {string} [opts.fontBaseUrl]  override for tests
 */
export async function renderInvoice(opts) {
  const { invoiceNo, dateStr, items, profile, client } = opts;
  const lib = await getLibs();
  const { PDFDocument, StandardFonts, rgb } = lib;

  const pdfDoc = await PDFDocument.create();
  if (globalThis.fontkit && typeof pdfDoc.registerFontkit === "function") {
    pdfDoc.registerFontkit(globalThis.fontkit);
  }
  pdfDoc.setTitle(`Invoice ${invoiceNo} - ${profile.name}`);
  pdfDoc.setAuthor(profile.name);

  let regular;
  let bold;
  let standard = false;
  try {
    const data = await loadFontData(opts.fontBaseUrl);
    regular = await pdfDoc.embedFont(data.regular, { subset: true });
    bold = await pdfDoc.embedFont(data.bold, { subset: true });
  } catch (err) {
    regular = await pdfDoc.embedFont(StandardFonts.TimesRoman);
    bold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
    standard = true;
  }

  // Standard fonts use WinAnsi; swap characters it cannot encode so fallback never throws.
  const enc = (s) => {
    const str = String(s == null ? "" : s);
    if (!standard) return str;
    return str
      .replace(/\u2192/g, "->")
      .replace(/\u20b9/g, "Rs.")
      .replace(/[^\u0000-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac\u00b7]/g, "?");
  };

  const sw = (text, font, size) => font.widthOfTextAtSize(text, size);

  function truncate(text, font, size, maxW) {
    const t = enc(text);
    if (sw(t, font, size) <= maxW) return t;
    const ell = "\u2026";
    let lo = 0;
    let hi = t.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (sw(t.slice(0, mid).trimEnd() + ell, font, size) <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return t.slice(0, lo).trimEnd() + ell;
  }

  const BLACK = rgb(0, 0, 0);
  const GRAY = rgb(0.28, 0.28, 0.28);
  const y = (top) => PAGE_H - top;

  function pageApi(page) {
    return {
      raw: page,
      text(x, baseline, str, { bold: isBold = false, size = 10.3, color = BLACK } = {}) {
        const font = isBold ? bold : regular;
        const t = enc(str);
        page.drawText(t, { x, y: y(baseline), size, font, color });
        return x + sw(t, font, size);
      },
      right(xRight, baseline, str, { bold: isBold = false, size = 9.8, color = BLACK } = {}) {
        const font = isBold ? bold : regular;
        const t = enc(str);
        page.drawText(t, { x: xRight - sw(t, font, size), y: y(baseline), size, font, color });
      },
      center(cx, baseline, str, { bold: isBold = false, size = 10.3, color = BLACK } = {}) {
        const font = isBold ? bold : regular;
        const t = enc(str);
        page.drawText(t, { x: cx - sw(t, font, size) / 2.0, y: y(baseline), size, font, color });
      },
      hline(x0, x1, yTop, width = 0.75) {
        page.drawLine({
          start: { x: x0, y: y(yTop) },
          end: { x: x1, y: y(yTop) },
          thickness: width,
          color: BLACK,
        });
      },
      filledRect(x0, y0Top, x1, y1Top) {
        page.drawRectangle({
          x: x0,
          y: y(y1Top),
          width: x1 - x0,
          height: y1Top - y0Top,
          color: BLACK,
        });
      },
    };
  }

  function drawAddressLine(pg, x0, baseline, text) {
    let x = x0;
    for (const [chunk, sup] of ordinalSegments(text)) {
      if (sup) {
        pg.text(x, baseline - 2.3, chunk, { size: 6.8 });
        x += sw(enc(chunk), regular, 6.8);
      } else {
        pg.text(x, baseline, chunk, { size: 10.3 });
        x += sw(enc(chunk), regular, 10.3);
      }
    }
  }

  function drawLetterhead(pg) {
    pg.center(PAGE_W / 2.0, TITLE_BASELINE, profile.name, { bold: true, size: 13.4 });
    // Two thick rules spanning the page, as in the original document.
    pg.filledRect(1.3, 72.1, PAGE_W - 0.2, 73.06);
    pg.filledRect(1.3, 74.14, PAGE_W - 0.2, 75.1);
    pg.right(INVOICE_RIGHT, INVOICE_BASELINE, `Invoice No - ${invoiceNo}`, { size: 9.8 });
    pg.right(INVOICE_RIGHT, DATE_BASELINE, `Date: ${dateStr}`, { size: 9.8 });

    pg.text(LEFT, TO_BASELINE, "To,");
    pg.text(LEFT, CLIENT_NAME_BASELINE, client.name || "", { bold: true });
    let lineTop = ADDR_START;
    for (const line of client.address_lines || []) {
      if (line && line.trim()) drawAddressLine(pg, LEFT, lineTop, line);
      lineTop += ADDR_STEP;
    }
    const gst = (client.gst || "").trim();
    if (gst) {
      const x = pg.text(LEFT, GST_BASELINE, "GST No. ", { bold: true });
      pg.text(x, GST_BASELINE, gst);
    }
    const pan = (client.pan || "").trim();
    if (pan) {
      const x = pg.text(LEFT, PAN_BASELINE, "PAN: ", { bold: true });
      pg.text(x, PAN_BASELINE, pan);
    }

    const subject = "Sub: Invoice";
    const subjectW = sw(subject, bold, 10.3);
    pg.center(PAGE_W / 2.0, SUBJECT_BASELINE, subject, { bold: true });
    pg.hline(PAGE_W / 2.0 - subjectW / 2.0, PAGE_W / 2.0 + subjectW / 2.0, SUBJECT_BASELINE + 1.15);
  }

  function drawContinuationHead(pg) {
    pg.text(LEFT, 64.0, profile.name, { bold: true, size: 11.5 });
    pg.right(INVOICE_RIGHT, 64.0, `Invoice No - ${invoiceNo} (continued)`, { size: 9.8 });
  }

  const heading = "Affiliate reimbursement -";

  function drawTable(pg, pageData, numberStart, continued) {
    const top = pageData.top;
    const pageItems = pageData.items;
    const isLast = pageData.last;

    const tableHeading = continued ? "Affiliate reimbursement (continued) -" : heading;
    const itemsTop = top + HEADER_H;
    const itemsH = itemsHeight(pageItems);
    const itemsBottom = itemsTop + itemsH;
    const totalTop = itemsBottom;
    const bottom = isLast ? totalTop + TOTAL_H : itemsBottom;

    // Outer frame and column divider.
    const frame = pg.raw;
    frame.drawRectangle({
      x: TABLE_X0,
      y: y(bottom),
      width: TABLE_X1 - TABLE_X0,
      height: bottom - top,
      borderWidth: 0.75,
      borderColor: BLACK,
    });
    frame.drawLine({
      start: { x: TABLE_XMID, y: y(top) },
      end: { x: TABLE_XMID, y: y(bottom) },
      thickness: 0.75,
      color: BLACK,
    });
    if (isLast) {
      pg.hline(TABLE_X0, TABLE_X1, totalTop);
    }

    pg.text(71.3, top + 21.78, tableHeading, { bold: true, size: 10.3 });

    let rowTop = itemsTop;
    pageItems.forEach((item, idx) => {
      const number = numberStart + idx;
      const amount = Number(item.amount);
      const desc = truncate(`${number}.  ${item.desc}`, regular, 10.3, TABLE_XMID - 89.4 - 14);
      pg.text(89.4, rowTop + 12.05, desc, { size: 10.3 });
      pg.center(AMOUNT_CENTER, rowTop + 12.05, formatIndian(amount), { size: 9.8 });
      const sub = item.sub || "";
      if (sub) {
        const subText = truncate(sub, regular, 8.6, TABLE_XMID - 89.4 - 14);
        pg.text(89.4, rowTop + 23.2, subText, { size: 8.6, color: GRAY });
      }
      rowTop += rowHeight(item);
    });

    if (isLast) {
      const baseline = totalTop + 10.52;
      pg.right(457.4, baseline, "Total", { bold: true, size: 9.8 });
      pg.center(AMOUNT_CENTER, baseline, formatIndian(pageData.total), { bold: true, size: 9.8 });
    }
    return bottom;
  }

  function drawClosing(pg, total, tableBottom) {
    const delta = tableBottom - ORIG_TABLE_BOTTOM;
    const words = `Rupees ${amountInWords(total)} Only`;
    pg.center(PAGE_W / 2.0, 434.6 + delta, words, { bold: true, size: 11.2 });

    const noteBase = 475.9 + delta;
    const x = pg.text(LEFT, noteBase, "Note:", { bold: true, size: 11.2 });
    pg.hline(LEFT, LEFT + sw("Note", bold, 11.2), noteBase + 1.15);
    pg.text(x + 3.0, noteBase, "Kindly transfer the amount to below mentioned bank details.", { size: 11.2 });

    const bankBase = 501.5 + delta;
    pg.text(LEFT, bankBase, "Bank Details:", { bold: true, size: 11.2 });
    pg.hline(LEFT, LEFT + sw("Bank Details:", bold, 11.2), bankBase + 1.15);

    const bank = profile.bank || {};
    let branchLines = (bank.branch_lines || []).filter((ln) => ln);
    if (!branchLines.length) branchLines = [""];
    const rows = [
      ["Account Name", bank.account_name || ""],
      ["Account Number", bank.account_number || ""],
      ["Account Type", bank.account_type || ""],
      ["IFSC Code", bank.ifsc || ""],
      ["Bank Name", bank.bank_name || ""],
    ];
    rows.forEach(([label, value], i) => {
      const base = bankBase + BANK_ROW_OFFSETS[i];
      pg.text(LEFT, base, label, { size: 11.9 });
      pg.text(216.3, base, `- ${value}`, { size: 11.2 });
    });
    const branchBase = bankBase + BANK_ROW_OFFSETS[5];
    pg.text(LEFT, branchBase, "Branch Address", { size: 11.9 });
    pg.text(216.3, branchBase, `- ${branchLines[0]}`, { size: 11.2 });
    if (branchLines.length > 1) {
      pg.text(235.1, bankBase + BRANCH_LINE2_OFFSET, branchLines[1], { size: 11.2 });
    }
    const panBase = bankBase + BANK_ROW_OFFSETS[6];
    const footerPan = (bank.pan || "").trim() || (profile.pan || "").trim();
    pg.text(LEFT, panBase, "PAN No.", { size: 11.9 });
    pg.text(216.3, panBase, `- ${footerPan}`, { size: 11.2 });
  }

  let embeddedSig = null;
  async function prepareSignature() {
    const sig = profile.signature;
    if (!sig || !sig.bytes || !sig.bytes.length) return null;
    try {
      const bytes = sig.bytes instanceof Uint8Array ? sig.bytes : new Uint8Array(sig.bytes);
      const mime = String(sig.mime || "").toLowerCase();
      if (mime === "image/png") return await pdfDoc.embedPng(bytes);
      if (mime === "image/jpeg" || mime === "image/jpg") return await pdfDoc.embedJpg(bytes);
      // Unknown mime: try PNG then JPEG.
      try { return await pdfDoc.embedPng(bytes); } catch (e) { return await pdfDoc.embedJpg(bytes); }
    } catch (err) {
      return null; // skip a broken image rather than fail the invoice
    }
  }

  function drawSignoff(pg) {
    pg.text(LEFT, THANKING_BASELINE, "Thanking you,", { size: 11.9 });
    const signer = profile.signer || profile.name;
    pg.text(LEFT, SIGNER_BASELINE, signer, { bold: true, size: 11.2 });
    if (!embeddedSig) return;
    const [x0, y0Top, x1, y1Top] = SIGNATURE_BOX;
    const maxW = x1 - x0;
    const maxH = y1Top - y0Top;
    const iw = embeddedSig.width;
    const ih = embeddedSig.height;
    if (!iw || !ih) return;
    const scale = Math.min(maxW / iw, maxH / ih);
    const w = iw * scale;
    const h = ih * scale;
    pg.raw.drawImage(embeddedSig, { x: x0, y: y(y1Top), width: w, height: h });
  }

  const total = items.reduce((sum, it) => sum + Number(it.amount), 0);
  const pages = paginate(items);
  embeddedSig = await prepareSignature();

  let number = 1;
  pages.forEach((pageData, i) => {
    pageData.total = total;
    const framePage = pdfDoc.addPage([PAGE_W, PAGE_H]);
    const pg = pageApi(framePage);
    if (i === 0) drawLetterhead(pg);
    else drawContinuationHead(pg);
    const bottom = drawTable(pg, pageData, number, i > 0);
    if (pageData.last) drawClosing(pg, total, bottom);
    else pg.right(INVOICE_RIGHT, bottom + 24, "Continued on next page...", { size: 9.0 });
    drawSignoff(pg);
    number += pageData.items.length;
  });

  const bytes = await pdfDoc.save();
  const filename = outputFilename(dateStr, DEFAULT_PATTERN, invoiceNo);
  return {
    bytes,
    filename,
    total,
    totalWords: amountInWords(total),
    pages: pages.length,
  };
}
