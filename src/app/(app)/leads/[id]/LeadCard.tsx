"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import { addNoteAction, updateNoteAction, addTaskAction, assignLeadAction, confirmMeetingAction, deleteLeadAction, logWhatsAppAction, setLeadStatusAction, updateLeadAction } from "@/app/actions/leads";
import { confDay, CONF_LABEL } from "@/lib/crm/confirm";
import { setConsentAction, setOptOutAction } from "@/app/actions/whatsapp";
import { stopFlowAction } from "@/app/actions/leads";
import { Icon, type IconName } from "@/components/Icon";
import { useLists } from "@/components/ShellData";
import { extraOf, extraValue } from "@/lib/crm/extraStatus";
import { MeetingStateSelect } from "@/components/crm/MeetingState";
import { firstName, initials, StatusPill } from "@/components/crm/bits";
import { useLeadSheets, useMessages, waLink, type SheetLead } from "@/components/crm/Sheets";
import { TaskList, type TaskItem } from "@/components/crm/TaskList";
import { LeadNav } from "@/components/leads/LeadNav";
import { ScorePanel, type ScoreView } from "@/components/crm/Score";
import { useToast } from "@/components/ui/Overlays";
import { DEFAULT_DUE, DueChooser, dueInput, type Due } from "@/components/crm/DueChooser";
import { useRunner } from "@/components/ui/useRunner";
import { MAIN, ST, type LeadStatus } from "@/lib/crm/constants";
import { dayFull, dayLabel, fD, fT, iso, relTime } from "@/lib/crm/dates";

export type Activity = { id: string; kind: string; direction: string | null; text: string; auto: string | null; tags: string[]; userName: string | null; createdAt: string };
export type MeetingItem = { id: string; startAt: string; place: string; status: string; sub: string | null; confirmed: boolean; projectName: string; setByName: string | null; hostName: string | null; canEdit: boolean };
export type LeadCardData = {
  /** when the server drew the card, so "upcoming" means the same on the server and in the browser */
  renderedAt: string;
  id: string;
  name: string;
  phone: string;
  phoneRaw: string;
  email: string;
  source: string;
  projectId: string;
  projectName: string;
  status: string;
  sub: string | null;
  lostReason: string | null;
  ownerId: string | null;
  ownerName: string | null;
  attempts: number;
  nextAt: string | null;
  createdAt: string;
  inquiries: number;
  consent: boolean;
  /** where and when the consent was given */
  consentNote: string;
  /** asked to be removed from broadcasts: how and when; null when not */
  optOut: string | null;
  /** messages from the client in the business number's conversation not read yet; null: this person has no conversations screen */
  waUnread: number | null;
  /** the automatic messages to a client who didn't answer, while they run: how many went out, and when the next is due */
  flow: { step: number; of: number; nextAt: string | null } | null;
  activities: Activity[];
  meetings: MeetingItem[];
  tasks: TaskItem[];
  /** the person's own client list, in its order: the card moves within it when it was not opened from a list */
  listIds: string[];
  score: ScoreView | null;
};

type Tab = "note" | "task" | "meet" | "wa";

/** Where the automatic messages to a client who didn't answer stand, in one line. */
function flowText(f: { step: number; of: number; nextAt: string | null }): string {
  const next = f.nextAt ? new Date(f.nextAt) : null;
  const when = next ? `${dayLabel(next)} ב-${fT(next)}` : "";
  if (f.step === 0) return "הודעות וואטסאפ ללקוח שלא ענה: הראשונה יוצאת בקרוב, בשעות השליחה.";
  if (f.step < f.of) return `הודעות וואטסאפ ללקוח שלא ענה: נשלחו ${f.step} מתוך ${f.of}${when ? `. הבאה ${when}` : ""}. הן נעצרות כשיש מענה.`;
  return `נשלחו כל ${f.of} הודעות הוואטסאפ ללקוח שלא ענה.${when ? ` אם לא יהיה מענה עד ${when}, תיפתח משימה לסגור את הפנייה או להמשיך.` : ""}`;
}

