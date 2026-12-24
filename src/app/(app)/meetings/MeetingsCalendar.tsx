"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { MeetingStatePill } from "@/components/crm/MeetingState";
import { useDrawer } from "@/components/ui/Overlays";
import { MS, type MeetingStatus } from "@/lib/crm/constants";
import { dayFull, fT, iso, pad, wall, WD } from "@/lib/crm/dates";
import { PERSON_COLORS } from "@/lib/crm/personColors";
import { formatPhone } from "@/lib/phone";

export type CalMeeting = {
  id: string;
  leadId: string | null;
  name: string;
  startAt: string;
  place: string;
  status: string;
  sub: string | null;
  confirmed: boolean;
  projectName: string;
  subject: string;
  setByName: string | null;
  hostName: string | null;
  /** who the meeting is with on our side: host, else whoever set it, else the rep's name from Fireberry */
  person: string;
  source: string;
  note: string;
  canEdit: boolean;
  phoneRaw: string;
  /** the colour of whoever booked it, and of the stripe (the same; -1: none) */
  tone: number;
  stripe: number;
};

export type CalendarProps = {
  mode: "day" | "week" | "month";
  /** the days shown, as Israel dates "2026-11-08"; for a month, every cell of the grid */
  days: string[];
  /** month view: "2026-11", to mute the days of the months around it */
  month?: string;
  todayKey: string;
  meetings: CalMeeting[];
  startHour: number;
  endHour: number;
  /** a day of the whole team: one column per person */
  byPerson: boolean;
  dayHref: Record<string, string>;
  /** colour each meeting by its person instead of its status */
  byColor?: boolean;
};

/** a meeting's colours, by its person: fill, text, and the stripe of whoever booked it */
function personStyle(m: CalMeeting): React.CSSProperties | undefined {
  const c = PERSON_COLORS[m.tone];
  if (!c) return undefined;
  const s = PERSON_COLORS[m.stripe] ?? c;
  return { ["--pc-bg" as string]: c.bg, ["--pc-ink" as string]: c.ink, ["--pc-bd" as string]: s.bd };
}
/** the day after a day key, as a key */
function nextKey(k: string): string {
  const d = parseKey(k);
  d.setDate(d.getDate() + 1);
  return iso(d);
}
/** A meeting today or tomorrow that is still to happen: has the client confirmed coming? Other meetings: no mark. */
function confirmation(m: CalMeeting, todayKey: string, now: number | null): "yes" | "no" | null {
  if (m.status !== "set" || (now !== null && stale(m, now))) return null;
  const k = keyOf(m);
  if (k !== todayKey && k !== nextKey(todayKey)) return null;
  return m.confirmed ? "yes" : "no";
}
/** class names: by status, or by person with the status as a mark */
function evClass(base: string, m: CalMeeting, byColor: boolean | undefined, now: number | null, todayKey: string) {
  const st = MS[m.status as MeetingStatus]?.c ?? "";
  const ok = m.confirmed && m.status === "set" ? " ok" : "";
  const late = now !== null && stale(m, now) ? " stale" : "";
  const cf = confirmation(m, todayKey, now);
  return base + " " + st + ok + late + (cf ? " cf-" + cf : "") + (byColor && m.tone >= 0 ? " pc" : "");
}
/** the mark itself: a tag on the meeting */
function ConfirmTag({ m, todayKey, now, short }: { m: CalMeeting; todayKey: string; now: number | null; short?: boolean }) {
  const cf = confirmation(m, todayKey, now);
  if (!cf) return null;
  return (
    <em className={"cf-tag " + cf}>
      {cf === "yes" ? <Icon name="cc" /> : <Icon name="alert" />}
      {short ? null : cf === "yes" ? "אישר/ה הגעה" : "עוד לא אישר/ה"}
    </em>
  );
}

/** pixels per hour: a day has room for more detail in each meeting */
const hourPx = (mode: CalendarProps["mode"]) => (mode === "day" ? 76 : 56);
/** a meeting fills an hour on the calendar */
const LENGTH = 60;

const minutes = (m: CalMeeting) => {
  const w = wall(new Date(m.startAt));
  return w.getHours() * 60 + w.getMinutes();
};
const keyOf = (m: CalMeeting) => iso(new Date(m.startAt));
const parseKey = (k: string) => {
  const [y, mo, d] = k.split("-").map(Number);
  return new Date(y, mo - 1, d);
};

