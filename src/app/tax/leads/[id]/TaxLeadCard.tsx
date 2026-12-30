"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { addTaxNoteAction, deleteTaxLeadAction, setTaxStatusAction, updateTaxLeadAction } from "@/app/actions/tax";
import { useRunner } from "@/components/ui/useRunner";
import { TAX_LOST_REASONS, TAX_ORDER, TAX_STATUS, TAX_TOPICS, type TaxTopic } from "@/lib/taxStatus";

type Lead = {
  id: string;
  name: string;
  phone: string;
  email: string;
  status: string;
  campaign: string;
  topic: string;
  refund: number | null;
  fee: number | null;
  nextAt: string | null;
  createdAt: string;
  ad: string;
  fields: [string, string][];
  notes: { id: string; kind: string; text: string; by: string | null; at: string }[];
};

const when = (iso: string) => new Date(iso).toLocaleString("he-IL", { weekday: "short", day: "numeric", month: "numeric", year: "2-digit", hour: "2-digit", minute: "2-digit" });
/** a datetime-local value, in the browser's (Israel) time */
const local = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function TaxLeadCard({ lead }: { lead: Lead }) {
  const runner = useRunner();
  const router = useRouter();
  const [lost, setLost] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: lead.name, email: lead.email, campaign: lead.campaign, refund: lead.refund?.toString() ?? "", fee: lead.fee?.toString() ?? "", nextAt: local(lead.nextAt) });
  const changed =
    f.name !== lead.name || f.email !== lead.email || f.campaign !== lead.campaign || f.refund !== (lead.refund?.toString() ?? "") || f.fee !== (lead.fee?.toString() ?? "") || f.nextAt !== local(lead.nextAt);
  const digits = lead.phone.replace(/\D/g, "");
  const first = lead.name.split(" ")[0];

  async function save() {
    setBusy(true);
    await runner(updateTaxLeadAction(lead.id, { ...f, nextAt: f.nextAt ? new Date(f.nextAt).toISOString() : null }));
    setBusy(false);
  }
  async function addNote(kind: "note" | "call") {
    setBusy(true);
    const r = await runner(addTaxNoteAction(lead.id, note, kind));
    setBusy(false);
    if (r.ok) setNote("");
  }
  const later = (h: number) => {
    const d = new Date(Date.now() + h * 3600_000);
    if (h >= 24) d.setHours(10, 0, 0, 0);
    setF({ ...f, nextAt: local(d.toISOString()) });
  };

  return (
    <div className="tx-grid tx-2">
      <div>
        <div className="tx-card">
          <div className="tx-row" style={{ marginBottom: 14 }}>
            <a className="tx-btn em" href={`tel:${lead.phone}`}>
              התקשרות
            </a>
            <a className="tx-btn" href={`https://wa.me/${digits}?text=${encodeURIComponent(`היי ${first}, `)}`} target="_blank" rel="noopener noreferrer">
              וואטסאפ
            </a>
            {lead.email && (
              <a className="tx-btn ghost" href={`mailto:${lead.email}`}>
                מייל
              </a>
            )}
          </div>
          <h2>איפה זה עומד</h2>
          <div className="tx-states" role="group" aria-label="סטטוס">
            {TAX_ORDER.map((s) => (
              <button
                key={s}
                type="button"
                className={(lead.status === s ? "on " : "") + (s === "lost" ? "lost" : "")}
                aria-pressed={lead.status === s}
                onClick={() => (s === "lost" ? setLost(true) : runner(setTaxStatusAction(lead.id, s)))}
              >
                {TAX_STATUS[s].l}
              </button>
            ))}
          </div>
          {lost && (
            <div className="tx-row" style={{ marginTop: 10 }}>
              <span className="tx-muted">למה?</span>
              {TAX_LOST_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className="tx-btn sm"
                  onClick={async () => {
                    await runner(setTaxStatusAction(lead.id, "lost", r));
                    setLost(false);
                  }}
                >
                  {r}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="tx-card">
          <h2>מה היה</h2>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={`מה דיברתם עם ${first}, מה חסר, מה הלאה`} aria-label="הערה" />
          <div className="tx-row" style={{ marginTop: 8, justifyContent: "flex-end" }}>
            <button className="tx-btn" type="button" disabled={!note.trim() || busy} onClick={() => addNote("call")}>
              לרשום כשיחה
            </button>
            <button className="tx-btn em" type="button" disabled={!note.trim() || busy} onClick={() => addNote("note")}>
              לשמור הערה
            </button>
          </div>
          {lead.notes.length ? (
            <ol className="tx-tl">
              {lead.notes.map((n) => (
                <li key={n.id} className={n.kind}>
                  <p>{n.kind === "call" ? "📞 " : ""}{n.text}</p>
                  <time suppressHydrationWarning>
                    {when(n.at)}
                    {n.by ? ` · ${n.by}` : ""}
                  </time>
                </li>
              ))}
              <li className="in">
                <p>נכנס{lead.campaign ? ` מ״${lead.campaign}״` : ""}</p>
                <time suppressHydrationWarning>{when(lead.createdAt)}</time>
              </li>
            </ol>
          ) : (
            <p className="tx-muted" style={{ marginTop: 12 }} suppressHydrationWarning>
              נכנס {when(lead.createdAt)}. עוד אין הערות.
            </p>
          )}
        </div>
      </div>

      <div>
        <div className="tx-card">
          <h2>פרטים</h2>
          <div className="tx-grid" style={{ gap: 10 }}>
            <label className="tx-f">
              שם
              <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </label>
            <label className="tx-f">
              מייל
              <input dir="ltr" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            </label>
            <label className="tx-f">
              קמפיין
              <input value={f.campaign} onChange={(e) => setF({ ...f, campaign: e.target.value })} />
            </label>
            <div className="tx-row">
              <label className="tx-f" style={{ flex: 1 }}>
                החזר צפוי (₪)
                <input inputMode="numeric" value={f.refund} onChange={(e) => setF({ ...f, refund: e.target.value })} />
              </label>
              <label className="tx-f" style={{ flex: 1 }}>
                העמלה שלנו (₪)
                <input inputMode="numeric" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} />
              </label>
            </div>
            <label className="tx-f">
              לחזור אליו
              <input type="datetime-local" value={f.nextAt} onChange={(e) => setF({ ...f, nextAt: e.target.value })} />
            </label>
            <div className="tx-row">
              <button type="button" className="tx-btn sm ghost" onClick={() => later(2)}>
                בעוד שעתיים
              </button>
              <button type="button" className="tx-btn sm ghost" onClick={() => later(24)}>
                מחר
              </button>
              <button type="button" className="tx-btn sm ghost" onClick={() => later(72)}>
                בעוד 3 ימים
              </button>
              {f.nextAt && (
                <button type="button" className="tx-btn sm ghost" onClick={() => setF({ ...f, nextAt: "" })}>
                  בלי
                </button>
              )}
            </div>
            <div className="tx-row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="tx-btn em" disabled={!changed || busy} onClick={save}>
                {busy ? "שומרים…" : "שמירה"}
              </button>
            </div>
          </div>
        </div>

        <div className="tx-card">
          <h2>מהמודעה</h2>
          <dl className="tx-kv">
            <dt>סוג</dt>
            <dd>
              <select aria-label="סוג" value={lead.topic} disabled={busy} onChange={(e) => runner(updateTaxLeadAction(lead.id, { topic: e.target.value }))}>
                {(Object.keys(TAX_TOPICS) as TaxTopic[]).map((k) => (
                  <option key={k} value={k}>
                    {TAX_TOPICS[k]}
                  </option>
                ))}
              </select>
            </dd>
            <dt>קמפיין</dt>
            <dd>{lead.campaign || "—"}</dd>
            {lead.ad && (
              <>
                <dt>מודעה</dt>
                <dd>{lead.ad}</dd>
              </>
            )}
            {lead.fields.map(([k, v]) => (
              <span key={k} style={{ display: "contents" }}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </span>
            ))}
          </dl>
        </div>

        <p style={{ marginTop: 16, textAlign: "end" }}>
          <button
            type="button"
            className="tx-btn sm ghost"
            onClick={async () => {
              if (!confirm(`למחוק את ${lead.name}? אי אפשר לבטל.`)) return;
              const r = await runner(deleteTaxLeadAction(lead.id));
              if (r.ok) router.push("/tax/leads");
            }}
          >
            מחיקת הליד
          </button>
        </p>
      </div>
    </div>
  );
}
