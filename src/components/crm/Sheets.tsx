"use client";

import { useEffect, useMemo, useState } from "react";
import {
  bookMeetingAction,
  callbackAction,
  confirmMeetingAction,
  logWhatsAppAction,
  lostAction,
  meetingStatusAction,
  moveMeetingAction,
  noAnswerAction,
  searchLeadsAction,
  setLeadStatusAction,
} from "@/app/actions/leads";
import { Icon, type IconName } from "@/components/Icon";
import { useLists, useShellData } from "@/components/ShellData";
import { useDrawer } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";
import type { ActionResult } from "@/lib/action";
import { OFFICE } from "@/lib/crm/constants";
import { LATER, at, dayFull, fT, laterDate, laterLabel, meetDays, pad, slotsFor, sod, addDays, timeWarning, WD } from "@/lib/crm/dates";
import { DEFAULT_TEMPLATES, fillTemplate, MEETING_TEMPLATE, needsMeeting, type Values } from "@/lib/crm/messages";
import { firstName } from "./bits";
import { leadWaAction, sendLeadTemplateAction, sendLeadTextAction, type LeadWa } from "@/app/actions/whatsapp";

// Booking works on the device's own calendar days; the server reads day + time as Israel time.
const dayKey = (x: Date) => x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate());
const sameLocal = (a: Date, b: Date) => dayKey(a) === dayKey(b);

/** The lead a sheet works on. `meeting` is its next meeting, when it has one (for the WhatsApp message with the details). */
export type SheetLead = { id: string; name: string; phoneRaw: string; projectName: string; ownerId?: string | null; meeting?: { startAt: string; hostName: string | null } | null };
type Done = () => void;

function Opt({ icon, tone, title, sub, onClick, disabled }: { icon: IconName; tone?: "good" | "warn" | "bad"; title: string; sub: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className={"opt " + (tone ?? "")} onClick={onClick} disabled={disabled}>
      <span className="oi">
        <Icon name={icon} />
      </span>
      <span>
        <b>{title}</b>
        <small>{sub}</small>
      </span>
    </button>
  );
}

function Back({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="sheet-back" onClick={onClick}>
      <Icon name="back" />
      חזרה
    </button>
  );
}

/** Runs the action; on success closes the sheet, toasts with undo, refreshes, then calls onDone. */
function useFinish(onDone?: Done) {
  const drawer = useDrawer();
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  async function finish(p: Promise<ActionResult<unknown>>) {
    if (busy) return;
    setBusy(true);
    const r = await runner(p);
    setBusy(false);
    if (r.ok) {
      drawer.close();
      onDone?.();
    }
  }
  return { finish, busy };
}

// ---------------------------------------------------------------- after a call

type Step = "1" | "meet" | "move" | "later" | "lost";

