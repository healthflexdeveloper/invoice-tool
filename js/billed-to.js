/*
 * Billed-to client printed on every invoice.
 * This is fixed for the whole tool: visitors do not edit it, and the invoice
 * renderer always receives this block. Keep in sync with the invoices the
 * business issues.
 */
export const BILLED_TO_CLIENT = Object.freeze({
  name: "M/s. DEFTRONIN TECHNOLOGIES PRIVATE LIMITED",
  address_lines: [
    "1207/343 & 1207/1/343/1, 9th Main,",
    "7th Sector, HSR Layout, Bengaluru-560102.",
  ],
  gst: "29AAKCD1476E1Z",
  pan: "AAKCD1476E",
});
