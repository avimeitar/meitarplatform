"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  confirmBroadcastAction,
  deleteBroadcastAction,
  findBroadcastLeadsAction,
  saveBroadcastAction,
  testBroadcastAction,
  unconfirmBroadcastAction,
  type PlanView,
} from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { MultiPick } from "@/components/ui/MultiPick";
import { useToast } from "@/components/ui/Overlays";
import { fieldsOf, isLeadField, leadField, type FieldFill, type Fill, type TplButton } from "@/lib/whatsapp/templates";
import { PhonePreview } from "../../Phone";
import { CatChip, fmt, TplStatus, whenText } from "../../ui";

export type Opt = [string, string];
export type BTemplate = { id: string; title: string; category: string; status: string; body: string; headerKind: string; header: string | null; footer: string | null; buttons: TplButton[] };
export type BuilderDraft = {
  id: string;
  name: string;
  mode: "filter" | "ids";
  filter: Record<string, string>;
  ids: string[];
  names: Record<string, { name: string; phone: string }>;
  skipRecent: boolean;
  templateId: string | null;
  fill: Fill;
  sendAt: string | null;
};
export type BuilderOptions = {
  projects: Opt[];
  sources: Opt[];
  statuses: Opt[];
  owners: Opt[] | null;
  when: Opt[];
  act: Opt[];
  bc: Opt[];
  bcr: Opt[];
  /** Filters from the clients list that this screen has no control for, in words; and their keys, to clear them. */
  extras: string[];
  extraKeys: string[];
};
type Patch = { name?: string; templateId?: string | null; audience?: unknown; skipRecent?: boolean; fill?: Fill; sendAt?: string | null };

const split = (v: string | undefined) => (v ? v.split(",").filter(Boolean) : []);
const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clients = (n: number) => (n === 1 ? "לקוח אחד" : `${fmt(n)} לקוחות`);
const toClients = (n: number) => (n === 1 ? "ללקוח אחד" : `ל-${fmt(n)} לקוחות`);
/** What a client is missing, for a field of the system's. */
const MISSING: Record<string, string> = { לקוח: "שם פרטי", "מנהל הלקוח": "מנהל לקוח", פרויקט: "פרויקט", יום: "פגישה קרובה", שעה: "פגישה קרובה" };
const TEMPLATE_PROBLEMS = ["צריך לבחור תבנית", "אפשר לשלוח רק תבנית ש-Meta אישרה"];