export function OutcomeSheet({ lead, meetingId, onDone }: { lead: SheetLead; meetingId?: string; onDone?: Done }) {
  const drawer = useDrawer();
  const [step, setStep] = useState<Step>("1");
  const { finish, busy } = useFinish(onDone);
  const { reasons } = useLists();
  const fn = firstName(lead.name);

  useEffect(() => {
    const titles: Record<Step, string> = {
      "1": meetingId ? `מה התשובה של ${fn} לגבי הפגישה?` : `מה קרה בשיחה עם ${fn}?`,
      meet: `מתי הפגישה עם ${fn}?`,
      move: "מה המועד החדש לפגישה?",
      later: `מתי לחזור ל${fn}?`,
      lost: `למה הלקוח של ${fn} לא רלוונטי?`,
    };
    drawer.retitle(titles[step]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  if (step === "meet" || step === "move")
    return <BookingStep lead={lead} meetingId={step === "move" ? meetingId : undefined} direct={false} onBack={() => setStep("1")} onDone={onDone} />;

  if (step === "later")
    return (
      <div className="sheet-body">
        <Back onClick={() => setStep("1")} />
        <div className="opts">
          {LATER.map((k) => {
            const d = laterDate(k);
            return <Opt key={k} icon="clock" title={laterLabel(k)} sub={`${dayFull(d)} בשעה ${fT(d)}`} disabled={busy} onClick={() => finish(callbackAction(lead.id, k))} />;
          })}
        </div>
      </div>
    );

  if (step === "lost")
    return (
      <div className="sheet-body">
        <Back onClick={() => setStep("1")} />
        <button type="button" className="btn primary block" disabled={busy} onClick={() => finish(lostAction(lead.id, null, true))}>
          לסמן ״לא רלוונטי״ בלי סיבה
        </button>
        <p className="muted">או לבחור סיבה:</p>
        <div className="chips">
          {reasons.map((r) => (
            <button key={r} type="button" disabled={busy} onClick={() => finish(lostAction(lead.id, r, true))}>
              {r}
            </button>
          ))}
        </div>
      </div>
    );

  if (meetingId)
    return (
      <div className="sheet-body">
        <div className="opts">
          <Opt icon="cc" tone="good" title="ההגעה אושרה" sub="הפגישה תסומן כמאושרת" disabled={busy} onClick={() => finish(confirmMeetingAction(meetingId, true))} />
          <Opt icon="cal" tone="warn" title="צריך לשנות מועד" sub="בוחרים יום ושעה חדשים" disabled={busy} onClick={() => setStep("move")} />
          <Opt icon="x" tone="bad" title="הפגישה מבוטלת" sub="הלקוח יעבור ל״לתאם מחדש״" disabled={busy} onClick={() => finish(meetingStatusAction(meetingId, "cancel"))} />
          <Opt icon="phone-x" tone="warn" title="אין מענה" sub="נזכיר לך לנסות שוב בעוד שעתיים" disabled={busy} onClick={() => finish(noAnswerAction(lead.id))} />
        </div>
      </div>
    );

  return (
    <div className="sheet-body">
      <div className="opts">
        <Opt icon="cal" tone="good" title="קבענו פגישה" sub="בוחרים יום ושעה" disabled={busy} onClick={() => setStep("meet")} />
        <Opt icon="clock" title="לחזור אחר כך" sub="בוחרים מתי" disabled={busy} onClick={() => setStep("later")} />
        <Opt icon="phone-x" tone="warn" title="אין מענה" sub="נזכיר לך לנסות שוב בעוד שעתיים" disabled={busy} onClick={() => finish(noAnswerAction(lead.id))} />
        <Opt icon="x" tone="bad" title="לא רלוונטי" sub="סיבה אם רוצים, לא חובה" disabled={busy} onClick={() => setStep("lost")} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- booking a meeting

/** "10:10" on that day. */
const atTime = (d: Date, t: string) => {
  const [h, m] = t.split(":").map(Number);
  return at(d, h, m || 0);
};

export function BookingStep({
  lead,
  meetingId,
  direct,
  onBack,
  onDone,
  initialDay,
  initialTime,
}: {
  lead: SheetLead;
  meetingId?: string;
  direct: boolean;
  onBack?: () => void;
  onDone?: Done;
  /** a day and time picked on the calendar ("2026-11-12", "10:30") */
  initialDay?: string;
  initialTime?: string;
}) {
  const { finish, busy } = useFinish(onDone);
  // a day further out: picked on the calendar screen, or here in "תאריך אחר"
  const [picked, setPicked] = useState<string | null>(null);
  const [pickNote, setPickNote] = useState("");
  const days = useMemo(() => {
    const list = meetDays();
    for (const k of [initialDay, picked]) {
      const m = k ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(k) : null;
      if (m && !list.some((x) => dayKey(x) === k)) {
        const extra = new Date(+m[1], +m[2] - 1, +m[3]);
        if (extra.getDay() !== 6 && extra >= sod(new Date())) list.push(extra);
      }
    }
    list.sort((a, b) => a.getTime() - b.getTime());
    return list;
  }, [initialDay, picked]);
  const start = initialDay && days.some((x) => dayKey(x) === initialDay) ? initialDay : null;
  const [day, setDay] = useState<string | null>(start);
  // any time, to the minute: a round hour is one tap, anything else is typed (or comes from the calendar, and can be changed)
  const [time, setTime] = useState<string | null>(start && initialTime ? initialTime : null);
  const d = day ? days.find((x) => dayKey(x) === day) ?? null : null;
  const times = d ? slotsFor(d) : [];
  const past = !!(d && time && sameLocal(d, sod(new Date())) && atTime(d, time).getTime() < Date.now());
  const warn = past ? "השעה הזו כבר עברה. אפשר לבחור שעה מאוחרת יותר או יום אחר." : timeWarning(d, time);
  const ready = !!(d && time && !past);
  const drawer = useDrawer();
  const runner = useRunner();
  const shell = useShellData();
  // who meets the client: the person set for meetings, else whoever books
  const [host, setHost] = useState(shell.meetingHost ?? shell.meId);
  const hostName = shell.people.find((p) => p.id === host)?.name ?? "";
  const [saving, setSaving] = useState(false);
  const [booked, setBooked] = useState<{ startAt: string; hostName: string | null } | null>(null);

  async function save() {
    if (!d || !time) return;
    if (meetingId) return finish(moveMeetingAction(meetingId, dayKey(d), time));
    if (saving) return;
    setSaving(true);
    const r = await runner(bookMeetingAction(lead.id, dayKey(d), time, direct, host || null));
    setSaving(false);
    // booked: offer to send the details on WhatsApp before closing
    if (r.ok && r.data) setBooked(r.data);
  }

  if (booked)
    return (
      <MeetingBooked
        lead={lead}
        start={new Date(booked.startAt)}
        hostName={booked.hostName}
        onClose={() => {
          drawer.close();
          onDone?.();
        }}
      />
    );

  return (
    <div className="sheet-body">
      {onBack && <Back onClick={onBack} />}
      <p className="q">באיזה יום?</p>
      <div className="chips days">
        {days.map((x) => {
          const on = dayKey(x) === day;
          const today = sod(new Date());
          const rel = sameLocal(x, today) ? "היום" : sameLocal(x, addDays(today, 1)) ? "מחר" : "";
          return (
            <button key={dayKey(x)} type="button" className={on ? "on" : ""} aria-pressed={on} onClick={() => setDay(dayKey(x))}>
              <b>{rel || WD[x.getDay()]}</b>
              <small>{(rel ? WD[x.getDay()] + " " : "") + x.getDate() + "." + (x.getMonth() + 1)}</small>
            </button>
          );
        })}
      </div>
      <label className="fld other-day">
        <span>או תאריך אחר מהיומן</span>
        <input
          type="date"
          min={dayKey(sod(new Date()))}
          value={picked ?? ""}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            const [y, mo, dd] = v.split("-").map(Number);
            const x = new Date(y, mo - 1, dd);
            if (x.getDay() === 6) return setPickNote("שבת לא מתאימה לפגישות. אפשר לבחור יום אחר.");
            if (x < sod(new Date())) return setPickNote("התאריך הזה כבר עבר.");
            setPickNote("");
            setPicked(v);
            setDay(v);
            setTime(null);
          }}
        />
        {pickNote && <small className="warn">{pickNote}</small>}
      </label>
      {d && (
        <>
          <p className="q">באיזו שעה?</p>
          {times.length > 0 && (
            <div className="chips">
              {times.map((t) => (
                <button key={t} type="button" className={time === t ? "on" : ""} aria-pressed={time === t} onClick={() => setTime(t)}>
                  {t}
                </button>
              ))}
            </div>
          )}
          <label className="fld exact-time">
            <span>{times.length ? "או שעה מדויקת" : "שעה"}</span>
            <input type="time" step={60} value={time ?? ""} onChange={(e) => setTime(e.target.value || null)} />
            <small>אפשר כל שעה, למשל 10:10</small>
          </label>
          {warn && (
            <p className="warn-line" role="alert">
              <Icon name="alert" />
              <span>{warn}</span>
            </p>
          )}
        </>
      )}
      {!meetingId && shell.people.length > 1 && (
        <label className="fld host-pick">
          <span>נפגשים עם</span>
          <select value={host} onChange={(e) => setHost(e.target.value)}>
            {shell.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === shell.meId ? `${p.name} (אני)` : p.name}
              </option>
            ))}
          </select>
          {lead.ownerId !== undefined && host !== lead.ownerId && hostName && <small>הלקוח יעבור ל{hostName}, שינהל אותו מעכשיו</small>}
        </label>
      )}
      <div className="sheet-foot">
        <button type="button" className="bigbtn call" disabled={!ready || busy || saving} onClick={save}>
          <Icon name="cal" />
          <span>{ready && d ? `${meetingId ? "מועד חדש" : "לקבוע"}: ${(sameLocal(d, sod(new Date())) ? "היום, " : sameLocal(d, addDays(sod(new Date()), 1)) ? "מחר, " : "") + WD[d.getDay()] + " " + d.getDate() + "." + (d.getMonth() + 1)}, ${time}` : d ? "בוחרים שעה" : "בוחרים יום ושעה"}</span>
        </button>
      </div>
    </div>
  );
}