/** The history's filters: everything, or one kind of thing. */
type HistKey = "all" | "calls" | "notes" | "wa" | "status";
const HIST: [HistKey, string][] = [
  ["all", "הכל"],
  ["calls", "שיחות"],
  ["notes", "הערות ומשימות"],
  ["wa", "וואטסאפ"],
  ["status", "סטטוס ופגישות"],
];
const HIST_KINDS: Record<Exclude<HistKey, "all">, string[]> = { calls: ["call", "miss"], notes: ["note", "task"], wa: ["wa"], status: ["status", "meeting", "in", "system"] };
// the history's days in Israel time, the same on the server and in the browser
const TZ = "Asia/Jerusalem";
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const WD_FMT = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, weekday: "long", day: "numeric", month: "numeric" });
/** "היום", "אתמול", or the day and date, above each day of the history. */
function dayHead(iso: string, now: string): string {
  const k = dayKey(iso);
  if (k === dayKey(now)) return "היום";
  if (k === dayKey(new Date(Date.parse(now) - 86400_000).toISOString())) return "אתמול";
  return WD_FMT.format(new Date(iso));
}

const EV_ICON: Record<string, IconName> = { in: "in", call: "phone", miss: "phone-x", wa: "wa", status: "flag", meeting: "cal", note: "note", task: "check", system: "zap" };

