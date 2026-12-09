"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { bulkArchiveAction, bulkLeadsAction } from "@/app/actions/bulk";
import { logWhatsAppAction } from "@/app/actions/leads";
import { newBroadcastAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useMessages, waLink, type SheetLead } from "@/components/crm/Sheets";
import { useDrawer } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";
import { ST } from "@/lib/crm/constants";
import type { ActionResult } from "@/lib/action";
import type { LeadRow } from "./LeadsTable";

/** What a bulk change can offer, from the page. */
export type BulkLists = {
  people: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  sources: string[];
  reasons: string[];
  campaigns: string[];
  canEdit: boolean;
  canAssign: boolean;
  canArchive: boolean;
  /** WhatsApp to many clients at once from the person's own WhatsApp: only the system administrators. Everyone else sends to one client at a time. */
  canMessage: boolean;
  /** May send broadcasts from the business number. */
  canBroadcast: boolean;
};

type Kind = "status" | "owner" | "project" | "source" | "next" | "note" | "campaign" | "consent" | "wa" | "archive";
const TITLES: Record<Kind, string> = {
  status: "שינוי סטטוס",
  owner: "שינוי מנהל לקוח",
  project: "שינוי פרויקט",
  source: "שינוי מקור הגעה",
  next: "מתי לחזור",
  note: "הוספת הערה",
  campaign: "שינוי קמפיין",
  consent: "אישור דיוור",
  wa: "שליחת וואטסאפ",
  archive: "העברה לארכיון",
};
const STATUSES = ["new", "process", "noans", "resched", "follow", "won", "lost"] as const;

type Target = { ids: string[] } | { filter: Record<string, string> };

/**
 * Above the table once clients are chosen: how many, one menu of changes for all of them, and (when the whole page is
 * chosen) a way to take every client in the filter.
 */
export function BulkBar({ rows, sel, clear, total, filter, lists }: { rows: LeadRow[]; sel: Set<string>; clear: () => void; total: number; filter: Record<string, string>; lists: BulkLists }) {
  const drawer = useDrawer();
  const [all, setAll] = useState(false);
  const pageChosen = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const everything = all && pageChosen && total > rows.length;
  const count = everything ? total : sel.size;
  const target: Target = everything ? { filter } : { ids: [...sel] };
  const chosen = rows.filter((r) => sel.has(r.id));
  const done = () => {
    setAll(false);
    clear();
  };
  const kinds: Kind[] = [
    ...(lists.canEdit ? (["status"] as Kind[]) : []),
    ...(lists.canAssign ? (["owner"] as Kind[]) : []),
    ...(lists.canEdit ? (["project", "source", "next", "note", "campaign", "consent"] as Kind[]) : []),
    ...((!everything && lists.canMessage) || lists.canBroadcast ? (["wa"] as Kind[]) : []),
    ...(lists.canArchive ? (["archive"] as Kind[]) : []),
  ];
  const open = (k: Kind) =>
    drawer.open({
      title: `${TITLES[k]}: ${count === 1 ? "לקוח אחד" : `${count.toLocaleString("he-IL")} לקוחות`}`,
      content:
        k === "wa" ? (
          <WaWays rows={everything ? [] : chosen} count={count} target={target} canBroadcast={lists.canBroadcast} canPhone={lists.canMessage} onDone={done} />
        ) : (
          <BulkSheet kind={k} count={count} target={target} lists={lists} onDone={done} />
        ),
      sheet: true,
    });
  return (
    <div className="bulk" role="region" aria-label="פעולות על הלקוחות שנבחרו">
      <b>{everything ? `כל ${total.toLocaleString("he-IL")} הלקוחות שבסינון נבחרו` : sel.size === 1 ? "לקוח אחד נבחר" : `${sel.size} לקוחות נבחרו`}</b>
      <label>
        <span className="sr">מה לעשות עם הלקוחות שנבחרו</span>
        <select
          value=""
          onChange={(e) => {
            const k = e.target.value as Kind;
            if (k) open(k);
          }}
        >
          <option value="">פעולה…</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {TITLES[k]}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="btn sm" onClick={done}>
        ניקוי הבחירה
      </button>
      {pageChosen && total > rows.length && (
        <button type="button" className="linkish" onClick={() => setAll(!everything)}>
          {everything ? `רק ${rows.length} שעל המסך` : `בחירת כל ${total.toLocaleString("he-IL")} הלקוחות שבסינון`}
        </button>
      )}
    </div>
  );
}

