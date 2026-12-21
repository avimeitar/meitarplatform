"use client";

import { useEffect, useState } from "react";
import { addDays, dayLabel, fD, fT, iso, nextWorkday, sameDay, sod } from "@/lib/crm/dates";

/** When a task is due: in a while from now (the usual), or on a day and at a time. */
export type Due = { kind: "in"; minutes: number } | { kind: "custom"; amount: string; unit: "min" | "hour" } | { kind: "at"; day: string; time: string };

export const DEFAULT_DUE: Due = { kind: "in", minutes: 30 };

const QUICK: [number, string][] = [
  [30, "בעוד חצי שעה"],
  [60, "בעוד שעה"],
  [120, "בעוד שעתיים"],
  [240, "בעוד 4 שעות"],
];
/** Up to two weeks ahead, in minutes. */
const MAX_MINUTES = 14 * 24 * 60;

/** How many minutes from now, or null when what was typed is not a number of minutes or hours. */
export function dueMinutes(d: Due): number | null {
  if (d.kind === "in") return d.minutes;
  if (d.kind !== "custom") return null;
  const n = Number(d.amount.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  const m = Math.round(d.unit === "hour" ? n * 60 : n);
  return m >= 1 && m <= MAX_MINUTES ? m : null;
}

/** What the task action takes: minutes from now, or a day and a time. Null when it is not complete. */
export function dueInput(d: Due): { inMinutes: number } | { day: string; time: string } | null {
  if (d.kind === "at") return /^\d{1,2}:\d{2}$/.test(d.time) ? { day: d.day, time: d.time } : null;
  const m = dueMinutes(d);
  return m ? { inMinutes: m } : null;
}

/** "16:40", "מחר 09:10", or the day and the time further on. */
function when(at: Date, now: Date): string {
  if (sameDay(at, now)) return fT(at);
  if (sameDay(at, addDays(sod(now), 1))) return `מחר ${fT(at)}`;
  return `${dayLabel(at, now)} ${fD(at)} ${fT(at)}`;
}

/**
 * "מתי": half an hour, an hour, two hours or four hours from now in one tap, any number of minutes or hours
 * typed by hand, or a day and a time. Each choice shows the time it comes to.
 */
export function DueChooser({ value, onChange, label = "מתי" }: { value: Due; onChange: (d: Due) => void; label?: string }) {
  // the clock is read in the browser only (the page may first be drawn on the server), and kept fresh
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const at = (minutes: number) => (now ? when(new Date(now.getTime() + minutes * 60_000), now) : "");
  const custom = value.kind === "custom" ? value : null;
  const typed = custom ? dueMinutes(custom) : null;
  const days = [sod(now ?? new Date()), ...Array.from({ length: 13 }, (_, i) => addDays(sod(now ?? new Date()), i + 1))].filter((d) => d.getDay() !== 6);
  return (
    <fieldset className="due">
      <legend>{label}</legend>
      <div className="due-chips" role="radiogroup" aria-label={label}>
        {QUICK.map(([m, text]) => {
          const on = value.kind === "in" && value.minutes === m;
          return (
            <button key={m} type="button" role="radio" aria-checked={on} className={"due-chip" + (on ? " on" : "")} onClick={() => onChange({ kind: "in", minutes: m })}>
              <span>{text}</span>
              {now && <small>{at(m)}</small>}
            </button>
          );
        })}
        <button type="button" role="radio" aria-checked={!!custom} className={"due-chip" + (custom ? " on" : "")} onClick={() => !custom && onChange({ kind: "custom", amount: "", unit: "min" })}>
          <span>עוד כמה זמן…</span>
          <small>דקות או שעות</small>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={value.kind === "at"}
          className={"due-chip" + (value.kind === "at" ? " on" : "")}
          onClick={() => value.kind !== "at" && onChange({ kind: "at", day: iso(nextWorkday(now ?? new Date())), time: "10:00" })}
        >
          <span>יום ושעה אחרים</span>
          <small>מחר, השבוע…</small>
        </button>
      </div>
      {custom && (
        <div className="due-more">
          <span>בעוד</span>
          <label>
            <span className="sr">כמה</span>
            <input type="number" inputMode="decimal" min={1} step="any" value={custom.amount} onChange={(e) => onChange({ ...custom, amount: e.target.value })} autoFocus placeholder="45" />
          </label>
          <label>
            <span className="sr">דקות או שעות</span>
            <select value={custom.unit} onChange={(e) => onChange({ ...custom, unit: e.target.value as "min" | "hour" })}>
              <option value="min">דקות</option>
              <option value="hour">שעות</option>
            </select>
          </label>
          <output aria-live="polite">{typed ? `יוצא ${at(typed)}` : custom.amount ? "עד שבועיים קדימה" : ""}</output>
        </div>
      )}
      {value.kind === "at" && (
        <div className="frow">
          <label className="fld">
            <span>יום</span>
            <select value={value.day} onChange={(e) => onChange({ ...value, day: e.target.value })}>
              {days.map((d) => (
                <option key={iso(d)} value={iso(d)}>
                  {dayLabel(d)}
                  {dayLabel(d).includes(" ") ? "" : ` (${fD(d)})`}
                </option>
              ))}
            </select>
          </label>
          <label className="fld">
            <span>שעה</span>
            <input type="time" step={60} value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} />
          </label>
        </div>
      )}
    </fieldset>
  );
}
