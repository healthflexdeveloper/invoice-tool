/* Indian number formatting and amount-in-words helpers (port of money.py). */

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
  "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

/** Format an integer with Indian digit grouping: 1234567 -> 12,34,567. */
export function formatIndian(number) {
  const n = Math.trunc(Number(number));
  const negative = n < 0;
  const digits = String(Math.abs(n));
  let out = digits;
  if (digits.length > 3) {
    const tail = digits.slice(-3);
    let head = digits.slice(0, -3);
    const parts = [];
    while (head.length > 2) {
      parts.unshift(head.slice(-2));
      head = head.slice(0, -2);
    }
    if (head) parts.unshift(head);
    out = parts.join(",") + "," + tail;
  }
  return (negative ? "-" : "") + out;
}

function twoDigits(n) {
  if (n < 20) return ONES[n];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return TENS[tens] + (ones ? "-" + ONES[ones] : "");
}

/** Convert a non-negative integer to Indian-system words without the 'Rupees' prefix. */
export function amountInWords(number) {
  let n = Math.trunc(Number(number));
  if (n < 0) throw new Error("Amount cannot be negative");
  if (n === 0) return "Zero";
  const parts = [];
  for (const [divisor, label] of [[10000000, "Crore"], [100000, "Lakh"], [1000, "Thousand"]]) {
    if (n >= divisor) {
      const qty = Math.floor(n / divisor);
      n %= divisor;
      parts.push(amountInWords(qty) + " " + label);
    }
  }
  if (n >= 100) {
    const qty = Math.floor(n / 100);
    n %= 100;
    parts.push(ONES[qty] + " Hundred");
  }
  if (n) parts.push(twoDigits(n));
  return parts.join(" ");
}

/** Parse a positive whole-rupee amount typed by the user; NaN when not valid. */
export function parseAmount(raw) {
  const cleaned = String(raw == null ? "" : raw).replace(/[,\s₹]/g, "");
  if (!/^\d+$/.test(cleaned)) return NaN;
  const n = parseInt(cleaned, 10);
  return n > 0 ? n : NaN;
}
