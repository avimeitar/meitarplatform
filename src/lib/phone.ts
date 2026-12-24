import { parsePhoneNumberFromString } from "libphonenumber-js";

// marks some phones and spreadsheets put around numbers (right-to-left marks, zero-width spaces)
const INVISIBLE = /[​-‏‪-‮⁦-⁩﻿]/g;

/** One number as written: Israeli (050-1234567, 501234567, 972501234567, +972 050…), or international (+44…, 0044…, 447911123456). */
function parseOne(raw: string, loose: boolean): string | null {
  const s = raw.replace(INVISIBLE, "").trim();
  if (!s) return null;
  const il = parsePhoneNumberFromString(s, "IL");
  if (il?.isValid()) return il.number;
  // an international number written without the "+": 00 44…, or 44 7911… (only long enough to be one)
  const digits = s.replace(/\D/g, "");
  const intl = digits.startsWith("00") ? digits.slice(2) : !s.trim().startsWith("+") && !digits.startsWith("0") && digits.length >= 11 ? digits : null;
  if (intl) {
    const p = parsePhoneNumberFromString(`+${intl}`);
    if (p?.isValid()) return p.number;
  }
  if (loose && il?.isPossible()) return il.number;
  return null;
}

/** Splits "050-1234567 / 052-7654321" into the numbers in it. */
function parts(s: string): string[] {
  return s.split(/[/,;|\\]|\s+(?:או|or)\s+/i).map((x) => x.trim()).filter(Boolean);
}

function normalize(input: string | null | undefined, loose: boolean): string | null {
  if (!input) return null;
  const cleaned = String(input).trim();
  if (!cleaned) return null;
  const whole = parseOne(cleaned, false);
  if (whole) return whole;
  // more than one number in the field: the first good one
  const many = parts(cleaned);
  if (many.length > 1) for (const p of many) {
    const one = parseOne(p, false);
    if (one) return one;
  }
  return loose ? parseOne(many[0] ?? cleaned, true) : null;
}

/**
 * Turns what people type into E.164 (+972501234567), or null when it is not a real number.
 * The same number written any way ("050-1234567", "501234567", "972501234567", "+972 050 123 4567") comes out the same.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  return normalize(input, false);
}

/**
 * Like normalizePhone, but for leads that arrive on their own (suppliers, Facebook, the Fireberry file): a number with a
 * digit too many or too few is still kept as written, so the lead is not lost. `suspect` says the number needs checking.
 */
export function normalizeLeadPhone(input: string | null | undefined): { phone: string; suspect: boolean } | null {
  const good = normalize(input, false);
  if (good) return { phone: good, suspect: false };
  const rough = normalize(input, true);
  return rough ? { phone: rough, suspect: true } : null;
}

/** Israeli numbers as people write them (050-123-4567); foreign numbers in international form. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.country === "IL" ? parsed.formatNational() : parsed.formatInternational();
}

/** Digits for wa.me links: 972501234567. */
export function waDigits(e164: string): string {
  return e164.replace(/\D/g, "");
}