type Placed = { m: CalMeeting; top: number; lane: number; lanes: number };

/** Meetings that overlap sit side by side; each group gets as many lanes as it needs. */
function place(list: CalMeeting[], startHour: number, px: number): Placed[] {
  const items = list.map((m) => ({ m, s: minutes(m), e: minutes(m) + LENGTH, lane: 0, lanes: 1 })).sort((a, b) => a.s - b.s || a.m.name.localeCompare(b.m.name, "he"));
  const out: Placed[] = [];
  let group: typeof items = [];
  let groupEnd = -1;
  const flush = () => {
    const ends: number[] = [];
    for (const it of group) {
      let i = ends.findIndex((end) => end <= it.s);
      if (i < 0) {
        i = ends.length;
        ends.push(it.e);
      } else ends[i] = it.e;
      it.lane = i;
    }
    for (const it of group) out.push({ m: it.m, top: (it.s - startHour * 60) * px, lane: it.lane, lanes: ends.length });
    group = [];
  };
  for (const it of items) {
    if (group.length && it.s >= groupEnd) flush();
    group.push(it);
    groupEnd = Math.max(groupEnd, it.e);
  }
  if (group.length) flush();
  return out;
}

function describe(m: CalMeeting): string {
  const parts = [fT(new Date(m.startAt)), m.name, m.projectName || m.subject, m.place, m.person, MS[m.status as MeetingStatus]?.l ?? m.status];
  if (m.status === "set") parts.push(m.confirmed ? "הגעה אושרה" : "הגעה לא אושרה");
  return parts.filter(Boolean).join(", ");
}

function stale(m: CalMeeting, now: number) {
  return m.status === "set" && new Date(m.startAt).getTime() < now;
}

export function MeetingsCalendar(p: CalendarProps) {
  const drawer = useDrawer();
  const [now, setNow] = useState<number | null>(null);
  // the time is only known in the browser: the "now" line and past slots wait for it
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const byDay = useMemo(() => {
    const map = new Map<string, CalMeeting[]>();
    for (const m of p.meetings) {
      const k = keyOf(m);
      map.set(k, [...(map.get(k) ?? []), m]);
    }
    return map;
  }, [p.meetings]);

  // the calendar is for viewing: a meeting shows its details, with a way to the meetings screen to change it
  function open(m: CalMeeting) {
    drawer.open({ title: m.name, content: <MeetingPeek m={m} /> });
  }

  if (p.mode === "month") return <MonthGrid {...p} byDay={byDay} open={open} />;

  // the columns: days, or (a team's day) the people meeting clients that day
  const day0 = p.days[0];
  const columns: { key: string; title: string; sub: string; day: string; list: CalMeeting[] }[] = p.byPerson
    ? [...new Set((byDay.get(day0) ?? []).map((m) => m.person))]
        .map((person) => ({ person, list: (byDay.get(day0) ?? []).filter((m) => m.person === person) }))
        .sort((a, b) => b.list.length - a.list.length || a.person.localeCompare(b.person, "he"))
        .map(({ person, list }) => ({ key: person, title: person, sub: list.length === 1 ? "פגישה אחת" : `${list.length} פגישות`, day: day0, list }))
    : p.days.map((k) => {
        const d = parseKey(k);
        const list = byDay.get(k) ?? [];
        return { key: k, title: WD[d.getDay()], sub: `${d.getDate()}.${d.getMonth() + 1}`, day: k, list };
      });

  return (
    <TimeGrid
      {...p}
      columns={columns}
      now={now}
      open={open}
      empty={p.byPerson ? false : p.mode === "day" && !(byDay.get(day0) ?? []).length}
    />
  );
}

