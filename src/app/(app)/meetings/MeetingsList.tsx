"use client";

import Link from "next/link";
import { useState } from "react";
import { ColumnPicker } from "@/components/ui/ColumnPicker";
import { Icon } from "@/components/Icon";
import { MeetingStateSelect } from "@/components/crm/MeetingState";
import { nOf, Owner } from "@/components/crm/bits";
import { useLeadSheets } from "@/components/crm/Sheets";
import { dayFull, fT, iso } from "@/lib/crm/dates";

export type MeetingRowData = { id: string; leadId: string | null; leadName: string; phoneRaw: string; projectName: string; subject: string; startAt: string; place: string; status: string; sub: string | null; confirmed: boolean; setByName: string | null; hostName: string | null; canEdit: boolean };

export function NewMeetingButton() {
  const sheets = useLeadSheets();
  return (
    <button type="button" className="btn primary" onClick={() => sheets.newMeeting()}>
      <Icon name="plus" />
      פגישה חדשה
    </button>
  );
}

const COLS: { key: string; label: string; fixed?: boolean; val: (m: MeetingRowData) => string }[] = [
  { key: "time", label: "שעה", val: (m) => m.startAt },
  { key: "lead", label: "לקוח", fixed: true, val: (m) => m.leadName },
  { key: "project", label: "פרויקט", val: (m) => m.projectName },
  { key: "place", label: "מקום", val: (m) => m.place },
  { key: "setBy", label: "נקבעה ע״י", val: (m) => m.setByName ?? "" },
  { key: "host", label: "נפגשים עם", val: (m) => m.hostName ?? "" },
  { key: "status", label: "סטטוס", val: (m) => m.status },
];

/** A column name that sorts the meetings of each day. */
function Th({ col, sort, set }: { col: (typeof COLS)[number]; sort: { key: string; dir: 1 | -1 }; set: (s: { key: string; dir: 1 | -1 }) => void }) {
  const on = sort.key === col.key;
  return (
    <th data-col={col.key} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button type="button" className={"th-sort" + (on ? " on" : "")} style={{ background: "none", border: 0, padding: 0, font: "inherit" }} onClick={() => set({ key: col.key, dir: on ? (sort.dir === 1 ? -1 : 1) : 1 })}>
        {col.label}
        <span className="arr" aria-hidden="true">
          {on ? (sort.dir === 1 ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );
}

export function MeetingsList({ rows, hidden = [] }: { rows: MeetingRowData[]; hidden?: string[] }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "time", dir: 1 });
  if (!rows.length)
    return (
      <div className="panel">
        <p className="empty">אין פגישות כאן.</p>
      </div>
    );
  const days: { key: string; date: Date; list: MeetingRowData[] }[] = [];
  for (const m of rows) {
    const d = new Date(m.startAt);
    const k = iso(d);
    let g = days.find((x) => x.key === k);
    if (!g) days.push((g = { key: k, date: d, list: [] }));
    g.list.push(m);
  }
  // the days stay in order; within a day, the meetings follow the column chosen
  const by = COLS.find((c) => c.key === sort.key) ?? COLS[0];
  for (const g of days) g.list.sort((a, b) => sort.dir * by.val(a).localeCompare(by.val(b), "he") || a.startAt.localeCompare(b.startAt));
  return (
    <>
    <div className="cols-bar">
      <ColumnPicker table="meetings" columns={COLS} hidden={hidden} />
    </div>
    <div className="table-wrap">
      <table className="mtable" data-cols="meetings">
        <thead>
          <tr>
            {COLS.map((c) => (
              <Th key={c.key} col={c} sort={sort} set={setSort} />
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((g) => [
            <tr key={g.key} className="grp">
              <td colSpan={7}>
                <div className="grp-h">
                  <span>{dayFull(g.date)}</span>
                  <small>{nOf(g.list.length, "פגישה אחת", "פגישות")}</small>
                </div>
              </td>
            </tr>,
            ...g.list.map((m) => (
              <tr key={m.id} className={m.hostName ? undefined : "no-host"}>
                <td className="c-time" data-col="time">{fT(new Date(m.startAt))}</td>
                <td className="c-lead" data-col="lead">
                  {/* the meeting card: its own page, with the client one click further */}
                  <Link className="lk" href={`/meetings/${m.id}`}>
                    <b>{m.leadName}</b>
                    <small>{[m.projectName, m.subject && m.subject !== m.projectName ? m.subject : "", m.place].filter(Boolean).join(", ")}</small>
                  </Link>
                </td>
                <td className="c-proj" data-col="project">{m.projectName}</td>
                <td className="c-place" data-col="place">{m.place || <span className="muted">—</span>}</td>
                <td className="c-set" data-col="setBy">
                  <Owner name={m.setByName} />
                </td>
                <td className="c-host" data-col="host">
                  <Owner name={m.hostName} />
                </td>
                <td className="c-st" data-col="status">
                  <MeetingStateSelect m={m} disabled={!m.canEdit} />
                </td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </div>
    </>
  );
}
