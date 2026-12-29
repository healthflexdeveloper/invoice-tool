# Invoice desk (online)

Turn Rapido ride receipts (PDF) into a ready-to-send invoice PDF — entirely in your browser.

**Open the tool:** <https://healthflexdeveloper.github.io/invoice-tool/>

No install, no account, no server. Receipts are read on your own computer and nothing is uploaded; your billing profiles, client details and invoice counter stay in this browser's storage (IndexedDB).

## What it does

- **Billing people (profiles):** keep several people's name, PAN, bank account details, signer and optional signature. Each person has their own running invoice number.
- **Billed to:** one editable client block (name, two address lines, optional GST and PAN). It prints under “To,” on every invoice; GST/PAN lines are left out when blank.
- **Receipts:** drop one or more Rapido receipt PDFs. Ride time, amount, ride ID and route are read in the browser and become editable rows. Unreadable files, non-Rapido PDFs and Uber receipts become empty manual rows with a note; you can always add a ride manually.
- **Invoice PDF:** same layout as the original desktop tool — A4 letterhead, payment table with pagination and truncation, total in words, bank details, signer and signature. You can **Open PDF** in a new tab or **Download PDF** (filename like `Invoice - 02 - Dec - 2026.pdf`). Nothing is saved on a server, so keep the downloaded PDF.
- **Backup / Restore:** download `invoice-desk-backup.json` to move your profiles, client and counters to another browser or computer, or to keep a copy before clearing browser data. Restoring replaces what is saved in that browser. The backup file is **not encrypted** — store it safely.

## Privacy

- Everything runs client-side as a static site. There are no analytics, cookies, CDNs or third-party requests at runtime; all libraries, fonts and the PDF worker are served from this site.
- The page asks search engines not to index it (`robots.txt` and a `noindex` meta tag), but it is a public URL: anyone with the link can open and use the tool and read its code. They cannot see other visitors' data, because each browser has its own local storage.
- This repository contains no real personal or client data. Example names, bank details and PANs are made up.

## Running locally

The site is plain HTML, CSS and ES modules with no build step. Serve the folder with any static file server, for example:

```
python -m http.server 8810
```

then open <http://127.0.0.1:8810/>. (Opening `index.html` directly from disk will not work, because browsers block module scripts and workers on `file://`.)

## Project layout

```
index.html              single page (dialogs for profile, client, backup/restore)
css/style.css           “invoice desk” styling
js/app.js               UI controller: profiles, client, rows, uploads, generate flow
js/store.js             IndexedDB storage, validation and backup/restore format
js/rapido-parser.js     reads Rapido receipt PDFs with pdf.js
js/invoice-pdf.js       draws the invoice PDF with pdf-lib + fontkit
js/money.js             Indian digit grouping and amount in words
js/vendor/              vendored browser bundles (see below)
fonts/                  Caladea Regular/Bold (OFL) + licence text
robots.txt, .nojekyll  GitHub Pages settings
```

## Deploying updates

This repository is published with GitHub Pages from the `main` branch (root). Commit and push to `main`; Pages redeploys automatically.

Browser storage is tied to the site address, so changing the domain/path would make existing visitors' saved data unreachable — ask them to export a backup first.

## Third-party software

| Component | Version | Licence |
| --- | --- | --- |
| [pdf-lib](https://pdf-lib.js.org/) | 1.17.1 | MIT |
| [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) | 1.1.1 | MIT |
| [pdf.js](https://mozilla.github.io/pdf.js/) (`pdfjs-dist`) | 3.11.174 | Apache-2.0 |
| [Caladea](https://fonts.google.com/specimen/Caladea) | Google Fonts | SIL Open Font License 1.1 (`fonts/OFL.txt`) |

Caladea is metric-compatible with Cambria and is embedded (subset) in each generated invoice. If the font cannot be loaded, the tool falls back to the built-in Times fonts.

## Testing notes

The browser code mirrors the original Python tool's receipt parser and invoice renderer, including its validation messages, pagination rules and page geometry. The site sets a strict Content-Security-Policy meta tag (`default-src 'self'`, scripts/styles/fonts/worker from the same origin, images from self/blob/data) so no third-party runtime requests can be made.