function Sel({ label, value, options, onChange }: { label: string; value: string | undefined; options: Opt[]; onChange: (v: string) => void }) {
  return (
    <label className="fsel">
      <span>{label}</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function Check({ kind, children }: { kind: "ok" | "warn" | "bad"; children: ReactNode }) {
  return (
    <li className={kind === "ok" ? "" : kind}>
      <Icon name={kind === "ok" ? "cc" : "alert"} />
      <span>{children}</span>
    </li>
  );
}

export function Builder({
  draft: d,
  plan: firstPlan,
  templates,
  pending,
  options: o,
  hours,
  gapDays,
  myPhone,
  canTemplates,
  connected,
}: {
  draft: BuilderDraft;
  plan: PlanView;
  templates: BTemplate[];
  pending: number;
  options: BuilderOptions;
  hours: string;
  gapDays: number;
  myPhone: string;
  canTemplates: boolean;
  connected: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(d.name);
  const [mode, setMode] = useState(d.mode);
  const [filter, setFilter] = useState(d.filter);
  const [ids, setIds] = useState(d.ids);
  const [names, setNames] = useState(d.names);
  const [skipRecent, setSkipRecent] = useState(d.skipRecent);
  const [templateId, setTemplateId] = useState(d.templateId);
  const [fill, setFill] = useState<Fill>(d.fill);
  const [when, setWhen] = useState<"now" | "at">(d.sendAt ? "at" : "now");
  const [date, setDate] = useState(d.sendAt ? isoDay(new Date(d.sendAt)) : "");
  const [time, setTime] = useState(d.sendAt ? `${pad(new Date(d.sendAt).getHours())}:${pad(new Date(d.sendAt).getMinutes())}` : "10:00");
  const [plan, setPlan] = useState(firstPlan);
  const [saved, setSaved] = useState<"saved" | "saving" | "error">("saved");
  const [sample, setSample] = useState(0);
  const [testPhone, setTestPhone] = useState(myPhone);
  const [busy, setBusy] = useState<"" | "confirm" | "test" | "delete" | "undo">("");
  const [done, setDone] = useState<{ count: number; until: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; name: string; phone: string; note: string }[]>([]);

  // saving: changes wait a moment and go together, one save at a time, the last answer wins
  const pendingPatch = useRef<Patch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const seq = useRef(0);

  function flush(): Promise<boolean> {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const patch = pendingPatch.current;
    pendingPatch.current = {};
    if (Object.keys(patch).length) {
      const n = ++seq.current;
      chain.current = chain.current.then(async () => {
        const r = await saveBroadcastAction(d.id, patch);
        if (!r.ok) {
          // kept, to try again with the next change or on confirming
          pendingPatch.current = { ...patch, ...pendingPatch.current };
          setSaved("error");
          toast(r.error, { error: true });
          return false;
        }
        if (n === seq.current && r.data) {
          setPlan(r.data);
          setSaved("saved");
        }
        return true;
      });
    }
    return chain.current;
  }
  function save(patch: Patch, wait = 300) {
    pendingPatch.current = { ...pendingPatch.current, ...patch };
    setSaved("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), wait);
  }
  // leaving the screen with a change still waiting: it is saved
  useEffect(
    () => () => {
      if (timer.current) void flush();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // the search for clients to add by hand
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(async () => {
      const r = await findBroadcastLeadsAction(term);
      if (live && r.ok) setFound(r.data ?? []);
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  // after confirming: a few seconds to change one's mind, then the report
  useEffect(() => {
    if (!done) return;
    let opened = false;
    const tick = () => {
      const s = Math.ceil((done.until - Date.now()) / 1000);
      setLeft(Math.max(0, s));
      if (s <= 0 && !opened) {
        opened = true;
        window.scrollTo(0, 0);
        router.refresh();
      }
    };
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [done, router]);

  const t = templates.find((x) => x.id === templateId) ?? null;
  const marketing = t?.category === "MARKETING";
  const fields = t ? fieldsOf(t.body) : [];
  const reach = Math.max(0, plan.send - plan.skip);
  const startAt = new Date(plan.startAt);
  const later = startAt.getTime() > Date.now() + 60_000;
  const s = plan.samples.length ? plan.samples[sample % plan.samples.length] : null;
  const extraOn = o.extras.length > 0 && o.extraKeys.some((k) => filter[k]);

  function audienceOf(m: "filter" | "ids", f: Record<string, string>, list: string[]) {
    return m === "filter" ? { mode: "filter", filter: f } : { mode: "ids", ids: list };
  }
  function setF(k: string, v: string) {
    const next = { ...filter };
    if (v) next[k] = v;
    else delete next[k];
    if (k === "when" && v !== "custom") {
      delete next.from;
      delete next.to;
    }
    if (k === "bc" && v === "none") delete next.bcr;
    setFilter(next);
    save({ audience: audienceOf("filter", next, ids) });
  }
  function clearExtras() {
    const next = { ...filter };
    for (const k of o.extraKeys) delete next[k];
    setFilter(next);
    save({ audience: audienceOf("filter", next, ids) });
  }
  function pickMode(m: "filter" | "ids") {
    if (m === mode) return;
    setMode(m);
    save({ audience: audienceOf(m, filter, ids) }, 0);
  }
  function addLead(r: { id: string; name: string; phone: string }) {
    if (ids.includes(r.id)) return;
    const next = [...ids, r.id];
    setIds(next);
    setNames({ ...names, [r.id]: { name: r.name, phone: r.phone } });
    setQ("");
    setFound([]);
    save({ audience: audienceOf("ids", filter, next) }, 0);
  }
  function removeLead(id: string) {
    const next = ids.filter((x) => x !== id);
    setIds(next);
    save({ audience: audienceOf("ids", filter, next) }, 0);
  }
  function setField(f: string, patch: Partial<FieldFill>) {
    const cur: FieldFill = fill[f] ?? { from: isLeadField(f) ? "lead" : "fixed" };
    const next = { ...fill, [f]: { ...cur, ...patch } };
    setFill(next);
    save({ fill: next }, 600);
  }
  function sendAtOf(day: string, hm: string): string | null {
    const at = new Date(`${day}T${hm}:00`);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
  }
  function pickWhen(w: "now" | "at") {
    setWhen(w);
    if (w === "now") return save({ sendAt: null }, 0);
    let day = date;
    if (!day) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      day = isoDay(tomorrow);
      setDate(day);
    }
    const at = sendAtOf(day, time);
    if (at) save({ sendAt: at }, 0);
  }

  async function confirm() {
    setBusy("confirm");
    if (!(await flush())) return setBusy("");
    const r = await confirmBroadcastAction(d.id);
    setBusy("");
    if (!r.ok || !r.data) {
      if (!r.ok) toast(r.error, { error: true });
      return;
    }
    setDone({ count: r.data.count, until: Date.now() + r.data.cancelMs });
  }
  async function undo() {
    setBusy("undo");
    const r = await unconfirmBroadcastAction(d.id);
    setBusy("");
    if (r.ok) {
      setDone(null);
      toast("האישור בוטל. הדיוור נשאר טיוטה, ושום הודעה לא יצאה");
    } else toast(r.error, { error: true });
  }
  async function test() {
    setBusy("test");
    if (!(await flush())) return setBusy("");
    const r = await testBroadcastAction(d.id, testPhone);
    setBusy("");
    toast(r.ok ? (r.message ?? "נשלח") : r.error, { error: !r.ok });
  }
  async function remove() {
    if (!window.confirm("למחוק את טיוטת הדיוור?")) return;
    setBusy("delete");
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pendingPatch.current = {};
    const r = await deleteBroadcastAction(d.id);
    if (r.ok) router.push("/whatsapp/broadcasts");
    else {
      setBusy("");
      toast(r.error, { error: true });
    }
  }

  const ownValue = (k: string) => {
    const how = fill[k];
    if (!isLeadField(k) || how?.from === "fixed") return how?.value?.trim() || null;
    if (s) return s.values[k] ?? (s.missing.includes(k) ? null : (leadField(k)?.example ?? null));
    return leadField(k)?.example ?? null;
  };
  const problems = plan.problems.filter((p) => !TEMPLATE_PROBLEMS.includes(p));
  const blocked = !connected || plan.problems.length > 0 || reach === 0 || plan.over || saved === "saving" || !!busy;
  const confirmLabel = later ? `אישור ותזמון ${toClients(reach)}` : `אישור ושליחה ${toClients(reach)}`;

  return (
    <section className="wa-page">
      <Link className="back" href="/whatsapp/broadcasts">
        <Icon name="back" />
        לכל הדיוורים
      </Link>
      <div className="page-head">
        <h1>דיוור חדש</h1>
        <div className="head-actions">
          <span className={"wa-st" + (saved === "error" ? " bad" : "")} role="status">
            {saved === "saving" ? "שומר…" : saved === "error" ? "השינוי האחרון לא נשמר" : "טיוטה · נשמרה"}
          </span>
          <button type="button" className="btn ghost" onClick={remove} disabled={!!busy || !!done}>
            מחיקת הטיוטה
          </button>
        </div>
      </div>
      <div className="bc-steps">
      <fieldset className="bc-fs" disabled={!!done}>
        <label className="fld bc-title">
          <span>שם הדיוור (רק לשימוש פנימי)</span>
          <input
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              save({ name: e.target.value }, 700);
            }}
          />
        </label>

        <div className="panel bc-sec">
          <header>
            <span className="bc-num">1</span>
            <h2>למי לשלוח?</h2>
            <div className="mseg" role="group" aria-label="איך בוחרים את הלקוחות">
              <button type="button" className={mode === "filter" ? "on" : ""} aria-pressed={mode === "filter"} onClick={() => pickMode("filter")}>
                לפי סינון
              </button>
              <button type="button" className={mode === "ids" ? "on" : ""} aria-pressed={mode === "ids"} onClick={() => pickMode("ids")}>
                בחירה ידנית
              </button>
            </div>
          </header>
          {mode === "filter" ? (
            <>
              <div className="bc-crit">
                <MultiPick label="פרויקט" options={o.projects} value={split(filter.project)} placeholder="כל הפרויקטים" onChange={(v) => setF("project", v.join(","))} />
                <MultiPick label="מקור הגעה" options={o.sources} value={split(filter.source)} placeholder="כל המקורות" onChange={(v) => setF("source", v.join(","))} />
                <MultiPick label="סטטוס" options={o.statuses} value={split(filter.status)} placeholder="כל הסטטוסים" onChange={(v) => setF("status", v.join(","))} />
                {o.owners && <MultiPick label="מנהל לקוח" options={o.owners} value={split(filter.owner)} placeholder="כל הצוות" onChange={(v) => setF("owner", v.join(","))} />}
                <Sel label="נכנסו" value={filter.when ?? (filter.from || filter.to ? "custom" : "")} options={[["", "בכל זמן"], ...o.when]} onChange={(v) => setF("when", v)} />
                {(filter.when === "custom" || (!filter.when && (filter.from || filter.to))) && (
                  <>
                    <label className="fsel">
                      <span>מתאריך</span>
                      <input type="date" value={filter.from ?? ""} onChange={(e) => setF("from", e.target.value)} />
                    </label>
                    <label className="fsel">
                      <span>עד תאריך</span>
                      <input type="date" value={filter.to ?? ""} onChange={(e) => setF("to", e.target.value)} />
                    </label>
                  </>
                )}
                <Sel label="פעילות אחרונה" value={filter.act} options={[["", "בכל זמן"], ...o.act]} onChange={(v) => setF("act", v)} />
                <Sel label="דיוור קודם" value={filter.bc} options={[["", "בלי קשר לדיוורים קודמים"], ...o.bc]} onChange={(v) => setF("bc", v)} />
                {filter.bc !== "none" && (
                  <Sel label={filter.bc && filter.bc !== "any" ? "מה קרה בדיוור הזה" : "מה קרה בדיוור קודם"} value={filter.bcr} options={[["", "הכול"], ...o.bcr]} onChange={(v) => setF("bcr", v)} />
                )}
              </div>
              {extraOn && (
                <p className="note-line bc-extra">
                  <span>ועוד סינון מרשימת הלקוחות: {o.extras.join(" · ")}</span>
                  <button type="button" className="link" onClick={clearExtras}>
                    ניקוי
                  </button>
                </p>
              )}
            </>
          ) : (
            <div className="bc-manual">
              <div className="bc-find">
                <label className="vsearch">
                  <Icon name="search" />
                  <span className="sr">הוספת לקוח</span>
                  <input
                    type="search"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      if (e.target.value.trim().length < 2) setFound([]);
                    }}
                    placeholder="הוספת לקוח לפי שם או טלפון"
                    autoComplete="off"
                  />
                </label>
                {q.trim().length >= 2 && found.length > 0 && (
                  <ul className="bc-found">
                    {found.map((r) => (
                      <li key={r.id}>
                        <button type="button" onClick={() => addLead(r)} disabled={ids.includes(r.id)}>
                          <b>{r.name}</b>
                          <span className="ltr">{r.phone}</span>
                          <small>{ids.includes(r.id) ? "כבר נבחר" : r.note}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {ids.length ? (
                <ul className="bc-chosen">
                  {ids.slice(0, 200).map((id) => (
                    <li key={id}>
                      <span className="bc-chosen-name">{names[id]?.name ?? "לקוח"}</span>
                      <span className="ltr">{names[id]?.phone ?? ""}</span>
                      <button type="button" className="ib" aria-label={`הסרת ${names[id]?.name ?? "הלקוח"}`} onClick={() => removeLead(id)}>
                        <Icon name="x" />
                      </button>
                    </li>
                  ))}
                  {ids.length > 200 && <li className="muted">ועוד {clients(ids.length - 200)}</li>}
                </ul>
              ) : (
                <p className="muted bc-small">עוד לא נבחרו לקוחות. מחפשים כאן לפי שם או טלפון, או מסמנים לקוחות ברשימת הלקוחות ובוחרים ״שליחת וואטסאפ״.</p>
              )}
            </div>
          )}
          <div className="bc-count">
            <div className="bc-big">
              <b>{plan.over ? "10,000+" : fmt(plan.total)}</b>
              <span>{mode === "filter" ? "לקוחות מתאימים לסינון" : "לקוחות נבחרו"}</span>
            </div>
            {mode === "filter" && (
              <a className="btn sm" href={`/leads?${new URLSearchParams(filter)}`} target="_blank" rel="noreferrer">
                <Icon name="list" />
                הצגה ברשימת הלקוחות
              </a>
            )}
          </div>
          {plan.over ? (
            <p className="warn-line">אפשר לשלוח עד 10,000 לקוחות בדיוור אחד. כדאי לצמצם את הסינון, או לחלק לכמה דיוורים.</p>
          ) : (
            <ul className="bc-excl">
              <li>
                <Icon name="lock" />
                <span>
                  ביקשו הסרה מדיוורים
                  <small>לא מקבלים דיוורים עד שההסרה תבוטל בכרטיס הלקוח</small>
                </span>
                <b className="n">{plan.excluded.optout ? `−${fmt(plan.excluded.optout)}` : "0"}</b>
              </li>
              {marketing && (
                <li>
                  <Icon name="lock" />
                  <span>
                    אין אישור דיוור
                    <small>תבנית שיווקית נשלחת רק למי שאישר לקבל דיוור</small>
                  </span>
                  <b className="n">{plan.excluded.consent ? `−${fmt(plan.excluded.consent)}` : "0"}</b>
                </li>
              )}
              <li>
                <Icon name="lock" />
                <span>
                  מספר לא תקין או לא רשום בוואטסאפ
                  <small>טלפון קווי, או מספר ש-Meta כבר דיווחה שאינו בוואטסאפ</small>
                </span>
                <b className="n">{plan.excluded.bad ? `−${fmt(plan.excluded.bad)}` : "0"}</b>
              </li>
              {gapDays > 0 && (
                <li>
                  <input
                    type="checkbox"
                    checked={skipRecent}
                    aria-label={`לא לשלוח למי שקיבל דיוור ב-${gapDays} הימים האחרונים`}
                    onChange={(e) => {
                      setSkipRecent(e.target.checked);
                      save({ skipRecent: e.target.checked }, 0);
                    }}
                  />
                  <span>
                    {gapDays === 1 ? "קיבלו דיוור ביום האחרון" : `קיבלו דיוור ב-${gapDays} הימים האחרונים`}
                    <small>כדי לא להציף. אפשר לבטל את הסימון</small>
                  </span>
                  <b className="n">{skipRecent && plan.excluded.recent ? `−${fmt(plan.excluded.recent)}` : "0"}</b>
                </li>
              )}
              {plan.skip > 0 && (
                <li>
                  <Icon name="alert" />
                  <span>
                    חסר ערך לשדה בהודעה
                    <small>הפירוט בשלב 4</small>
                  </span>
                  <b className="n">−{fmt(plan.skip)}</b>
                </li>
              )}
              <li className="total">
                <span>
                  <b>יקבלו את ההודעה</b>
                </span>
                <b className="n">{fmt(reach)}</b>
              </li>
            </ul>
          )}
        </div>

        <div className="panel bc-sec">
          <header>
            <span className="bc-num">2</span>
            <h2>איזו הודעה?</h2>
            {canTemplates && (
              <Link className="btn sm" href="/whatsapp/templates/new">
                <Icon name="plus" />
                תבנית חדשה
              </Link>
            )}
          </header>
          {templates.length ? (
            <div className="bc-two">
              <div>
                <div className="bc-tpls" role="radiogroup" aria-label="תבנית">
                  {templates.map((x) => (
                    <button
                      key={x.id}
                      type="button"
                      role="radio"
                      aria-checked={x.id === templateId}
                      className={"wa-tplopt" + (x.id === templateId ? " on" : "")}
                      onClick={() => {
                        if (x.id === templateId) return;
                        setTemplateId(x.id);
                        setSample(0);
                        // still the default name: the template's is clearer in the list of broadcasts
                        const named = !name.trim() || name.trim() === "דיוור חדש" || templates.some((y) => y.title === name.trim());
                        if (named) setName(x.title);
                        save({ templateId: x.id, ...(named ? { name: x.title } : {}) }, 0);
                      }}
                    >
                      <b>
                        {x.title} <CatChip category={x.category} />
                      </b>
                      <small>{x.body.length > 90 ? x.body.slice(0, 90).trim() + "…" : x.body}</small>
                      {x.status !== "APPROVED" && <TplStatus status={x.status} />}
                    </button>
                  ))}
                </div>
                <p className="muted bc-small">
                  מופיעות כאן רק תבניות ש-Meta אישרה.{pending ? ` ${pending === 1 ? "תבנית אחת ממתינה" : `${pending} תבניות ממתינות`} לאישור.` : ""}
                </p>
                {t && fields.length > 0 && (
                  <>
                    <h3 className="bc-h3">מה ייכנס בשדות</h3>
                    <table className="bc-map">
                      <thead>
                        <tr>
                          <th>שדה</th>
                          <th>מה יופיע</th>
                          <th>אם אין ללקוח</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fields.map((f) => {
                          const lf = leadField(f);
                          const how = fill[f];
                          const fixed = !lf || how?.from === "fixed";
                          return (
                            <tr key={f}>
                              <td>
                                <span className="wa-field">{f}</span>
                              </td>
                              <td>
                                {f === "נציג" ? (
                                  "השם הפרטי של מי שמאשר את הדיוור"
                                ) : lf ? (
                                  <div className="bc-pair">
                                    <select aria-label={`מאיפה ${f}`} value={fixed ? "fixed" : "lead"} onChange={(e) => setField(f, { from: e.target.value === "fixed" ? "fixed" : "lead" })}>
                                      <option value="lead">{lf.label.replace("של הלקוח", "של כל לקוח")}</option>
                                      <option value="fixed">אותו טקסט לכולם</option>
                                    </select>
                                    {fixed && <input value={how?.value ?? ""} aria-label={f} onChange={(e) => setField(f, { value: e.target.value })} placeholder="מה יופיע אצל כולם" />}
                                  </div>
                                ) : (
                                  <input value={how?.value ?? ""} aria-label={f} onChange={(e) => setField(f, { from: "fixed", value: e.target.value })} placeholder="מה יופיע אצל כולם" />
                                )}
                              </td>
                              <td>
                                {f === "נציג" || fixed ? (
                                  <span className="wa-dim">—</span>
                                ) : (
                                  <input value={how?.fallback ?? lf?.fallback ?? ""} aria-label={`מה יופיע כשאין ${MISSING[f] ?? f}`} onChange={(e) => setField(f, { fallback: e.target.value })} placeholder="ריק: לא יישלח" />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
              <div>
                {t ? (
                  <>
                    <PhonePreview t={t} value={ownValue} />
                    <p className="wa-phone-cap">
                      {s ? (
                        <>
                          תצוגה לדוגמה: {s.name}
                          {plan.samples.length > 1 && (
                            <>
                              {" · "}
                              <button type="button" className="link" onClick={() => setSample((i) => i + 1)}>
                                לקוח אחר
                              </button>
                            </>
                          )}
                        </>
                      ) : (
                        "תצוגה לדוגמה"
                      )}
                    </p>
                  </>
                ) : (
                  <div className="bc-nopick">בוחרים תבנית, והיא תופיע כאן כמו בטלפון של הלקוח</div>
                )}
              </div>
            </div>
          ) : (
            <div className="wa-none">
              <p className="muted">
                אין עדיין תבנית ש-Meta אישרה.{" "}
                {pending ? `${pending === 1 ? "תבנית אחת ממתינה" : `${pending} תבניות ממתינות`} לאישור, בדרך כלל תוך כמה דקות.` : "קודם יוצרים תבנית ושולחים אותה לאישור Meta."}
              </p>
              {canTemplates && (
                <Link className="btn" href="/whatsapp/templates/new">
                  <Icon name="plus" />
                  תבנית חדשה
                </Link>
              )}
            </div>
          )}
        </div>

        <div className="panel bc-sec">
          <header>
            <span className="bc-num">3</span>
            <h2>מתי לשלוח?</h2>
          </header>
          <div className="chips" role="radiogroup" aria-label="מתי לשלוח">
            <button type="button" role="radio" aria-checked={when === "now"} className={when === "now" ? "on" : ""} onClick={() => pickWhen("now")}>
              עכשיו
            </button>
            <button type="button" role="radio" aria-checked={when === "at"} className={when === "at" ? "on" : ""} onClick={() => pickWhen("at")}>
              בתאריך ושעה
            </button>
          </div>
          {when === "at" && (
            <div className="frow bc-when">
              <label className="fld">
                <span>תאריך</span>
                <input
                  type="date"
                  value={date}
                  min={isoDay(new Date())}
                  onChange={(e) => {
                    setDate(e.target.value);
                    const at = sendAtOf(e.target.value, time);
                    if (at) save({ sendAt: at }, 400);
                  }}
                />
              </label>
              <label className="fld">
                <span>שעה</span>
                <input
                  type="time"
                  value={time}
                  step={300}
                  onChange={(e) => {
                    setTime(e.target.value);
                    const at = sendAtOf(date, e.target.value);
                    if (at) save({ sendAt: at }, 400);
                  }}
                />
              </label>
            </div>
          )}
          <p className="note-line">
            דיוורים יוצאים רק {hours}.
            {later && (when === "now" ? ` עכשיו מחוץ לשעות האלה, ולכן הדיוור יתחיל לצאת ${whenText(startAt)}.` : startAt.getTime() - new Date(`${date}T${time}:00`).getTime() > 60_000 ? ` השעה שנבחרה מחוץ לשעות האלה, ולכן הדיוור יתחיל לצאת ${whenText(startAt)}.` : "")}
            {reach > 0 && (reach <= plan.room ? ` ${reach === 1 ? "ההודעה תצא" : `כל ${fmt(reach)} ההודעות ייצאו`} תוך כמה דקות.` : ` היום אפשר לשלוח עוד ${fmt(plan.room)}. השאר ייצאו כשהמכסה היומית תתפנה, וכך גם מה שלא יספיק לצאת עד סוף שעות השליחה.`)}
          </p>
        </div>

        <div className="panel bc-sec">
          <header>
            <span className="bc-num">4</span>
            <h2>בדיקה ואישור</h2>
          </header>
          <ul className="bc-checks">
            {t ? (
              t.status === "APPROVED" ? (
                <Check kind="ok">התבנית ״{t.title}״ מאושרת ב-Meta</Check>
              ) : (
                <Check kind="bad">התבנית ״{t.title}״ לא מאושרת כרגע ב-Meta, ולכן אי אפשר לשלוח אותה</Check>
              )
            ) : (
              <Check kind="bad">צריך לבחור תבנית</Check>
            )}
            {t &&
              reach > 0 &&
              (marketing ? (
                <Check kind="ok">{reach === 1 ? "הנמען אישר לקבל דיוור ולא ביקש הסרה" : `כל ${fmt(reach)} הנמענים אישרו לקבל דיוור, ואף אחד מהם לא ביקש הסרה`}</Check>
              ) : (
                <Check kind="ok">{reach === 1 ? "הנמען לא ביקש הסרה מדיוורים" : `אף אחד מ-${fmt(reach)} הנמענים לא ביקש הסרה מדיוורים`}</Check>
              ))}
            {reach > 0 &&
              (reach <= plan.room ? (
                <Check kind="ok">
                  יש מספיק מכסה: {fmt(reach)} מתוך {fmt(plan.room)} שעוד אפשר לשלוח היום
                </Check>
              ) : (
                <Check kind="warn">היום אפשר לשלוח עוד {fmt(plan.room)}. השאר ייצאו בהמשך, כשהמכסה היומית תתפנה</Check>
              ))}
            {plan.gaps.map((g) =>
              g.instead ? (
                <Check key={g.field} kind="warn">
                  {toClients(g.count)} אין {MISSING[g.field] ?? g.field}. במקום זה יופיע ״{g.instead}״
                </Check>
              ) : (
                <Check key={g.field} kind="bad">
                  {toClients(g.count)} אין {MISSING[g.field] ?? g.field}, ולכן ההודעה לא תישלח אליהם. אפשר לכתוב בטבלת השדות מה יופיע במקום
                </Check>
              ),
            )}
            {problems.map((p) => (
              <Check key={p} kind="bad">
                {p}
              </Check>
            ))}
            {!connected && <Check kind="bad">המספר העסקי עוד לא מחובר, ולכן אי אפשר לשלוח</Check>}
          </ul>
          <div className="bc-test">
            <span className="muted">הודעת בדיקה לפני השליחה:</span>
            <input className="ltr" type="tel" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="050-000-0000" aria-label="מספר לבדיקה" />
            <button type="button" className="btn" onClick={test} disabled={!connected || !t || t.status !== "APPROVED" || !testPhone.trim() || !!busy}>
              <Icon name="send" />
              {busy === "test" ? "שולח…" : "שליחת בדיקה"}
            </button>
          </div>
        </div>
      </fieldset>

      {done ? (
        <div className="bc-bar bc-done" role="alert">
          <p>
            <b>הדיוור אושר {toClients(done.count)}.</b> {left > 0 ? `אפשר לבטל עוד ${left} שניות.` : "פותח את הדוח…"}
          </p>
          <div className="bc-bar-act">
            <button type="button" className="btn" onClick={undo} disabled={left <= 0 || busy === "undo"}>
              ביטול האישור
            </button>
          </div>
        </div>
      ) : (
        <div className="bc-bar">
          <dl className="bc-bar-sum">
            <div>
              <dt>נמענים</dt>
              <dd>
                <b className="bc-num-lg">{fmt(reach)}</b>
                לקוחות
              </dd>
            </div>
            <div>
              <dt>תבנית</dt>
              <dd>
                {t ? (
                  <>
                    {t.title} <CatChip category={t.category} />
                  </>
                ) : (
                  <span className="wa-dim">עוד לא נבחרה</span>
                )}
              </dd>
            </div>
            <div>
              <dt>מתי</dt>
              <dd>{later ? whenText(startAt) : "מיד אחרי האישור"}</dd>
            </div>
          </dl>
          <div className="bc-bar-act">
            <button type="button" className="btn wa" onClick={confirm} disabled={blocked}>
              <Icon name="send" />
              {busy === "confirm" ? "מאשר…" : confirmLabel}
            </button>
          </div>
          <p className="bc-bar-note">
            {plan.problems.length && !plan.over ? `לפני האישור: ${plan.problems[0]}. ` : ""}
            אחרי האישור יש 10 שניות לבטל, ואפשר לעצור את הדיוור בכל רגע עד שיסתיים.
          </p>
        </div>
      )}
      </div>
    </section>
  );
}