/** "+ פגישה חדשה" without a lead yet: first find the person, then book (on the day and time picked on the calendar, if any). */
export function NewMeetingSheet({ onDone, initialDay, initialTime }: { onDone?: Done; initialDay?: string; initialTime?: string }) {
  const drawer = useDrawer();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ id: string; name: string; phone: string; projectName: string }[]>([]);
  const [lead, setLead] = useState<SheetLead | null>(null);
  const [state, setState] = useState<"idle" | "searching" | "failed">("idle");

  useEffect(() => {
    let live = true;
    setState("searching");
    const t = setTimeout(async () => {
      const r = await searchLeadsAction(q).catch(() => null);
      if (!live) return;
      if (r?.ok && r.data) {
        setRows(r.data);
        setState("idle");
      } else setState("failed");
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  useEffect(() => {
    drawer.retitle(lead ? `מתי הפגישה עם ${firstName(lead.name)}?` : "עם מי הפגישה?");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead]);

  if (lead) return <BookingStep lead={lead} direct onBack={() => setLead(null)} onDone={onDone} initialDay={initialDay} initialTime={initialTime} />;
  return (
    <div className="sheet-body">
      <label className="fld">
        <span>חיפוש לפי שם או טלפון</span>
        <input type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {!q && rows.length > 0 && <p className="q">הלקוחות שלך</p>}
      <div className="opts">
        {rows.map((r) => (
          <Opt key={r.id} icon="users" title={r.name} sub={[r.projectName, "⁦" + r.phone + "⁩"].filter(Boolean).join(" · ")} onClick={() => setLead({ id: r.id, name: r.name, phoneRaw: "", projectName: r.projectName })} />
        ))}
      </div>
      {state === "searching" && <p className="muted" role="status">מחפשים…</p>}
      {state === "failed" && (
        <p className="form-error" role="alert">
          החיפוש לא הצליח. אפשר לבדוק את החיבור ולנסות שוב.
        </p>
      )}
      {state === "idle" && q && !rows.length && <p className="muted">לא מצאנו לקוח בשם או בטלפון הזה.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- WhatsApp

export function waLink(phoneRaw: string, text: string): string {
  return `https://wa.me/${phoneRaw.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}

/** The meeting's details and the office address, one per line, ready for WhatsApp. */
/** The WhatsApp messages, in the words the managers chose (רשימות והגדרות), filled in for one client and signed by whoever sends them. */
export function useMessages() {
  const { lists, meName, appUrl } = useShellData();
  const base = (lead: Pick<SheetLead, "name" | "projectName">): Values => ({
    לקוח: firstName(lead.name),
    נציג: meName,
    פרויקט: lead.projectName || "",
    כתובת: OFFICE.address,
    ווייז: appUrl ? `${appUrl}/waze` : OFFICE.waze,
  });
  const when = (start: Date, hostName?: string | null): Values => ({ יום: `${WD[start.getDay()]} ${start.getDate()}.${start.getMonth() + 1}`, שעה: fT(start), "נפגשים עם": hostName ?? "" });
  return {
    /** The meeting's details: sent right after booking, and from the meeting's card. */
    meeting(lead: Pick<SheetLead, "name" | "projectName">, start: Date, hostName?: string | null): string {
      const t = lists.messages.find((x) => x.id === MEETING_TEMPLATE) ?? DEFAULT_TEMPLATES[0];
      return fillTemplate(t.text, { ...base(lead), ...when(start, hostName) });
    },
    /** The ready messages for a client, as [title, text]. One about a meeting shows when the client has a meeting coming. */
    ready(lead: SheetLead): [string, string][] {
      const next = lead.meeting ? new Date(lead.meeting.startAt) : null;
      return lists.messages.filter((t) => next || !needsMeeting(t)).map((t) => [t.title, fillTemplate(t.text, { ...base(lead), ...(next ? when(next, lead.meeting?.hostName) : {}) })]);
    },
  };
}

/** Right after booking: the details are ready to go out on WhatsApp, from the person's own phone. */
function MeetingBooked({ lead, start, hostName, onClose }: { lead: SheetLead; start: Date; hostName: string | null; onClose: () => void }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const text = useMessages().meeting(lead, start, hostName);
  useEffect(() => {
    drawer.retitle("הפגישה נקבעה");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const wa = useLeadWa(lead.id);
  if (wa?.mode === "biz")
    return (
      <div className="sheet-body">
        <p className="confirm-q">
          הפגישה עם {firstName(lead.name)} נקבעה ל{dayFull(start)} בשעה {fT(start)}.
        </p>
        {wa.autoMeet ? (
          <>
            <p className="muted">אישור הפגישה עם הפרטים והכתובת יוצא ללקוח אוטומטית מהמספר העסקי. אין צורך לשלוח כלום.</p>
            <button type="button" className="bigbtn light" onClick={onClose}>
              סגירה
            </button>
          </>
        ) : (
          <>
            <BizSend lead={lead} wa={wa} texts={[["פרטי הפגישה והכתובת", text]]} onSent={onClose} />
            <button type="button" className="bigbtn light" onClick={onClose}>
              לא עכשיו
            </button>
          </>
        )}
      </div>
    );
  return (
    <div className="sheet-body">
      <p className="confirm-q">
        הפגישה עם {firstName(lead.name)} נקבעה ל{dayFull(start)} בשעה {fT(start)}.
      </p>
      <p className="muted">לשלוח עכשיו את הפרטים והכתובת בוואטסאפ?</p>
      <div className="wa-preview">{text}</div>
      <a
        className="bigbtn wa"
        href={waLink(lead.phoneRaw, text)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          runner(logWhatsAppAction(lead.id, text), { quiet: true });
          onClose();
        }}
      >
        <Icon name="wa" />
        לשלוח את הפרטים בוואטסאפ
      </a>
      <button type="button" className="bigbtn light" onClick={onClose}>
        לא עכשיו
      </button>
    </div>
  );
}

/** How a message reaches the client: the business number when it is connected (null while asking). */
function useLeadWa(leadId: string): LeadWa | null {
  const [wa, setWa] = useState<LeadWa | null>(null);
  useEffect(() => {
    let live = true;
    leadWaAction(leadId)
      .then((r) => live && setWa(r.ok && r.data ? r.data : { mode: "own" }))
      .catch(() => live && setWa({ mode: "own" }));
    return () => {
      live = false;
    };
  }, [leadId]);
  return wa;
}

/** Sends from the business number, inside the system: any message within the 24 hours, an approved template after them. */
function BizSend({ lead, wa, texts, onSent }: { lead: SheetLead; wa: Extract<LeadWa, { mode: "biz" }>; texts: [string, string][]; onSent: () => void }) {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  const [own, setOwn] = useState("");
  async function send(p: Promise<ActionResult>) {
    if (busy) return;
    setBusy(true);
    const r = await runner(p);
    setBusy(false);
    if (r.ok) onSent();
  }
  const chatLink = (
    <a className="link wa-open-chat" href={`/whatsapp?c=${wa.chatId}`}>
      לכל השיחה עם {firstName(lead.name)}
    </a>
  );
  if (wa.window)
    return (
      <>
        <p className="muted">ההודעה תצא מהמספר העסקי של מיתר, ישר מכאן.</p>
        <div className="opts">
          {texts.map(([title, text]) => (
            <button key={title} type="button" className="opt good" disabled={busy} onClick={() => send(sendLeadTextAction(lead.id, text))}>
              <span className="oi">
                <Icon name="wa" />
              </span>
              <span>
                <b>{title}</b>
                <small>{text}</small>
              </span>
            </button>
          ))}
        </div>
        <label className="fld wa-own">
          <span>או הודעה משלך</span>
          <textarea rows={3} value={own} onChange={(e) => setOwn(e.target.value)} placeholder={`היי ${firstName(lead.name)}, `} />
        </label>
        <button type="button" className="bigbtn wa" disabled={busy || !own.trim()} onClick={() => send(sendLeadTextAction(lead.id, own))}>
          <Icon name="wa" />
          {busy ? "שולחים…" : "לשלוח"}
        </button>
        {chatLink}
      </>
    );
  return (
    <>
      <p className="muted">
        {firstName(lead.name)} לא כתב/ה לנו ב-24 השעות האחרונות, ולכן Meta מאפשרת לפתוח את השיחה רק בתבנית מאושרת. כשהלקוח יענה, אפשר לכתוב לו חופשי.
      </p>
      {wa.templates.length ? (
        <div className="opts">
          {wa.templates.map((t) => (
            <button key={t.id} type="button" className="opt good" disabled={busy} onClick={() => send(sendLeadTemplateAction(lead.id, t.id))}>
              <span className="oi">
                <Icon name="wa" />
              </span>
              <span>
                <b>{t.title}</b>
                <small>{t.text}</small>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="form-error">אין עדיין תבנית מאושרת שאפשר לשלוח ללקוח הזה. מנהל יכול להוסיף תבניות בוואטסאפ, בלשונית ״תבניות״.</p>
      )}
      {chatLink}
    </>
  );
}

/** WhatsApp to a client: from the business number when it is connected, otherwise the person's own WhatsApp with the text ready. */
export function WaSheet({ lead, onDone }: { lead: SheetLead; onDone?: Done }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const messages = useMessages();
  const wa = useLeadWa(lead.id);
  if (!wa)
    return (
      <div className="sheet-body">
        <p className="muted" role="status">
          רגע…
        </p>
      </div>
    );
  if (wa.mode === "biz")
    return (
      <div className="sheet-body">
        <BizSend
          lead={lead}
          wa={wa}
          texts={messages.ready(lead)}
          onSent={() => {
            drawer.close();
            onDone?.();
          }}
        />
      </div>
    );
  return (
    <div className="sheet-body">
      <p className="muted">ההודעה תיפתח בוואטסאפ שלך, מוכנה לשליחה. שם לוחצים ״שליחה״.</p>
      <div className="opts">
        {messages.ready(lead).map(([title, text]) => (
          <a
            key={title}
            className="opt good"
            href={waLink(lead.phoneRaw, text)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              runner(logWhatsAppAction(lead.id, text));
              drawer.close();
              onDone?.();
            }}
          >
            <span className="oi">
              <Icon name="wa" />
            </span>
            <span>
              <b>{title}</b>
              <small>{text}</small>
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- confirmations

export function WonConfirm({ lead }: { lead: SheetLead }) {
  const { finish, busy } = useFinish();
  const drawer = useDrawer();
  return (
    <div className="sheet-body">
      <p className="confirm-q">
        {lead.name}
        {lead.projectName ? `, ${lead.projectName}` : ""}
      </p>
      <p className="muted">הלקוח יעבור ל״נחתמה עסקה״ ויופיע בעסקאות הסגורות של הפרויקט.</p>
      <button type="button" className="bigbtn call" disabled={busy} onClick={() => finish(setLeadStatusAction(lead.id, "won"))}>
        <Icon name="check" />
        כן, נחתמה עסקה
      </button>
      <button type="button" className="bigbtn light" onClick={drawer.close}>
        עוד לא
      </button>
    </div>
  );
}

/** One place to open the sheets from any screen. */
export function useLeadSheets() {
  const drawer = useDrawer();
  return {
    afterCall: (lead: SheetLead, opts: { meetingId?: string; onDone?: Done } = {}) =>
      drawer.open({ title: opts.meetingId ? `מה התשובה של ${firstName(lead.name)} לגבי הפגישה?` : `מה קרה בשיחה עם ${firstName(lead.name)}?`, content: <OutcomeSheet lead={lead} meetingId={opts.meetingId} onDone={opts.onDone} />, sheet: true }),
    book: (lead: SheetLead, opts: { meetingId?: string; onDone?: Done } = {}) =>
      drawer.open({ title: opts.meetingId ? "מה המועד החדש לפגישה?" : `מתי הפגישה עם ${firstName(lead.name)}?`, content: <BookingStep lead={lead} meetingId={opts.meetingId} direct onDone={opts.onDone} />, sheet: true }),
    newMeeting: (opts: { day?: string; time?: string } = {}) => drawer.open({ title: "עם מי הפגישה?", content: <NewMeetingSheet initialDay={opts.day} initialTime={opts.time} />, sheet: true }),
    wa: (lead: SheetLead, onDone?: Done) => drawer.open({ title: `איזו הודעה לשלוח ל${firstName(lead.name)}?`, content: <WaSheet lead={lead} onDone={onDone} />, sheet: true }),
    won: (lead: SheetLead) => drawer.open({ title: "לסמן שנחתמה עסקה?", content: <WonConfirm lead={lead} />, sheet: true }),
  };
}
