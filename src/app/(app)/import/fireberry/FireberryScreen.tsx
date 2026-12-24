"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { checkFireberryAction, fireberryUsersAction, forgetFireberryTokenAction, runFireberryAction, saveFireberryTokenAction } from "@/app/actions/fireberryFuture";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/ui/Overlays";
import type { Plan, Result, Where } from "@/lib/fireberryFuture";

type Person = { id: string; name: string; active: boolean };
type FbUser = { id: string; name: string; active: boolean };

const WHERE: Record<Where, string> = { active: "כבר במערכת", archive: "יוצא מהארכיון", new: "כרטיס חדש", nophone: "בלי טלפון: ידולג" };
const FAILED = "הפעולה לא הושלמה. ייתכן שהחיבור נפל. אפשר לנסות שוב";

function when(v: string | null): string {
  if (!v) return "—";
  return `${v.slice(8, 10)}.${v.slice(5, 7)} ${v.slice(11, 16)}`;
}

export function FireberryScreen({ hasToken, users }: { hasToken: boolean; users: Person[] }) {
  const toast = useToast();
  const [token, setToken] = useState(hasToken);
  const [input, setInput] = useState("");
  const [fbUsers, setFbUsers] = useState<FbUser[] | null>(null);
  const [reps, setReps] = useState<string[]>([]);
  const [withNew, setWithNew] = useState(true);
  const [newDays, setNewDays] = useState(14);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<Result | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    if (!hasToken) return;
    let live = true;
    fireberryUsersAction()
      .then((r) => {
        if (!live) return;
        if (r.ok && r.data) setFbUsers(r.data.users);
        else if (!r.ok) setError(r.error);
      })
      .catch(() => live && setError(FAILED));
    return () => {
      live = false;
    };
  }, [hasToken]);

  async function save() {
    setBusy("token");
    setError("");
    const r = await saveFireberryTokenAction(input).catch(() => null);
    setBusy("");
    if (!r) return setError(FAILED);
    if (!r.ok) return setError(r.error);
    setToken(true);
    setInput("");
    setFbUsers(r.data?.users ?? []);
    toast(r.message ?? "נשמר");
  }

  async function forget() {
    setBusy("token");
    const r = await forgetFireberryTokenAction().catch(() => null);
    setBusy("");
    if (r?.ok) {
      setToken(false);
      setFbUsers(null);
      setPlan(null);
      toast(r.message ?? "נמחק");
    }
  }

  async function check() {
    setBusy("check");
    setError("");
    setDone(null);
    setPlan(null);
    const r = await checkFireberryAction(reps, withNew ? newDays : 0).catch(() => null);
    setBusy("");
    if (!r) return setError(FAILED);
    if (!r.ok || !r.data) return setError(r.ok ? "משהו השתבש" : r.error);
    setPlan(r.data);
    setMap(Object.fromEntries(r.data.people.map((p) => [p.name, p.userId])));
  }

  async function go() {
    if (!plan) return;
    setBusy("run");
    setError("");
    const r = await runFireberryAction(plan.at, map).catch(() => null);
    setBusy("");
    if (!r) return setError(FAILED);
    if (!r.ok || !r.data) return setError(r.ok ? "משהו השתבש" : r.error);
    setDone(r.data);
    setPlan(null);
    toast(r.message ?? "ההעתקה הסתיימה");
  }

  const toggle = (id: string) => setReps((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const missing = plan ? plan.reps.filter((r) => !map[r.name]) : [];
  const nothing = !!plan && plan.totals.archive + plan.totals.new + plan.totals.moves + plan.fresh.tasks + plan.fresh.meetings + plan.fresh.history === 0;
  const shown = plan ? (all ? plan.clients : plan.clients.slice(0, 15)) : [];

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>העתקה מפיירברי: מה שעוד לפנינו</h1>
          <p className="sub">
            מעתיקים מפיירברי, לנציגים שבוחרים, את המשימות הפתוחות ואת הפגישות מהיום והלאה, יחד עם הלקוחות שלהן וכל ההיסטוריה שלהם: הערות, משימות ופגישות קודמות. לקוח שכבר עובד כאן מקבל את זה בכרטיס שלו, לקוח מהארכיון יוצא מהארכיון, ולקוח אחר מקבל כרטיס חדש.
            בפיירברי לא משתנה כלום. אפשר להריץ שוב: מה שכבר הועתק לא נכנס פעמיים.
          </p>
        </div>
      </div>

      <div className="panel">
        <h2>1. החיבור לפיירברי</h2>
        {token ? (
          <p>
            <Icon name="check" /> יש טוקן שמור.{" "}
            <button type="button" className="link" disabled={!!busy} onClick={forget}>
              למחוק אותו
            </button>
          </p>
        ) : (
          <>
            <p className="muted">בפיירברי: הגדרות ← כלים ← ממשקי אינטרנט ומרכזיות. מעתיקים את ״הטוקן שלי״ ומדביקים כאן. הוא נשמר מוצפן, ורק מנהלי מערכת משתמשים בו.</p>
            <div className="row-end" style={{ gap: 8 }}>
              <input type="password" autoComplete="off" value={input} onChange={(e) => setInput(e.target.value)} placeholder="הטוקן מפיירברי" aria-label="הטוקן מפיירברי" style={{ flex: 1 }} />
              <button type="button" className="btn primary" disabled={!input.trim() || !!busy} onClick={save}>
                {busy === "token" ? "בודקים…" : "לשמור ולבדוק"}
              </button>
            </div>
          </>
        )}
      </div>

      {token && (
        <div className="panel" style={{ marginTop: 16 }}>
          <h2>2. של אילו נציגים?</h2>
          {!fbUsers ? (
            <p className="muted">טוענים את המשתמשים מפיירברי…</p>
          ) : (
            <div className="opts" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {fbUsers
                .filter((x) => x.active)
                .map((x) => (
                  <label key={x.id} className="chip-check">
                    <input type="checkbox" checked={reps.includes(x.id)} onChange={() => toggle(x.id)} /> {x.name}
                  </label>
                ))}
            </div>
          )}
          <label className="chip-check" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={withNew} onChange={(e) => setWithNew(e.target.checked)} /> וגם לידים חדשים שנפתחו בפיירברי ב-
            <input
              type="number"
              min={1}
              max={90}
              value={newDays}
              disabled={!withNew}
              onChange={(e) => setNewDays(Math.max(1, Math.min(90, Number(e.target.value) || 1)))}
              style={{ width: 56, margin: "0 4px" }}
              aria-label="כמה ימים אחורה"
            />
            הימים האחרונים, כל אחד לנציג שלו שם
          </label>
          <p className="muted" style={{ marginTop: 10 }}>
            נכנסות משימות פתוחות שהתאריך שלהן מלפני שבועיים והלאה (משימה שאיחרה בכמה ימים היא עדיין עבודה שמחכה), ופגישות מהיום והלאה שהנציג קבע או שהוא הסוכן בהן. משימות פתוחות בלי תאריך נכנסות כהיסטוריה.
          </p>
          <div className="row-end">
            <button type="button" className="btn primary" disabled={!reps.length || !!busy} onClick={check}>
              {busy === "check" ? "קוראים מפיירברי… (עד כמה דקות)" : "לבדוק מה יועתק"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="form-error" role="alert" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}

      {done && (
        <div className="panel" style={{ marginTop: 16 }}>
          <p className="login-ok" role="status">
            ההעתקה הסתיימה: {done.clients} לקוחות ({done.restored} יצאו מהארכיון, {done.created} כרטיסים חדשים), {done.tasks} משימות, {done.meetings} פגישות ו-{done.history} רשומות היסטוריה.
            {done.skipped ? ` ${done.skipped} לקוחות בלי טלפון דולגו.` : ""}
          </p>
          {done.failed.length > 0 && <p className="form-error">לא הועתקו: {done.failed.join(", ")}. אפשר להריץ שוב.</p>}
          <p>
            <Link className="link" href="/tasks">
              למשימות
            </Link>{" "}
            ·{" "}
            <Link className="link" href="/meetings">
              לפגישות
            </Link>
          </p>
        </div>
      )}

      {plan && (
        <>
          <div className="kpis" style={{ marginTop: 16 }}>
            <div className="kpi">
              <span>לקוחות</span>
              <b>{plan.totals.clients}</b>
            </div>
            <div className="kpi">
              <span>משימות</span>
              <b>{plan.totals.tasks}</b>
            </div>
            <div className="kpi">
              <span>פגישות קרובות</span>
              <b>{plan.totals.meetings}</b>
            </div>
            <div className="kpi">
              <span>רשומות היסטוריה</span>
              <b>{plan.totals.history}</b>
            </div>
          </div>
          <div className="grid-2">
            <div className="panel">
              <h2>הלקוחות</h2>
              <ul className="map-list">
                <li>
                  כבר במערכת: <b>{plan.totals.active}</b>
                </li>
                <li>
                  יוצאים מהארכיון: <b>{plan.totals.archive}</b>
                </li>
                <li>
                  כרטיס חדש: <b>{plan.totals.new}</b>
                </li>
                {plan.totals.newLeads > 0 && (
                  <li>
                    מתוכם לידים חדשים מפיירברי: <b>{plan.totals.newLeads}</b>
                  </li>
                )}
                {plan.totals.moves > 0 && (
                  <li>
                    עוברים לנציג אחר כאן, לפי פיירברי: <b>{plan.totals.moves}</b>
                  </li>
                )}
                {plan.totals.nophone > 0 && (
                  <li>
                    בלי טלפון (ידולגו): <b>{plan.totals.nophone}</b>
                  </li>
                )}
              </ul>
              {plan.totals.copied > 0 && <p className="muted">{plan.totals.copied} רשומות כבר הועתקו בפעם קודמת, ולא ייכנסו שוב.</p>}
              {plan.totals.loose > 0 && <p className="muted">{plan.totals.loose} משימות או פגישות לא שייכות ללקוח בפיירברי, ולא יועתקו.</p>}
              <h2 style={{ marginTop: 18 }}>לפי נציג</h2>
              <ul className="map-list">
                {plan.reps.map((r) => (
                  <li key={r.fbId}>
                    {r.name}: <b>{r.tasks}</b> משימות, <b>{r.meetings}</b> פגישות, <b>{r.clients}</b> לקוחות
                  </li>
                ))}
              </ul>
            </div>
            <div className="panel">
              <h2>מי זה כאן?</h2>
              <p className="muted">כל שם מפיירברי, ומי הוא במערכת. משימה הולכת למי שמופיע כאן.</p>
              <table className="data map-table">
                <tbody>
                  {plan.people.map((p) => (
                    <tr key={p.name}>
                      <td>{p.name}</td>
                      <td>
                        <select value={map[p.name] ?? ""} onChange={(e) => setMap((m) => ({ ...m, [p.name]: e.target.value }))} aria-label={`משתמש עבור ${p.name}`}>
                          <option value="">לא לשייך</option>
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                              {u.active ? "" : " (מושבת)"}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="panel" style={{ marginTop: 16 }}>
            <h2>הלקוחות, לפי מה שקרוב</h2>
            <table className="data">
              <thead>
                <tr>
                  <th>לקוח</th>
                  <th>נציג</th>
                  <th>הדבר הבא</th>
                  <th>משימות</th>
                  <th>פגישות</th>
                  <th>היסטוריה</th>
                  <th>מה יקרה</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.id}>
                    <td>{c.leadId ? <Link className="link" href={`/leads/${c.leadId}`}>{c.name}</Link> : c.name}</td>
                    <td>{c.moveFrom ? `${c.moveFrom} ← ${c.owner}` : c.owner}</td>
                    <td>{when(c.first)}</td>
                    <td>{c.tasks}</td>
                    <td>{c.meetings}</td>
                    <td>{c.history}</td>
                    <td>
                      {c.where === "active" && !c.fresh.tasks && !c.fresh.meetings && !c.fresh.history && !c.moveFrom ? "כבר הועתק" : c.where === "active" && c.moveFrom ? "עובר נציג" : WHERE[c.where]}
                      {c.isNew ? " · ליד חדש" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {plan.clients.length > 15 && (
              <button type="button" className="link" style={{ marginTop: 10 }} onClick={() => setAll(!all)}>
                {all ? "להציג פחות" : `להציג את כולם (עוד ${plan.clients.length - 15})`}
              </button>
            )}
          </div>
          <div className="panel" style={{ marginTop: 16 }}>
            {missing.length > 0 && <p className="form-error">צריך לבחור מי זה כאן: {missing.map((m) => m.name).join(", ")}</p>}
            <p>
              {nothing
                ? "הכול כבר הועתק. אין מה להוסיף עכשיו."
                : `ייכנסו ${plan.fresh.tasks} משימות, ${plan.fresh.meetings} פגישות ו-${plan.fresh.history} רשומות היסטוריה, ל-${plan.totals.clients - plan.totals.nophone} לקוחות${plan.totals.moves ? `, ו-${plan.totals.moves} לקוחות יעברו לנציג שלהם בפיירברי` : ""}. ללקוחות לא יוצאות הודעות. הכול נרשם ביומן הפעולות.`}
            </p>
            <div className="row-end">
              <button type="button" className="btn primary" disabled={!!busy || missing.length > 0 || nothing} onClick={go}>
                {busy === "run" ? "מעתיקים…" : "להעתיק עכשיו"}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
