"use client";

import Link from "next/link";
import { useState } from "react";
import { taskDoneAction, taskStateAction, updateTaskAction } from "@/app/actions/leads";
import { Icon } from "@/components/Icon";
import { useLists } from "@/components/ShellData";
import { useRunner } from "@/components/ui/useRunner";
import { TASK_STATE_ORDER, TASK_STATES, type TaskState } from "@/lib/crm/constants";
import { Due } from "./bits";

export type TaskItem = { id: string; title: string; dueAt: string; done: boolean; state?: TaskState; leadId: string | null; leadName: string | null; userName: string | null };

/** פתוחה, בטיפול, הושלמה, בוטלה: a compact choice next to the task. */
function TaskStateSelect({ id, state }: { id: string; state: TaskState }) {
  const runner = useRunner();
  const names = useLists().task;
  return (
    <label className={"tsel " + TASK_STATES[state].c}>
      <span className="sr">סטטוס המשימה</span>
      <select value={state} onChange={(e) => e.target.value !== state && runner(taskStateAction(id, e.target.value))}>
        {TASK_STATE_ORDER.map((s) => (
          <option key={s} value={s}>
            {names[s]}
          </option>
        ))}
      </select>
    </label>
  );
}

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** The task's words and time, changed in place. */
function TaskEdit({ t, onClose }: { t: TaskItem; onClose: () => void }) {
  const runner = useRunner();
  const due = new Date(t.dueAt);
  const [title, setTitle] = useState(t.title);
  const [day, setDay] = useState(dayOf(due));
  const [time, setTime] = useState(`${two(due.getHours())}:${two(due.getMinutes())}`);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const r = await runner(updateTaskAction(t.id, title, day, time));
    setBusy(false);
    if (r.ok) onClose();
  }
  return (
    <form
      className="task-edit"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} aria-label="מה המשימה" autoFocus />
      <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="יום" />
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="שעה" step={300} />
      <button type="submit" className="btn primary sm" disabled={busy || !title.trim()}>
        {busy ? "שומרים…" : "שמירה"}
      </button>
      <button type="button" className="btn ghost sm" onClick={onClose}>
        ביטול
      </button>
    </form>
  );
}

/** The row is the tap target for "done". A task done a moment ago stays where it was (struck through) so the list doesn't jump. */
export function TaskList({ tasks, showUser = false, empty = "אין משימות." }: { tasks: TaskItem[]; showUser?: boolean; empty?: string }) {
  const runner = useRunner();
  const names = useLists().task;
  const [editing, setEditing] = useState<string | null>(null);
  if (!tasks.length) return <p className="empty">{empty}</p>;
  return (
    <ul className="tlist">
      {tasks.map((t) => {
        const state = t.state ?? (t.done ? "done" : "open");
        return (
          <li key={t.id}>
            <label className="trow">
              <input type="checkbox" checked={t.done} onChange={(e) => runner(taskDoneAction(t.id, e.target.checked))} aria-label={`סימון ${t.title} כבוצעה`} />
              <div className="t-main">
                <span className={t.done ? "t-done" : ""}>{t.title}</span>
                <small>
                  {t.done ? <span className="due">{names[state]}</span> : <Due at={t.dueAt} />}
                  {t.leadName ? ` · ${t.leadName}` : ""}
                  {showUser && t.userName ? ` · ${t.userName}` : ""}
                </small>
              </div>
              {t.leadId && (
                <Link className="link" href={`/leads/${t.leadId}`} onClick={(e) => e.stopPropagation()}>
                  לכרטיס
                </Link>
              )}
            </label>
            {!t.done && (
              <button type="button" className="icon-btn t-edit" title="עריכת המשימה" aria-label={`עריכת ${t.title}`} onClick={() => setEditing(editing === t.id ? null : t.id)}>
                <Icon name="note" />
              </button>
            )}
            <TaskStateSelect id={t.id} state={state} />
            {editing === t.id && <TaskEdit t={t} onClose={() => setEditing(null)} />}
          </li>
        );
      })}
    </ul>
  );
}
