"use client";

import { useState } from "react";
import { addTaskAction } from "@/app/actions/leads";
import { Icon } from "@/components/Icon";
import { LeadPicker, type PickedLead } from "@/components/crm/LeadPicker";
import { useDrawer } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";
import { DEFAULT_DUE, DueChooser, dueInput, type Due } from "@/components/crm/DueChooser";

function TaskForm({ people, meId, canAssign }: { people: { id: string; name: string }[]; meId: string; canAssign: boolean }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<Due>(DEFAULT_DUE);
  const [userId, setUserId] = useState(meId);
  const [lead, setLead] = useState<PickedLead | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (title.trim().length < 2) return setError("צריך לכתוב מה לעשות");
    const when = dueInput(due);
    if (!when) return setError("צריך לכתוב בעוד כמה דקות או שעות");
    setBusy(true);
    const r = await runner(addTaskAction({ title, ...when, userId, leadId: lead?.id }));
    setBusy(false);
    if (r.ok) drawer.close();
    else setError(r.error);
  }
  return (
    <form onSubmit={submit} noValidate>
      <label className="fld">
        <span className="req">מה צריך לעשות?</span>
        <textarea rows={2} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <LeadPicker value={lead} onChange={setLead} label="לאיזה לקוח (לא חובה)" />
      <DueChooser value={due} onChange={setDue} label="עד מתי" />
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
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <footer>
        <button type="button" className="btn ghost" onClick={drawer.close}>
          ביטול
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "מוסיפים…" : "הוספת משימה"}
        </button>
      </footer>
    </form>
  );
}

export function NewTaskButton(props: { people: { id: string; name: string }[]; meId: string; canAssign: boolean }) {
  const drawer = useDrawer();
  return (
    <button type="button" className="btn primary" onClick={() => drawer.open({ title: props.canAssign ? "משימה חדשה" : "משימה חדשה לעצמי", content: <TaskForm {...props} /> })}>
      <Icon name="plus" />
      {props.canAssign ? "משימה חדשה" : "משימה"}
    </button>
  );
}
