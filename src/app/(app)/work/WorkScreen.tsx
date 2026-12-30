"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { firstName, nOf, StatusPill } from "@/components/crm/bits";
import { fD, relTime } from "@/lib/crm/dates";
import { useLeadSheets, type SheetLead } from "@/components/crm/Sheets";
import type { QueueRow } from "@/lib/crm/views";

export function WorkScreen({ rows }: { rows: QueueRow[] }) {
  const sheets = useLeadSheets();
  // the order is fixed when the queue starts, so handled leads don't jump around while data refreshes
  const snapshot = useRef<Map<string, QueueRow>>(new Map(rows.map((r) => [r.leadId, r])));
  const [ids] = useState<string[]>(() => rows.map((r) => r.leadId));
  const [i, setI] = useState(0);
  const [handled, setHandled] = useState(0);
  const live = useMemo(() => new Map(rows.map((r) => [r.leadId, r])), [rows]);
  for (const r of rows) if (!snapshot.current.has(r.leadId)) snapshot.current.set(r.leadId, r);

  const n = ids.length;
  const current = i < n ? (live.get(ids[i]) ?? snapshot.current.get(ids[i])) : undefined;
  const next = () => {
    setI((x) => x + 1);
    window.scrollTo(0, 0);
  };
  const doneOne = () => {
    setHandled((h) => h + 1);
    next();
  };

  if (!n)
    return (
      <section className="work">
        <div className="page-head">
          <div>
            <h1>תור שיחות</h1>
            <p className="sub">המערכת מסדרת לך את הלקוחות לפי מה שהכי דחוף. מטפלים בלקוח אחד בכל פעם.</p>
          </div>
        </div>
        <div className="wcard wdone">
          <p className="big">0</p>
          <h2>אין לקוחות שמחכים לך עכשיו</h2>
          <p className="sub" style={{ justifyContent: "center" }}>
            כשייכנס לקוח חדש או שיגיע זמן לחזור למישהו, הוא יופיע כאן.
          </p>
        </div>
      </section>
    );

  if (!current)
    return (
      <section className="work">
        <div className="wcard wdone">
          <p className="big">{handled}</p>
          <h2>סיימת את התור. כל הכבוד!</h2>
          <p className="sub" style={{ justifyContent: "center" }}>
            {nOf(handled, "לקוח אחד טופל", "לקוחות טופלו")}.
          </p>
          <div className="wacts">
            <Link className="bigbtn light" href="/dashboard">
              <Icon name="home" />
              חזרה למסך הראשי
            </Link>
          </div>
        </div>
      </section>
    );

  const lead: SheetLead = { id: current.leadId, name: current.name, phoneRaw: current.phoneRaw, projectName: current.projectName };
  const fn = firstName(current.name);
  return (
    <section className="work">
      <div className="work-top">
        <b>
          לקוח {i + 1} מתוך {n}
        </b>
        <Link className="link" href="/dashboard">
          יציאה מהתור
        </Link>
      </div>
      <div className="prog" role="progressbar" aria-label="התקדמות בתור" aria-valuemin={0} aria-valuemax={n} aria-valuenow={i}>
        <i style={{ width: `${Math.round((i / n) * 100)}%` }} />
      </div>
      <div className="work-grid">
        <div className="wcard">
          <div className="wcard-head">
            <span className={"why" + (current.meetingId ? " meet" : current.late ? " late" : "")}>{current.why}</span>
          </div>
          <h1 className="wname">{current.name}</h1>
          <a className="wphone ltr" href={`tel:${current.phoneRaw}`}>
            {current.phone}
          </a>
          <dl className="wfacts">
            <div>
              <dt>סטטוס</dt>
              <dd>
                <StatusPill status={current.status} sub={current.sub} conf={current.conf} />
              </dd>
            </div>
            {current.projectName && (
              <div>
                <dt>פרויקט</dt>
                <dd>{current.projectName}</dd>
              </div>
            )}
            {current.source && (
              <div>
                <dt>מקור</dt>
                <dd>{current.source}</dd>
              </div>
            )}
            {current.createdAt && (
              <div>
                <dt>נכנס</dt>
                <dd suppressHydrationWarning>{fD(new Date(current.createdAt))}</dd>
              </div>
            )}
            {current.attempts > 0 && (
              <div>
                <dt>ניסיונות</dt>
                <dd className="att-n">{current.attempts >= 3 ? `${current.attempts} בלי מענה` : `${current.attempts} מתוך 3 בלי מענה`}</dd>
              </div>
            )}
          </dl>
          <div className="wacts">
            <a className="bigbtn call" href={`tel:${current.phoneRaw}`} onClick={() => sheets.afterCall(lead, { meetingId: current.meetingId, onDone: doneOne })}>
              <Icon name="phone" />
              להתקשר ל{fn}
            </a>
            <button type="button" className="bigbtn wa" onClick={() => sheets.wa(lead)}>
              <Icon name="wa" />
              לשלוח וואטסאפ
            </button>
          </div>
          <div className="wrecent">
            <h2>מה היה עד עכשיו</h2>
            {current.recent?.length ? (
              <ul>
                {current.recent.map((e, k) => (
                  <li key={k} className={"wr-" + e.kind}>
                    <Icon name={e.kind === "wa" ? "wa" : e.kind === "miss" ? "phone-x" : e.kind === "call" ? "phone" : e.kind === "meeting" ? "cal" : "note"} />
                    <div>
                      <p>{e.text}</p>
                      <small suppressHydrationWarning>
                        {relTime(new Date(e.at))}
                        {e.by ? `, ${e.by}` : ""}
                      </small>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">עוד לא דיברו עם הלקוח הזה.</p>
            )}
          </div>
          <div className="work-foot">
            <button type="button" onClick={next}>
              דילוג ללקוח הבא
            </button>
            <Link href={`/leads/${current.leadId}`}>כרטיס הלקוח המלא</Link>
          </div>
        </div>
        <aside className="panel sec wnext" aria-label="הבאים בתור">
          <div className="panel-head">
            <h2 className="h-sm">הבאים בתור</h2>
            <small className="muted">{n - i - 1 > 0 ? `עוד ${n - i - 1}` : "אחרון בתור"}</small>
          </div>
          {ids.slice(i + 1, i + 8).map((id, k) => {
            const r = live.get(id) ?? snapshot.current.get(id);
            if (!r) return null;
            return (
              <button key={id} type="button" className="wn-item" onClick={() => setI(i + 1 + k)}>
                <b>{r.name}</b>
                <small className={r.meetingId ? "meet" : r.late ? "late" : ""}>{r.why}</small>
              </button>
            );
          })}
          {n - i - 1 <= 0 && <p className="muted">זה הלקוח האחרון בתור.</p>}
        </aside>
      </div>
    </section>
  );
}
