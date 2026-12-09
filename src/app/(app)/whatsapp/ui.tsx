// Small pieces shared by the WhatsApp screens (and the client's card): no data, no server-only code.
import { Icon } from "@/components/Icon";
import { fD, fT, WD } from "@/lib/crm/dates";
import { CATEGORY_LABEL, STATUS_LABEL } from "@/lib/whatsapp/templates";

const TONES = ["p1", "p2", "p3", "p4"];

/** The same client always gets the same avatar color. */
export function tone(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}

export function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return (p[0]?.[0] ?? "") + (p[1]?.[0] ?? "");
}

export function CatChip({ category }: { category: string }) {
  return <span className={"wa-cat " + (category === "MARKETING" ? "mk" : "sv")}>{CATEGORY_LABEL[category as "MARKETING"] ?? category}</span>;
}

/** Where a template stands at Meta. */
export function TplStatus({ status }: { status: string }) {
  const label = STATUS_LABEL[status] ?? status;
  if (status === "APPROVED")
    return (
      <span className="wa-st ok">
        <Icon name="cc" />
        {label}
      </span>
    );
  if (status === "PENDING" || status === "IN_APPEAL")
    return (
      <span className="wa-st wait">
        <Icon name="clock" />
        {label}
      </span>
    );
  if (status === "REJECTED")
    return (
      <span className="wa-st bad">
        <Icon name="x" />
        {label}
      </span>
    );
  if (status === "PAUSED" || status === "DISABLED")
    return (
      <span className="wa-st bad">
        <Icon name="alert" />
        {label}
      </span>
    );
  return <span className="wa-st">{label}</span>;
}

/** The ticks of a message we sent: a clock while it goes out, one tick sent, two delivered, two blue read. */
export function Ticks({ status }: { status: string }) {
  if (status === "QUEUED" || status === "SENDING") return <Icon name="clock" className="wa-tick" />;
  if (status === "FAILED") return <Icon name="alert" className="wa-tick bad" />;
  if (status === "SENT") return <Icon name="check" className="wa-tick" />;
  return <Icon name="checks" className={"wa-tick" + (status === "READ" ? " read" : "")} />;
}

const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** In the conversations list: the time today, "אתמול", the weekday this week, then the date. */
export function listTime(d: Date, now = new Date()): string {
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days <= 0) return fT(d);
  if (days === 1) return "אתמול";
  if (days < 7) return `יום ${WD[d.getDay()].slice(0, 1)}׳`;
  return fD(d);
}

/** Between the messages: "היום", "אתמול", "יום שלישי, 8.12". */
export function dayTitle(d: Date, now = new Date()): string {
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return "היום";
  if (days === 1) return "אתמול";
  return `יום ${WD[d.getDay()]}, ${fD(d)}`;
}

export const sameDay = (a: Date, b: Date) => day(a) === day(b);

/** "עד מחר ב-10:42", "עד היום ב-18:05": when the 24 hours end. */
export function untilText(end: Date, now = new Date()): string {
  const days = Math.round((day(end) - day(now)) / 86_400_000);
  return `עד ${days === 0 ? "היום" : days === 1 ? "מחר" : `${WD[end.getDay()]} ${fD(end)}`} ב-${fT(end)}`;
}

export const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "");
export const fmt = (n: number) => n.toLocaleString("en-US");
