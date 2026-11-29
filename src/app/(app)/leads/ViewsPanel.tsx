"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteViewAction, renameViewAction, saveViewAction, updateViewAction } from "@/app/actions/views";
import { Icon } from "@/components/Icon";
import { useDrawer } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";

export type ViewItem = { key: string; label: string; href: string; count: number | null; active: boolean; note?: string | null };
export type ViewGroups = { builtIns: ViewItem[]; mine: ViewItem[]; team: ViewItem[]; people: { id: string; name: string; items: ViewItem[] }[] };

/** The views of the clients list: a column on a wide screen, a button that opens the same list on a phone. */
export function ViewsPanel({ groups, current }: { groups: ViewGroups; current: string }) {
  const drawer = useDrawer();
  return (
    <>
      <aside className="vpanel" aria-label="תצוגות">
        <ViewsList groups={groups} />
      </aside>
      <button type="button" className="vpick" onClick={() => drawer.open({ title: "תצוגות", content: <ViewsList groups={groups} inDrawer /> })}>
        <Icon name="list" />
        <span>
          תצוגה: <b>{current}</b>
        </span>
        <Icon name="chev" />
      </button>
    </>
  );
}

function ViewsList({ groups, inDrawer }: { groups: ViewGroups; inDrawer?: boolean }) {
  const drawer = useDrawer();
  const [q, setQ] = useState("");
  const match = (i: ViewItem) => !q.trim() || i.label.includes(q.trim());
  const list = (items: ViewItem[]) =>
    items.filter(match).map((i) => (
      <li key={i.key}>
        <Link className={"vitem" + (i.active ? " on" : "")} href={i.href} aria-current={i.active ? "page" : undefined} onClick={() => inDrawer && drawer.close()}>
          <span>
            {i.label}
            {i.note && <small>{i.note}</small>}
          </span>
          {i.count !== null && <b>{i.count}</b>}
        </Link>
      </li>
    ));
  const section = (title: string, items: ViewItem[], empty?: string) => {
    const shown = list(items);
    if (!shown.length && (q || !empty)) return null;
    return (
      <div className="vsec">
        <h3>{title}</h3>
        {shown.length ? <ul>{shown}</ul> : <p className="muted">{empty}</p>}
      </div>
    );
  };
  return (
    <div className="vlist">
      <label className="vsearch">
        <Icon name="search" />
        <span className="sr">חיפוש תצוגות</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="חיפוש תצוגות" />
      </label>
      {section("התצוגות שלי", groups.mine, "אחרי סינון, ״שמירה כתצוגה״ שומר אותה כאן.")}
      {section("של הצוות", groups.team)}
      {section("מובנות", groups.builtIns)}
      {groups.people.some((p) => p.items.some(match)) && (
        <div className="vsec">
          <h3>לפי נציג</h3>
          {groups.people.map((p) => {
            const shown = list(p.items);
            if (!shown.length) return null;
            return (
              <details key={p.id} className="vfolder" open={!!q || p.items.some((i) => i.active)}>
                <summary>
                  <Icon name="chev" />
                  {p.name}
                </summary>
                <ul>{shown}</ul>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Person = { id: string; name: string };

/** "שמירה כתצוגה": a name, and (for a manager) who sees it. */
export function SaveView({ params, manager, people }: { params: Record<string, string>; manager: boolean; people: Person[] }) {
  const drawer = useDrawer();
  return (
    <button type="button" className="btn sm" onClick={() => drawer.open({ title: "שמירה כתצוגה", content: <SaveForm params={params} manager={manager} people={people} /> })}>
      <Icon name="plus" />
      שמירה כתצוגה
    </button>
  );
}

function SaveForm({ params, manager, people }: { params: Record<string, string>; manager: boolean; people: Person[] }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const router = useRouter();
  const [name, setName] = useState("");
  const [share, setShare] = useState<"me" | "team" | "user">("me");
  const [forUserId, setForUserId] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="sheet-body"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setErr("");
        if (name.trim().length < 2) return setErr("צריך לתת שם לתצוגה");
        if (share === "user" && !forUserId) return setErr("צריך לבחור למי התצוגה");
        setBusy(true);
        const r = await runner(saveViewAction({ name, share, forUserId: forUserId || null, params }));
        setBusy(false);
        if (r.ok && r.data) {
          drawer.close();
          router.push(r.data.href);
        }
      }}
    >
      <label className="fld">
        <span className="req">שם התצוגה</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={50} placeholder="למשל: המשכי טיפול של מטרו רעננה" autoFocus autoComplete="off" />
      </label>
      {manager && (
        <fieldset className="vshare">
          <legend>מי רואה אותה</legend>
          <label className="check">
            <input type="radio" name="share" checked={share === "me"} onChange={() => setShare("me")} />
            <span>רק אני</span>
          </label>
          <label className="check">
            <input type="radio" name="share" checked={share === "team"} onChange={() => setShare("team")} />
            <span>כל הצוות (כל נציג רואה בה את הלקוחות שלו)</span>
          </label>
          <label className="check">
            <input type="radio" name="share" checked={share === "user"} onChange={() => setShare("user")} />
            <span>נציג אחד, על הלקוחות שלו</span>
          </label>
          {share === "user" && (
            <label className="fld">
              <span className="sr">איזה נציג</span>
              <select value={forUserId} onChange={(e) => setForUserId(e.target.value)}>
                <option value="">בוחרים נציג</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      )}
      {err && (
        <p className="form-error" role="alert">
          {err}
        </p>
      )}
      <button type="submit" className="btn primary full" disabled={busy}>
        {busy ? "שומרים…" : "שמירה"}
      </button>
    </form>
  );
}

/** On an open saved view: update it to what is on screen, rename it, or delete it. */
export function ViewActions({ id, name, canEdit, dirty, params, note }: { id: string; name: string; canEdit: boolean; dirty: boolean; params: Record<string, string>; note: string | null }) {
  const runner = useRunner();
  const router = useRouter();
  const drawer = useDrawer();
  return (
    <div className="svbar">
      <span>
        תצוגה: <b>{name}</b>
        {note && <small className="muted"> · {note}</small>}
      </span>
      {canEdit && dirty && (
        <button
          type="button"
          className="btn sm primary"
          onClick={async () => {
            const r = await runner(updateViewAction(id, params));
            if (r.ok && r.data) router.push(r.data.href);
          }}
        >
          עדכון התצוגה
        </button>
      )}
      {canEdit && (
        <>
          <button type="button" className="btn sm ghost" onClick={() => drawer.open({ title: "שינוי שם", content: <RenameForm id={id} name={name} /> })}>
            שינוי שם
          </button>
          <button type="button" className="btn sm ghost" onClick={() => drawer.open({ title: "מחיקת התצוגה", content: <DeleteConfirm id={id} name={name} /> })}>
            מחיקה
          </button>
        </>
      )}
    </div>
  );
}

function RenameForm({ id, name }: { id: string; name: string }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const [v, setV] = useState(name);
  return (
    <form
      className="sheet-body"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await runner(renameViewAction(id, v));
        if (r.ok) drawer.close();
      }}
    >
      <label className="fld">
        <span>שם התצוגה</span>
        <input value={v} onChange={(e) => setV(e.target.value)} maxLength={50} autoFocus />
      </label>
      <button type="submit" className="btn primary full">
        שמירה
      </button>
    </form>
  );
}

function DeleteConfirm({ id, name }: { id: string; name: string }) {
  const drawer = useDrawer();
  const runner = useRunner();
  const router = useRouter();
  return (
    <div className="sheet-body">
      <p className="confirm-q">למחוק את התצוגה ״{name}״?</p>
      <p className="muted">הלקוחות לא משתנים. רק התצוגה נמחקת, גם אצל מי שהיא שותפה איתו.</p>
      <button type="button" className="bigbtn light" onClick={drawer.close}>
        לא, לחזור
      </button>
      <button
        type="button"
        className="bigbtn danger"
        onClick={async () => {
          const r = await runner(deleteViewAction(id));
          if (r.ok) {
            drawer.close();
            router.push("/leads");
          }
        }}
      >
        <Icon name="x" />
        כן, למחוק
      </button>
    </div>
  );
}