/** One change for all the chosen clients: what to change to, then one button that says how many. */
function BulkSheet({ kind, count, target, lists, onDone }: { kind: Exclude<Kind, "wa">; count: number; target: Target; lists: BulkLists; onDone: () => void }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const [v, setV] = useState("");
  const [reason, setReason] = useState("");
  const [day, setDay] = useState("");
  const [time, setTime] = useState("10:00");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const n = count === 1 ? "לקוח אחד" : `${count.toLocaleString("he-IL")} לקוחות`;

  async function go(p: Promise<ActionResult<{ count: number }>>) {
    setBusy(true);
    const r = await runner(p);
    setBusy(false);
    if (r.ok) {
      drawer.close();
      onDone();
    }
  }
  function submit() {
    setErr("");
    switch (kind) {
      case "status":
        if (!v) return setErr("צריך לבחור סטטוס");
        if (v === "lost" && !reason) return setErr("צריך לבחור סיבה");
        return go(bulkLeadsAction(target, { kind: "status", status: v, reason: v === "lost" ? reason : null }));
      case "owner":
        if (!v) return setErr("צריך לבחור למי");
        return go(bulkLeadsAction(target, { kind: "owner", ownerId: v === "none" ? null : v }));
      case "project":
        if (!v) return setErr("צריך לבחור פרויקט");
        return go(bulkLeadsAction(target, { kind: "project", projectId: v === "none" ? null : v }));
      case "source":
        if (!v.trim()) return setErr("צריך לבחור מקור");
        return go(bulkLeadsAction(target, { kind: "source", source: v.trim() }));
      case "next":
        if (v === "clear") return go(bulkLeadsAction(target, { kind: "next", at: null }));
        if (!day) return setErr("צריך לבחור יום");
        return go(bulkLeadsAction(target, { kind: "next", at: `${day}T${time || "10:00"}` }));
      case "note":
        if (!v.trim()) return setErr("צריך לכתוב משהו בהערה");
        return go(bulkLeadsAction(target, { kind: "note", text: v.trim() }));
      case "campaign":
        return go(bulkLeadsAction(target, { kind: "campaign", campaign: v.trim() || null }));
      case "consent":
        if (!v) return setErr("צריך לבחור כן או לא");
        return go(bulkLeadsAction(target, { kind: "consent", consent: v === "yes" }));
      case "archive":
        return go(bulkArchiveAction(target));
    }
  }

  const radios = (name: string, options: [string, string][]) => (
    <div className="bulk-radios" role="radiogroup">
      {options.map(([value, label]) => (
        <label key={value} className="check">
          <input type="radio" name={name} checked={v === value} onChange={() => setV(value)} />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );

  let body: React.ReactNode = null;
  let button = `עדכון ${n}`;
  let danger = false;
  switch (kind) {
    case "status":
      body = (
        <>
          {radios(
            "st",
            STATUSES.map((s) => [s, ST[s].l]),
          )}
          {v === "lost" && (
            <label className="fld">
              <span className="req">למה לא רלוונטי</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="">בוחרים סיבה</option>
                {lists.reasons.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
          )}
          {v === "won" && <p className="muted">הלקוחות יעברו ל״נחתמה עסקה״ ויופיעו בעסקאות הסגורות של הפרויקט.</p>}
          {v === "lost" && <p className="muted">פגישות שנקבעו להם יבוטלו, והתזכורות שלהם ייסגרו.</p>}
          <p className="muted">״נקבעה פגישה״ ו״התקיימה פגישה״ מתעדכנים מהפגישה עצמה.</p>
        </>
      );
      if (v === "won") button = `כן, ${n}: נחתמה עסקה`;
      break;
    case "owner":
      body = (
        <label className="fld">
          <span className="req">מנהל הלקוח החדש</span>
          <select value={v} onChange={(e) => setV(e.target.value)}>
            <option value="">בוחרים</option>
            {lists.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="none">בלי מנהל לקוח (להסיר את השיוך)</option>
          </select>
        </label>
      );
      button = `שיוך ${n}`;
      break;
    case "project":
      body = (
        <label className="fld">
          <span className="req">הפרויקט</span>
          <select value={v} onChange={(e) => setV(e.target.value)}>
            <option value="">בוחרים פרויקט</option>
            {lists.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="none">בלי פרויקט</option>
          </select>
        </label>
      );
      break;
    case "source":
      body = (
        <label className="fld">
          <span className="req">מקור ההגעה</span>
          <select value={v} onChange={(e) => setV(e.target.value)}>
            <option value="">בוחרים מקור</option>
            {lists.sources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      );
      break;
    case "next":
      body = (
        <>
          <div className="bulk-two">
            <label className="fld">
              <span className="req">יום</span>
              <input type="date" value={day} onChange={(e) => (setDay(e.target.value), setV(""))} />
            </label>
            <label className="fld">
              <span>שעה</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} step={60} />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={v === "clear"} onChange={(e) => setV(e.target.checked ? "clear" : "")} />
            <span>להסיר את התאריך לחזור</span>
          </label>
        </>
      );
      break;
    case "note":
      body = (
        <label className="fld">
          <span className="req">ההערה</span>
          <textarea value={v} onChange={(e) => setV(e.target.value)} rows={4} maxLength={4000} placeholder="תיכתב בהיסטוריה של כל אחד מהלקוחות" />
        </label>
      );
      button = `הוספה ל${n}`;
      break;
    case "campaign":
      body = (
        <>
          <label className="fld">
            <span>הקמפיין</span>
            <input value={v} onChange={(e) => setV(e.target.value)} list="bulk-campaigns" maxLength={200} placeholder="בוחרים מהרשימה או כותבים שם" autoComplete="off" />
            <datalist id="bulk-campaigns">
              {lists.campaigns.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          <p className="muted">ריק: הקמפיין יוסר מהלקוחות.</p>
        </>
      );
      break;
    case "consent":
      body = radios("consent", [
        ["yes", "כן, אישרו לקבל דיוור"],
        ["no", "לא אישרו"],
      ]);
      break;
    case "archive":
      body = (
        <>
          <p className="confirm-q">להעביר {n} לארכיון?</p>
          <p className="muted">הם יוצאו מהמערכת עם כל ההיסטוריה שלהם, הפגישות והמשימות. בארכיון רואים אותם, רק מנהלי מערכת. אי אפשר לבטל את זה מכאן.</p>
        </>
      );
      button = `כן, להעביר ${n} לארכיון`;
      danger = true;
      break;
  }

  return (
    <form
      className="sheet-body"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) submit();
      }}
    >
      {body}
      {err && (
        <p className="form-error" role="alert">
          {err}
        </p>
      )}
      <button type="submit" className={"bigbtn " + (danger ? "danger" : "call")} disabled={busy}>
        {busy ? "מעדכנים…" : button}
      </button>
      <button type="button" className="bigbtn light" onClick={drawer.close}>
        ביטול
      </button>
    </form>
  );
}

/** One by one from a personal WhatsApp, at most this many at a time: more than that looks like spam to WhatsApp, and it may block the number. */
const PHONE_MAX = 30;

const clients = (n: number, one: string, many: string) => (n === 1 ? `לקוח אחד ${one}` : `${n.toLocaleString("he-IL")} לקוחות ${many}`);

/**
 * WhatsApp to the chosen clients, two ways: a broadcast from the business number, which opens as a draft (there the
 * template, the time and who is left out are chosen and checked), or one by one from the person's own WhatsApp
 * (only the system administrators).
 */
function WaWays({ rows, count, target, canBroadcast, canPhone, onDone }: { rows: LeadRow[]; count: number; target: Target; canBroadcast: boolean; canPhone: boolean; onDone: () => void }) {
  const drawer = useDrawer();
  const router = useRouter();
  const runner = useRunner();
  const onScreen = rows.length > 0 && rows.length === count;
  const phoneOk = canPhone && onScreen && count <= PHONE_MAX;
  const [way, setWay] = useState<"choose" | "phone">(!canBroadcast && phoneOk ? "phone" : "choose");
  const [busy, setBusy] = useState(false);
  if (way === "phone") return <BulkWa rows={rows} />;

  const optedOut = rows.filter((r) => r.optedOut).length;
  const noConsent = rows.filter((r) => !r.consent && !r.optedOut).length;
  async function broadcast() {
    setBusy(true);
    const audience = "ids" in target ? { mode: "ids", ids: target.ids } : { mode: "filter", filter: target.filter };
    const r = await runner(newBroadcastAction(audience), { quiet: true });
    if (!r.ok || !r.data) return setBusy(false);
    drawer.close();
    onDone();
    router.push(`/whatsapp/broadcasts/${r.data.id}`);
  }
  return (
    <div className="sheet-body">
      <div className="opts">
        {canBroadcast && (
          <button type="button" className="opt good" disabled={busy} onClick={broadcast}>
            <span className="oi">
              <Icon name="mega" />
            </span>
            <span>
              <b>{busy ? "פותחים טיוטה…" : "דיוור מהמספר העסקי"}</b>
              <small>הודעה בתבנית ש-Meta אישרה, לכולם בבת אחת. במסך הבא בוחרים תבנית ומועד, ורואים מי יקבל ומי לא.</small>
            </span>
          </button>
        )}
        {canPhone && (
          <button type="button" className="opt" disabled={!phoneOk || busy} onClick={() => setWay("phone")}>
            <span className="oi">
              <Icon name="wa" />
            </span>
            <span>
              <b>מהוואטסאפ שלי, אחד אחד</b>
              <small>
                {phoneOk
                  ? "ההודעה נפתחת בוואטסאפ שלך לכל לקוח בתורו, ושם לוחצים ״שליחה״."
                  : !onScreen
                    ? "מהוואטסאפ שלך שולחים רק ללקוחות שעל המסך."
                    : `מהוואטסאפ שלך שולחים עד ${PHONE_MAX} לקוחות בכל פעם, כדי שוואטסאפ לא יחסום את המספר.`}
              </small>
            </span>
          </button>
        )}
      </div>
      {canBroadcast && (optedOut > 0 || noConsent > 0) && (
        <p className="muted">
          {[optedOut ? clients(optedOut, "ביקש הסרה מדיוורים", "ביקשו הסרה מדיוורים") : "", noConsent ? clients(noConsent, "עוד לא אישר קבלת דיוור", "עוד לא אישרו קבלת דיוור") : ""]
            .filter(Boolean)
            .join(", ו-")}
          . בדיוור מהמספר העסקי, לקוחות שביקשו הסרה לא יקבלו שום דיוור, ולקוחות שלא אישרו דיוור לא יקבלו הודעות שיווק.
        </p>
      )}
      {!canBroadcast && !phoneOk && <p className="muted">כדי לשלוח לכולם בבת אחת צריך דיוור מהמספר העסקי. אפשר לבקש ממנהל המערכת.</p>}
    </div>
  );
}

/** WhatsApp goes out from the person's own WhatsApp, one client at a time: one message, then a button per client. */
function BulkWa({ rows }: { rows: LeadRow[] }) {
  const runner = useRunner();
  const messages = useMessages();
  const lead = (r: LeadRow): SheetLead => ({ id: r.id, name: r.name, phoneRaw: r.phoneRaw, projectName: r.projectName });
  const first = rows.length ? messages.ready(lead(rows[0])) : [];
  const [title, setTitle] = useState("");
  const [sent, setSent] = useState<Set<string>>(new Set());
  const textFor = (r: LeadRow) => messages.ready(lead(r)).find(([t]) => t === title)?.[1] ?? "";
  if (!title)
    return (
      <div className="sheet-body">
        <p className="muted">בוחרים הודעה. אחר כך היא נפתחת בוואטסאפ שלך לכל לקוח בתורו, עם השם שלו, ושם לוחצים ״שליחה״.</p>
        <div className="opts">
          {first.map(([t, text]) => (
            <button key={t} type="button" className="opt" onClick={() => setTitle(t)}>
              <span className="oi">
                <Icon name="wa" />
              </span>
              <span>
                <b>{t}</b>
                <small>{text}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  const next = rows.find((r) => !sent.has(r.id) && !r.optedOut);
  return (
    <div className="sheet-body">
      <div className="wa-preview">{textFor(rows[0])}</div>
      <p className="muted">
        נשלח ל-{sent.size} מתוך {rows.length}. כל לחיצה פותחת את ההודעה בוואטסאפ ונרשמת בכרטיס הלקוח.
      </p>
      <ul className="wa-list">
        {rows.map((r) => (
          <li key={r.id} className={sent.has(r.id) ? "done" : ""}>
            <span>
              <b>{r.name}</b>
              <small className="ltr">{r.phone}</small>
              {r.optedOut && <small className="out">בקשת הסרה מדיוורים</small>}
            </span>
            <a
              className={"btn sm " + (r.id === next?.id ? "primary" : "")}
              href={waLink(r.phoneRaw, textFor(r))}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                runner(logWhatsAppAction(r.id, textFor(r)), { quiet: true });
                setSent((s) => new Set(s).add(r.id));
              }}
            >
              {sent.has(r.id) ? (
                <>
                  <Icon name="check" />
                  נשלח
                </>
              ) : (
                <>
                  <Icon name="wa" />
                  שליחה
                </>
              )}
            </a>
          </li>
        ))}
      </ul>
      <button type="button" className="btn sm ghost" onClick={() => setTitle("")}>
        הודעה אחרת
      </button>
    </div>
  );
}