export function LeadCard({ lead, projects, people, perms, meId }: { lead: LeadCardData; projects: { id: string; name: string }[]; people: { id: string; name: string }[]; perms: { edit: boolean; assign: boolean; del: boolean; assignTasks: boolean }; meId: string }) {
  const router = useRouter();
  const sheets = useLeadSheets();
  const runner = useRunner();
  const toast = useToast();
  const { reasons, leadExtra } = useLists();
  const extra = extraOf(lead.status, lead.sub, leadExtra);
  // meetings today and tomorrow: "מאושר להיום" / "מאושר למחר" confirms them
  const soon = lead.meetings
    .filter((m) => m.status === "set" && confDay(m.startAt, new Date(lead.renderedAt)))
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const confirmedSoon = soon.find((m) => m.confirmed);
  const [tab, setTab] = useState<Tab>("note");
  const [hist, setHist] = useState<HistKey>("all");
  const shown = hist === "all" ? lead.activities : lead.activities.filter((e) => HIST_KINDS[hist].includes(e.kind));
  const [confirmDelete, setConfirmDelete] = useState(false);
  // the next meeting, for the WhatsApp message with its details
  const next = lead.meetings.filter((m) => m.status === "set" && new Date(m.startAt).getTime() > Date.parse(lead.renderedAt)).sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  const sl: SheetLead = { id: lead.id, name: lead.name, phoneRaw: lead.phoneRaw, projectName: lead.projectName, ownerId: lead.ownerId, meeting: next ? { startAt: next.startAt, hostName: next.hostName } : null };
  const fn = firstName(lead.name);
  const status = lead.status as LeadStatus;
  const mi = MAIN.indexOf(status);
  const anchor = mi >= 0 ? mi : status === "noans" ? 1 : status === "resched" ? 2 : lead.meetings.some((m) => m.status === "held") ? 3 : lead.meetings.length ? 2 : 1;

  function setStatus(s: LeadStatus) {
    if (!perms.edit) return;
    if (s === lead.status && s !== "noans" && !extra) return;
    if (s === "won") return sheets.won(sl);
    // "לא רלוונטי" right away: a reason can be added after, and isn't required
    runner(setLeadStatusAction(lead.id, s));
  }

  // every status on one line, in the order a client goes: the main stations, the ones beside them ("אין מענה",
  // "לתאם מחדש", "לא רלוונטי"), "מאושר להיום/למחר" when a meeting is near, and the statuses a manager added, each after
  // the one it stands on
  type Station = { key: string; label: string; side?: boolean; tone?: string; note?: string | null; title?: string; disabled?: boolean; onClick: () => void; main?: number };
  const toConfirm = soon.find((m) => !m.confirmed) ?? soon[0];
  const base: Station[] = [
    { key: "new", label: ST.new.l, note: fD(new Date(lead.createdAt)), onClick: () => setStatus("new"), main: 0 },
    {
      key: "noans",
      label: ST.noans.l,
      side: true,
      tone: "t-noans",
      note: lead.attempts > 0 ? (lead.attempts >= 3 ? `${lead.attempts} ניסיונות` : `ניסיון ${lead.attempts} מתוך 3`) : null,
      title: lead.status === "noans" ? "לחיצה מתעדת עוד ניסיון בלי מענה" : undefined,
      onClick: () => setStatus("noans"),
    },
    { key: "process", label: ST.process.l, onClick: () => setStatus("process"), main: 1 },
    { key: "resched", label: ST.resched.l, side: true, tone: "t-resched", onClick: () => setStatus("resched") },
    { key: "meet", label: ST.meet.l, onClick: () => setStatus("meet"), main: 2 },
    ...(toConfirm
      ? [
          {
            key: "conf",
            label: CONF_LABEL[confDay(toConfirm.startAt, new Date(lead.renderedAt))!],
            note: fT(new Date(toConfirm.startAt)),
            disabled: !toConfirm.canEdit,
            title: toConfirm.confirmed ? "לחיצה מבטלת את אישור ההגעה" : `אישור הגעה לפגישה ב-${fT(new Date(toConfirm.startAt))}`,
            onClick: () => runner(confirmMeetingAction(toConfirm.id, !toConfirm.confirmed)),
          } as Station,
        ]
      : []),
    { key: "held", label: ST.held.l, onClick: () => setStatus("held"), main: 3 },
    { key: "follow", label: ST.follow.l, onClick: () => setStatus("follow"), main: 4 },
    { key: "won", label: ST.won.l, onClick: () => setStatus("won"), main: 5 },
    { key: "lost", label: ST.lost.l, side: true, tone: "t-lost", note: lead.status === "lost" && !extra ? lead.lostReason : null, onClick: () => setStatus("lost") },
  ];
  const axis: Station[] = [];
  for (const st of base) {
    axis.push(st);
    for (const x of leadExtra.filter((e) => e.base === st.key))
      axis.push({ key: `x:${x.id}`, label: x.name, side: true, tone: `t-${x.base}`, title: `מתנהג כמו ״${ST[x.base as LeadStatus]?.l ?? x.base}״`, onClick: () => extra?.id !== x.id && runner(setLeadStatusAction(lead.id, extraValue(x.id))) });
  }
  const currentKey = extra ? `x:${extra.id}` : status === "meet" && confirmedSoon ? "conf" : status;
  const ci = axis.findIndex((x) => x.key === currentKey);
  const lostNow = status === "lost";
  // a client marked not relevant: the stations reached before stay filled
  const reached = (x: Station) => x.main != null && x.main <= anchor;
  // on a phone the line scrolls sideways: show where the client is
  useEffect(() => {
    document.querySelector(".metro.all li.current")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [currentKey]);

  const [deleting, setDeleting] = useState(false);
  async function remove() {
    if (deleting) return;
    setDeleting(true);
    const r = await runner(deleteLeadAction(lead.id));
    setDeleting(false);
    if (r.ok) router.push("/leads");
  }

  // on a phone the composer is further down the page: bring it into view
  function openComposer(k: Tab) {
    setTab(k);
    setTimeout(() => {
      const el = document.getElementById("composer");
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      el?.querySelector<HTMLElement>("textarea, input, select")?.focus({ preventScroll: true });
    }, 50);
  }

  return (
    <section>
      <LeadNav leadId={lead.id} fallback={{ ids: lead.listIds, back: "/leads" }} />
      <div className="lead-head panel">
        <span className={"av lg" + (lead.ownerName ? "" : " ghost")}>{initials(lead.name)}</span>
        <div className="who">
          <h1>{lead.name}</h1>
          <p className="meta">
            <a className="ltr" href={`tel:${lead.phoneRaw}`}>
              {lead.phone}
            </a>
            {lead.email && <span className="ltr">{lead.email}</span>}
            {lead.projectName && <span>{lead.projectName}</span>}
            <span>מקור: {lead.source}</span>
            <span>נכנס {relTime(new Date(lead.createdAt))}</span>
            {lead.inquiries > 1 && <span>{lead.inquiries} פניות</span>}
          </p>
        </div>
        {(perms.edit || lead.waUnread !== null) && (
          <div className="lead-actions">
            {lead.waUnread !== null && (
              <Link className={"btn" + (lead.waUnread ? " wa" : "")} href={`/whatsapp?lead=${lead.id}`}>
                <Icon name="send" />
                שיחה במספר העסקי
                {lead.waUnread > 0 && (
                  <span className="wa-unread" aria-label={`${lead.waUnread} הודעות שלא נקראו`}>
                    {lead.waUnread}
                  </span>
                )}
              </Link>
            )}
            {perms.edit && (
              <>
                <a className="btn" href={`tel:${lead.phoneRaw}`} onClick={() => sheets.afterCall(sl)}>
                  <Icon name="phone" />
                  התקשרות
                </a>
                <button type="button" className="btn wa" onClick={() => sheets.wa(sl)}>
                  <Icon name="wa" />
                  וואטסאפ
                </button>
                <button type="button" className="btn" onClick={() => sheets.book(sl)}>
                  <Icon name="cal" />
                  קביעת פגישה
                </button>
                <button type="button" className="btn ghost" onClick={() => openComposer("task")}>
                  <Icon name="check" />
                  משימה
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {lead.flow && (
        <div className="flow-strip" role="status">
          <Icon name="wa" />
          <span>{flowText(lead.flow)}</span>
          {perms.edit && (
            <button type="button" className="btn sm" onClick={() => runner(stopFlowAction(lead.id))}>
              עצירת הודעות
            </button>
          )}
        </div>
      )}

      <div className="panel line-panel">
        <ol className="metro all" aria-label="סטטוס הלקוח. לחיצה על תחנה משנה את הסטטוס">
          {axis.map((x, i) => {
            const cls = i === ci ? "current" : i < ci ? (x.side ? (lostNow ? "todo m-side" : "m-pass m-side") : lostNow && !reached(x) ? "todo" : "done") : x.side ? "todo m-side" : "todo";
            return (
              <li key={x.key} className={cls + (x.tone ? " " + x.tone : "")}>
                <button type="button" className="stbtn" disabled={!perms.edit || x.disabled} aria-current={i === ci ? "step" : undefined} title={x.title} onClick={x.onClick}>
                  <span className="dot" />
                  <span className="lbl">{x.label}</span>
                  <small>{x.note ?? " "}</small>
                </button>
              </li>
            );
          })}
        </ol>
        {lead.status === "lost" && !extra && perms.edit && (
          <div className="reasons" role="group" aria-label="סיבה, לא חובה">
            <span className="muted">{lead.lostReason ? "הסיבה:" : "סיבה (לא חובה):"}</span>
            {reasons.map((r) => (
              <button key={r} type="button" className={lead.lostReason === r ? "on" : ""} onClick={() => lead.lostReason !== r && runner(setLeadStatusAction(lead.id, "lost", r))}>
                {r}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="lead-grid">
        <div className="details-col">
          <Details lead={lead} projects={projects} people={people} perms={perms} />
          <div className="panel sec">
            <div className="panel-head">
              <h2 className="h-sm">משימות פתוחות{lead.tasks.length ? ` (${lead.tasks.length})` : ""}</h2>
              {perms.edit && (
                <button type="button" className="btn sm" onClick={() => openComposer("task")}>
                  <Icon name="plus" />
                  משימה
                </button>
              )}
            </div>
            <TaskList tasks={lead.tasks} showUser empty="אין משימות פתוחות." />
          </div>
          <div className="panel sec">
            <div className="panel-head">
              <h2 className="h-sm">פגישות</h2>
              {perms.edit && (
                <button type="button" className="btn sm" onClick={() => sheets.book(sl)}>
                  <Icon name="plus" />
                  פגישה
                </button>
              )}
            </div>
            {lead.meetings.length ? (
              lead.meetings.map((m) => <MeetingRow key={m.id} m={m} lead={sl} canEdit={perms.edit && m.canEdit} />)
            ) : (
              <p className="empty">עדיין אין פגישות. פגישה שתתואם תעביר את הלקוח ל״נקבעה פגישה״.</p>
            )}
          </div>
          <ScorePanel s={lead.score} />
          {perms.del && (
            <div className="panel">
              {confirmDelete ? (
                <>
                  <p className="confirm-q">למחוק את {lead.name}?</p>
                  <p className="muted">הלקוח, ההיסטוריה והמשימות שלו יימחקו. הפגישות שלו יישארו ברשימת הפגישות. אי אפשר לבטל.</p>
                  <div className="row-end">
                    <button type="button" className="btn ghost" onClick={() => setConfirmDelete(false)}>
                      לא
                    </button>
                    <button type="button" className="btn danger" disabled={deleting} onClick={remove}>
                      {deleting ? "מוחקים…" : "כן, למחוק"}
                    </button>
                  </div>
                </>
              ) : (
                <button type="button" className="btn ghost danger-text" onClick={() => setConfirmDelete(true)}>
                  מחיקת הלקוח
                </button>
              )}
            </div>
          )}
        </div>

        <div className="timeline-col">
          {perms.edit && (
            <div className="panel composer" id="composer">
              <div className="ctabs" role="tablist" aria-label="פעולה">
                {(
                  [
                    ["note", "הערה", "note"],
                    ["task", "משימה", "check"],
                    ["meet", "תיאום פגישה", "cal"],
                    ["wa", "וואטסאפ", "wa"],
                  ] as const
                ).map(([k, label, icon]) => (
                  <button key={k} type="button" role="tab" className={tab === k ? "on" : ""} aria-selected={tab === k} onClick={() => setTab(k)}>
                    <Icon name={icon} />
                    {label}
                  </button>
                ))}
              </div>
              {tab === "wa" && <WaComposer lead={sl} onSent={(t) => runner(logWhatsAppAction(lead.id, t))} />}
              {tab === "meet" && (
                <div className="cpane">
                  <div className="sheet-body">
                    <p className="q">{next ? `יש פגישה ${dayFull(new Date(next.startAt))} בשעה ${fT(new Date(next.startAt))}. לקבוע עוד פגישה?` : `מתי נפגשים עם ${fn}?`}</p>
                    <button type="button" className="bigbtn call" onClick={() => sheets.book(sl)}>
                      <Icon name="cal" />
                      תיאום פגישה
                    </button>
                  </div>
                </div>
              )}
              {tab === "note" && <NoteComposer onSave={(t) => runner(addNoteAction(lead.id, t))} />}
              {tab === "task" && <TaskComposer leadId={lead.id} people={people} canAssign={perms.assignTasks} meId={meId} defaultUser={lead.ownerId ?? meId} onDone={() => toast("המשימה נוספה")} />}
            </div>
          )}
          <div className="panel sec history">
            <div className="panel-head">
              <h2 className="h-sm">היסטוריה</h2>
              <div className="ev-filter" role="group" aria-label="מה להציג">
                {HIST.map(([k, label]) => {
                  const n = k === "all" ? lead.activities.length : lead.activities.filter((e) => HIST_KINDS[k].includes(e.kind)).length;
                  return (
                    <button key={k} type="button" className={hist === k ? "on" : ""} aria-pressed={hist === k} disabled={!n && k !== "all"} onClick={() => setHist(k)}>
                      {label}
                      {k !== "all" && n > 0 && <small>{n}</small>}
                    </button>
                  );
                })}
              </div>
            </div>
            {!shown.length && <p className="empty">אין כאן עדיין כלום.</p>}
            <ol className="timeline">
            {shown.map((e, i) => (
              <Fragment key={e.id}>
              {(i === 0 || dayKey(shown[i - 1].createdAt) !== dayKey(e.createdAt)) && (
                <li className="ev-day" suppressHydrationWarning>
                  {dayHead(e.createdAt, lead.renderedAt)}
                </li>
              )}
              <li className={"ev " + (e.kind === "wa" ? "wa" : e.kind === "miss" ? "miss" : e.kind === "status" || e.kind === "meeting" ? e.kind : "")}>
                <span className="ev-ic">
                  <Icon name={EV_ICON[e.kind] ?? "note"} />
                </span>
                {e.kind === "wa" ? (
                  <div className={"bubble " + (e.direction === "in" ? "in" : "out")}>{e.text}</div>
                ) : e.kind === "note" && perms.edit ? (
                  <NoteText id={e.id} text={e.text} />
                ) : (
                  <p>{e.text}</p>
                )}
                {e.tags.length > 0 && (
                  <div className="tags" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                    {e.tags.map((t, i) => (
                      <span key={t} className={"tag" + (i === 0 ? " ok" : "")}>
                        {t}
                      </span>
                    ))}
                  </div>
                )}
                {e.auto && (
                  <p className="auto">
                    <Icon name="zap" />
                    {e.auto}
                  </p>
                )}
                <time suppressHydrationWarning>
                  {relTime(new Date(e.createdAt))}
                  {e.userName ? `, ${e.userName}` : ""}
                </time>
              </li>
              </Fragment>
            ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A note on the timeline, with its words changed in place. */
function NoteText({ id, text }: { id: string; text: string }) {
  const runner = useRunner();
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(text);
  const [busy, setBusy] = useState(false);
  if (!edit)
    return (
      <p className="note-text">
        {text}
        <button
          type="button"
          className="linkbtn note-edit"
          onClick={() => {
            setV(text);
            setEdit(true);
          }}
        >
          עריכה
        </button>
      </p>
    );
  return (
    <form
      className="note-edit-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await runner(updateNoteAction(id, v));
        setBusy(false);
        if (r.ok) setEdit(false);
      }}
    >
      <textarea value={v} onChange={(e) => setV(e.target.value)} rows={3} maxLength={4000} aria-label="ההערה" autoFocus />
      <div className="row-end">
        <button type="button" className="btn ghost sm" onClick={() => setEdit(false)}>
          ביטול
        </button>
        <button type="submit" className="btn primary sm" disabled={busy || !v.trim()}>
          {busy ? "שומרים…" : "שמירה"}
        </button>
      </div>
    </form>
  );
}

function MeetingRow({ m, lead, canEdit }: { m: MeetingItem; lead: SheetLead; canEdit: boolean }) {
  const sheets = useLeadSheets();
  const d = new Date(m.startAt);
  return (
    <div className="mi">
      <div className="mi-top">
        <b>
          {dayLabel(d)}, {fT(d)}
        </b>
        <small>{[m.projectName, m.place].filter(Boolean).join(", ")}</small>
      </div>
      <small className="muted">
        {m.setByName ? `נקבעה ע״י ${m.setByName}. ` : ""}
        {m.hostName ? `נפגשים עם ${m.hostName}` : ""}
      </small>
      <div className="mi-acts">
        <MeetingStateSelect m={m} disabled={!canEdit} />
        {canEdit && (m.status === "set" || m.status === "resched") && (
          <button type="button" className="link" onClick={() => sheets.book(lead, { meetingId: m.id })}>
            שינוי מועד
          </button>
        )}
        <Link className="link" href={`/meetings/${m.id}`}>
          לכרטיס הפגישה
        </Link>
      </div>
    </div>
  );
}

/** Name, phone and email, changed by whoever works with the client. Saved together; the card's history says what changed. */
function EditContact({ lead, onClose }: { lead: LeadCardData; onClose: () => void }) {
  const runner = useRunner();
  const parts = lead.name.trim().split(/\s+/);
  const [first, setFirst] = useState(parts[0] ?? "");
  const [last, setLast] = useState(parts.slice(1).join(" "));
  const [phone, setPhone] = useState(lead.phone);
  const [email, setEmail] = useState(lead.email ?? "");
  const [err, setErr] = useState<{ field?: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const name = `${first.trim()} ${last.trim()}`.trim();
    if (first.trim().length < 2 && name.length < 2) return setErr({ field: "name", text: "צריך שם" });
    setBusy(true);
    setErr(null);
    const r = await runner(updateLeadAction(lead.id, { name, phone, email: email.trim() }));
    setBusy(false);
    if (r.ok) onClose();
    else setErr({ field: r.field, text: r.error });
  }
  return (
    <form className="edit-contact" onSubmit={save}>
      <label className="fld">
        <span>שם פרטי</span>
        <input value={first} onChange={(e) => setFirst(e.target.value)} autoFocus aria-invalid={err?.field === "name"} />
      </label>
      <label className="fld">
        <span>שם משפחה</span>
        <input value={last} onChange={(e) => setLast(e.target.value)} />
      </label>
      <label className="fld">
        <span>טלפון</span>
        <input className="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={err?.field === "phone"} />
      </label>
      <label className="fld">
        <span>אימייל</span>
        <input className="ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={err?.field === "email"} />
      </label>
      {err && <p className="form-error">{err.text}</p>}
      <div className="row-btns">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "שומרים…" : "שמירת הפרטים"}
        </button>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          ביטול
        </button>
      </div>
    </form>
  );
}

function Details({ lead, projects, people, perms }: { lead: LeadCardData; projects: { id: string; name: string }[]; people: { id: string; name: string }[]; perms: { edit: boolean; assign: boolean } }) {
  const runner = useRunner();
  const created = new Date(lead.createdAt);
  const [editing, setEditing] = useState(false);
  return (
    <div className="panel sec">
      <div className="panel-head">
        <h2 className="h-sm">פרטי הלקוח</h2>
        {perms.edit && !editing && (
          <button type="button" className="btn sm" onClick={() => setEditing(true)}>
            <Icon name="note" />
            עריכת פרטים
          </button>
        )}
      </div>
      {editing && <EditContact lead={lead} onClose={() => setEditing(false)} />}
      <dl className="kv">
        <dt>טלפון</dt>
        <dd>
          <span className="ltr">{lead.phone}</span>
        </dd>
        <dt>אימייל</dt>
        <dd>{lead.email ? <span className="ltr">{lead.email}</span> : <span className="muted">לא נמסר</span>}</dd>
        <dt>מקור הגעה</dt>
        <dd>{lead.source}</dd>
        <dt>פרויקט</dt>
        <dd>
          {perms.edit ? (
            <select aria-label="פרויקט" value={lead.projectId} onChange={(e) => runner(updateLeadAction(lead.id, { projectId: e.target.value }))}>
              {!lead.projectId && <option value="">בוחרים פרויקט…</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : (
            lead.projectName
          )}
        </dd>
        <dt>סטטוס</dt>
        <dd>
          <StatusPill status={lead.status} sub={lead.sub} conf={lead.meetings.find((m) => m.status === "set" && m.confirmed && confDay(m.startAt, new Date(lead.renderedAt)))?.startAt ?? null} />
        </dd>
        <dt>מנהל לקוח</dt>
        <dd>
          {perms.assign ? (
            <select aria-label="מנהל לקוח" value={lead.ownerId ?? ""} onChange={(e) => runner(assignLeadAction(lead.id, e.target.value || null))}>
              <option value="">לא שויך</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : (
            (lead.ownerName ?? <span className="muted">לא שויך</span>)
          )}
        </dd>
        <dt>מתי לחזור</dt>
        <dd>
          {/* saved when leaving the field, not on every keystroke */}
          {perms.edit ? (
            <input
              key={lead.nextAt ?? "none"}
              type="date"
              aria-label="מתי לחזור"
              defaultValue={lead.nextAt ? iso(new Date(lead.nextAt)) : ""}
              onBlur={(e) => {
                const v = e.target.value;
                if (v !== (lead.nextAt ? iso(new Date(lead.nextAt)) : "")) runner(updateLeadAction(lead.id, { nextAt: v }));
              }}
            />
          ) : lead.nextAt ? (
            dayLabel(new Date(lead.nextAt))
          ) : (
            "—"
          )}
        </dd>
        <dt>נוצר</dt>
        <dd>
          {fD(created)}.{created.getFullYear()}, {fT(created)}
        </dd>
        <dt>אישור דיוור</dt>
        <dd className="say">
          {lead.consent ? (
            <span>
              יש אישור לקבל הודעות שיווק
              {lead.consentNote && <small>{lead.consentNote}</small>}
            </span>
          ) : (
            <span className="muted">אין אישור. אפשר לשלוח רק הודעות שאינן שיווק</span>
          )}
          {perms.edit &&
            (lead.consent ? (
              <Ask label="ביטול האישור" question="לבטל את האישור? בלי אישור לא יישלחו ללקוח הודעות שיווק." yes="כן, לבטל את האישור" onYes={() => runner(setConsentAction(lead.id, false))} />
            ) : (
              <Ask label="סימון שיש אישור" onYes={() => runner(setConsentAction(lead.id, true))} />
            ))}
        </dd>
        <dt>הסרה מדיוורים</dt>
        <dd className="say">
          {lead.optOut ? (
            <span className="out">
              יש בקשת הסרה. לא יישלח שום דיוור
              <small>{lead.optOut}</small>
            </span>
          ) : (
            <span className="muted">אין בקשת הסרה</span>
          )}
          {perms.edit &&
            (lead.optOut ? (
              <Ask label="ביטול ההסרה" question="לבטל את בקשת ההסרה? רק אם הלקוח ביקש לחזור לקבל דיוורים." yes="כן, לבטל את ההסרה" onYes={() => runner(setOptOutAction(lead.id, false))} />
            ) : (
              <Ask label="סימון בקשת הסרה" onYes={() => runner(setOptOutAction(lead.id, true))} />
            ))}
        </dd>
      </dl>
    </div>
  );
}

/** A small action next to a detail; with a question, it asks first. */
function Ask({ label, question, yes, onYes }: { label: string; question?: string; yes?: string; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  if (asking)
    return (
      <span className="ask" role="group" aria-label={label}>
        {question}
        <span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setAsking(false);
              onYes();
            }}
          >
            {yes ?? "כן"}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setAsking(false)}>
            לא
          </button>
        </span>
      </span>
    );
  return (
    <button type="button" className="link" onClick={() => (question ? setAsking(true) : onYes())}>
      {label}
    </button>
  );
}

function WaComposer({ lead, onSent }: { lead: SheetLead; onSent: (text: string) => void }) {
  const [text, setText] = useState("");
  const msgs = useMessages().ready(lead);
  return (
    <div className="cpane">
      <p className="window">
        <i />
        ההודעה נפתחת בוואטסאפ שלך, ונרשמת כאן בכרטיס
      </p>
      <div className="tpls">
        {msgs.map(([title, t]) => (
          <button key={title} type="button" className="tpl" onClick={() => setText(t)}>
            {title}
          </button>
        ))}
      </div>
      <textarea rows={3} placeholder={`כתבו הודעה ל${firstName(lead.name)}`} aria-label="הודעת וואטסאפ" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="crow">
        <span />
        {text.trim() ? (
          <a
            className="btn wa"
            href={waLink(lead.phoneRaw, text)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              onSent(text.trim());
              setText("");
            }}
          >
            <Icon name="send" />
            לפתוח בוואטסאפ
          </a>
        ) : (
          <button type="button" className="btn wa" disabled>
            <Icon name="send" />
            לפתוח בוואטסאפ
          </button>
        )}
      </div>
    </div>
  );
}

function NoteComposer({ onSave }: { onSave: (text: string) => Promise<{ ok: boolean }> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="cpane">
      <textarea rows={3} placeholder="כתבו הערה" aria-label="הערה" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="crow">
        <span />
        <button
          type="button"
          className="btn primary"
          disabled={!text.trim() || busy}
          onClick={async () => {
            setBusy(true);
            const r = await onSave(text.trim());
            setBusy(false);
            // the text stays when saving failed, so nothing typed is lost
            if (r.ok) setText("");
          }}
        >
          {busy ? "שומרים…" : "שמירת הערה"}
        </button>
      </div>
    </div>
  );
}

function TaskComposer({ leadId, people, canAssign, meId, defaultUser }: { leadId: string; people: { id: string; name: string }[]; canAssign: boolean; meId: string; defaultUser: string; onDone: () => void }) {
  const runner = useRunner();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<Due>(DEFAULT_DUE);
  const [userId, setUserId] = useState(canAssign ? defaultUser : meId);
  const [busy, setBusy] = useState(false);
  const when = dueInput(due);
  return (
    <div className="cpane">
      <textarea rows={2} placeholder="מה צריך לעשות?" aria-label="משימה" value={title} onChange={(e) => setTitle(e.target.value)} />
      <DueChooser value={due} onChange={setDue} />
      {canAssign && (
        <label className="fld">
          <span>למי</span>
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.id === meId ? " (אני)" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="crow">
        <span />
        <button
          type="button"
          className="btn primary"
          disabled={title.trim().length < 2 || !when || busy}
          onClick={async () => {
            if (!when) return;
            setBusy(true);
            const r = await runner(addTaskAction({ title, ...when, userId, leadId }));
            setBusy(false);
            if (r.ok) {
              setTitle("");
              setDue(DEFAULT_DUE);
            }
          }}
        >
          {busy ? "מוסיפים…" : "הוספת משימה"}
        </button>
      </div>
    </div>
  );
}