function TimeGrid({
  mode,
  startHour,
  endHour,
  todayKey,
  columns,
  now,
  open,
  dayHref,
  byPerson,
  empty,
  byColor,
}: CalendarProps & {
  columns: { key: string; title: string; sub: string; day: string; list: CalMeeting[] }[];
  now: number | null;
  open: (m: CalMeeting) => void;
  empty: boolean;
}) {
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const HOUR_PX = hourPx(mode);
  const PX = HOUR_PX / 60;
  const height = hours.length * HOUR_PX;
  // on a phone the week shows one day at a time: today, or the first day with meetings
  const initial = columns.find((c) => c.day === todayKey)?.key ?? columns.find((c) => c.list.length)?.key ?? columns[0]?.key;
  const [sel, setSel] = useState(initial);
  useEffect(() => setSel(initial), [initial]);
  const strip = mode === "week" && !byPerson;
  const wrap = useRef<HTMLDivElement>(null);

  const nowTop = (() => {
    if (now === null) return null;
    const w = wall(new Date(now));
    const t = (w.getHours() * 60 + w.getMinutes() - startHour * 60) * PX;
    return t >= 0 && t <= height ? t : null;
  })();
  const showsToday = columns.some((c) => c.day === todayKey);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = () => {
      if (window.innerWidth <= 760) return void (el.style.maxHeight = "");
      // measured from the top of the page, so it fits the screen when the page is at the top
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.maxHeight = Math.max(420, window.innerHeight - top - 16) + "px";
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  // on a computer the hours scroll inside the calendar: start a little before now
  const scrolled = useRef(false);
  useEffect(() => {
    const el = wrap.current;
    if (!el || scrolled.current || nowTop === null || !showsToday) return;
    scrolled.current = true;
    if (el.scrollHeight > el.clientHeight && nowTop > el.clientHeight - 120) el.scrollTop = nowTop - 120;
  }, [nowTop, showsToday]);

  return (
    <div className={"cal cal-" + mode + (byPerson ? " by-person" : "")}>
      {strip && (
        <div className="cal-strip" role="tablist" aria-label="יום בשבוע">
          {columns.map((c) => (
            <button key={c.key} type="button" role="tab" aria-selected={c.key === sel} className={(c.key === sel ? "on" : "") + (c.day === todayKey ? " today" : "")} onClick={() => setSel(c.key)}>
              <b>{c.day === todayKey ? "היום" : c.title}</b>
              <small>{c.sub}</small>
              {c.list.length ? <em>{c.list.length}</em> : null}
            </button>
          ))}
        </div>
      )}
      <div className="cal-wrap" ref={wrap}>
        <div className="cal-grid" style={{ ["--cols" as string]: columns.length || 1 }}>
          <div className="cal-h corner" aria-hidden="true" />
          {columns.map((c) => (
            <div key={c.key} className={"cal-h" + (c.day === todayKey && !byPerson ? " today" : "") + (c.key === sel ? " sel" : "")}>
              {byPerson ? (
                <>
                  <b>{c.title}</b>
                  <small>{c.sub}</small>
                </>
              ) : (
                <Link href={dayHref[c.day] ?? "#"} className="cal-hlink" aria-label={`${c.title} ${c.sub}, תצוגת יום`}>
                  <b>{c.title}</b>
                  <small>{c.sub}</small>
                  {mode === "week" && c.list.length ? <em>{c.list.length}</em> : null}
                </Link>
              )}
            </div>
          ))}
          <div className="cal-hours" style={{ height }} aria-hidden="true">
            {hours.map((h) => (
              <span key={h} style={{ height: HOUR_PX }}>
                {pad(h)}:00
              </span>
            ))}
          </div>
          {columns.map((c) => (
            <div
              key={c.key}
              className={"cal-col" + (c.day === todayKey && !byPerson ? " today" : "") + (c.key === sel ? " sel" : "")}
              style={{ height, ["--hour" as string]: HOUR_PX + "px" }}
            >
              {place(c.list, startHour, PX).map(({ m, top, lane, lanes }) => (
                <button
                  key={m.id}
                  type="button"
                  className={evClass("cev", m, byColor, now, todayKey)}
                  style={{
                    ...(byColor ? personStyle(m) : {}),
                    top: Math.max(0, top),
                    height: LENGTH * PX - 3,
                    insetInlineStart: `calc(${lane} * (100% - 6px) / ${lanes} + 3px)`,
                    width: `calc((100% - 6px) / ${lanes} - 2px)`,
                  }}
                  title={describe(m)}
                  aria-label={describe(m)}
                  onClick={() => open(m)}
                >
                  <b>
                    <ConfirmTag m={m} todayKey={todayKey} now={now} short={mode !== "day" || lanes > 2} />
                    {m.confirmed && m.status === "set" && !confirmation(m, todayKey, now) ? <Icon name="cc" className="ev-ok" /> : null}
                    {lanes < 3 && <span className="ev-t">{fT(new Date(m.startAt))} </span>}
                    {m.name}
                  </b>
                  <span>{[m.projectName || m.subject, mode === "day" || lanes === 1 ? m.place : ""].filter(Boolean).join(" · ")}</span>
                  {(mode === "day" && !byPerson) || lanes === 1 ? <span className="ev-p">{m.setByName ?? m.person}</span> : null}
                </button>
              ))}
              {c.day === todayKey && nowTop !== null && <div className="cal-now" style={{ top: nowTop }} aria-hidden="true" />}
            </div>
          ))}
        </div>
      </div>
      {empty && <p className="cal-empty">אין פגישות ביום הזה.</p>}
    </div>
  );
}

function MonthGrid({ days, month, todayKey, byDay, open, dayHref, byColor }: CalendarProps & { byDay: Map<string, CalMeeting[]>; open: (m: CalMeeting) => void }) {
  return (
    <div className="cal-wrap">
      <div className="cal-month">
        {WD.map((w) => (
          <div key={w} className="mh">
            {w}
          </div>
        ))}
        {days.map((k) => {
          const d = parseKey(k);
          const list = (byDay.get(k) ?? []).sort((a, b) => minutes(a) - minutes(b));
          const out = month && k.slice(0, 7) !== month;
          return (
            <div key={k} className={"mcell" + (k === todayKey ? " today" : "") + (out ? " out" : "") + (d.getDay() === 6 ? " sat" : "")}>
              <Link className="mnum" href={dayHref[k] ?? "#"} aria-label={`${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}, ${list.length ? `${list.length} פגישות` : "אין פגישות"}`}>
                <span>{d.getDate()}</span>
                {list.length ? <em>{list.length}</em> : null}
              </Link>
              <div className="mlist">
                {list.slice(0, 3).map((m) => (
                  <button key={m.id} type="button" className={evClass("mev", m, byColor, null, todayKey)} style={byColor ? personStyle(m) : undefined} title={describe(m)} aria-label={describe(m)} onClick={() => open(m)}>
                    <ConfirmTag m={m} todayKey={todayKey} now={null} short />
                    <span className="ev-t">{fT(new Date(m.startAt))}</span> {m.name}
                  </button>
                ))}
                {list.length > 3 && (
                  <Link className="mmore" href={dayHref[k] ?? "#"}>
                    ועוד {list.length - 3}
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A meeting's details, read only. Changing it happens on its card, on the meetings screen. */
function MeetingPeek({ m }: { m: CalMeeting }) {
  const drawer = useDrawer();
  const start = new Date(m.startAt);
  return (
    <div className="sheet-body peek">
      <p className="peek-when">
        <b>
          {dayFull(start)} בשעה {fT(start)}
        </b>
        <MeetingStatePill status={m.status} confirmed={m.confirmed} sub={m.sub} startAt={m.startAt} />
      </p>
      <dl className="kv">
        <dt>איפה</dt>
        <dd>{m.place || "משרד"}</dd>
        {(m.projectName || m.subject) && (
          <>
            <dt>{m.projectName ? "פרויקט" : "נושא"}</dt>
            <dd>{m.projectName || m.subject}</dd>
          </>
        )}
        <dt>נפגשים עם</dt>
        <dd>{m.hostName ?? <span className="muted">לא נקבע</span>}</dd>
        <dt>נקבעה ע״י</dt>
        <dd>{m.setByName ?? <span className="muted">לא ידוע</span>}</dd>
        {m.phoneRaw && (
          <>
            <dt>טלפון</dt>
            <dd>
              <a className="ltr" href={`tel:${m.phoneRaw}`}>
                {formatPhone(m.phoneRaw)}
              </a>
            </dd>
          </>
        )}
        {m.source && (
          <>
            <dt>מקור הגעה</dt>
            <dd>{m.source}</dd>
          </>
        )}
      </dl>
      {m.note && <p className="peek-note">{m.note}</p>}
      <div className="peek-acts">
        {/* the window closes as the card opens */}
        <Link className="btn primary" href={`/meetings/${m.id}`} onClick={drawer.close}>
          <Icon name="cal" />
          {m.canEdit ? "לעריכה בכרטיס הפגישה" : "לכרטיס הפגישה"}
        </Link>
        {m.leadId && (
          <Link className="btn ghost" href={`/leads/${m.leadId}`} onClick={drawer.close}>
            <Icon name="users" />
            לכרטיס הלקוח
          </Link>
        )}
      </div>
    </div>
  );
}
