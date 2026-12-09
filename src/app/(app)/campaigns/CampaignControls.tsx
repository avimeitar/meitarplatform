"use client";

import { useRouter } from "next/navigation";
import { startTransition, useOptimistic, useState } from "react";
import { setCampaignBudgetAction, setCampaignProjectAction, setCampaignStatusAction, syncCampaignsAction } from "@/app/actions/campaigns";
import { Icon } from "@/components/Icon";
import { useDrawer } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";

type RangeOption = { key: string; label: string };

/** The period of the numbers. It lives in the address, so a view can be shared. */
export function RangeSeg({ value, options, base, extra = "" }: { value: string; options: RangeOption[]; base: string; extra?: string }) {
  const router = useRouter();
  const [view, setView] = useOptimistic(value);
  return (
    <div className="seg" role="group" aria-label="תקופה">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          className={view === o.key ? "on" : ""}
          aria-pressed={view === o.key}
          onClick={() =>
            startTransition(() => {
              setView(o.key);
              const q = new URLSearchParams(extra);
              if (o.key !== "30") q.set("d", o.key);
              const s = q.toString();
              router.push(s ? `${base}?${s}` : base, { scroll: false });
            })
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SyncButton() {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await runner(syncCampaignsAction());
        setBusy(false);
      }}
    >
      <Icon name="repeat" />
      {busy ? "מעדכנים מפייסבוק…" : "עדכון מפייסבוק"}
    </button>
  );
}

export type CampaignBrief = { id: string; name: string; status: string; budget: string | null; published: boolean };

/** Publish (with a confirmation that says what it costs) or pause. */
export function StatusButton({ c, size = "sm" }: { c: CampaignBrief; size?: "sm" | "lg" }) {
  const runner = useRunner();
  const drawer = useDrawer();
  const [busy, setBusy] = useState(false);
  const cls = size === "sm" ? "btn sm" : "btn";
  if (c.status === "ACTIVE")
    return (
      <button
        type="button"
        className={cls}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await runner(setCampaignStatusAction(c.id, "PAUSED"));
          setBusy(false);
        }}
      >
        {busy ? "משהים…" : "השהיה"}
      </button>
    );
  if (c.status !== "PAUSED") return null;
  return (
    <button
      type="button"
      className={cls + " primary"}
      onClick={() => drawer.open({ title: c.published ? "הפעלת הקמפיין מחדש" : "פרסום הקמפיין", content: <PublishConfirm c={c} /> })}
    >
      {c.published ? "הפעלה" : "פרסום"}
    </button>
  );
}

function PublishConfirm({ c }: { c: CampaignBrief }) {
  const runner = useRunner();
  const drawer = useDrawer();
  const [busy, setBusy] = useState(false);
  return (
    <div className="sheet-body">
      <p>
        <b>{c.name}</b>
      </p>
      <p className="warn-line">
        <Icon name="alert" />
        <span>
          מהרגע הזה פייסבוק מריצים את המודעות ומחייבים את חשבון המודעות
          {c.budget ? <> עד <b>{c.budget}</b> ביום (בממוצע; ביום מסוים זה יכול להיות קצת יותר)</> : null}.
        </span>
      </p>
      {!c.published && <p className="muted">אם המודעות עוד בבדיקה של פייסבוק, הן יתחילו לרוץ כשהבדיקה תסתיים. בדרך כלל זה לוקח עד יום.</p>}
      <button
        type="button"
        className="btn primary full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await runner(setCampaignStatusAction(c.id, "ACTIVE"));
          setBusy(false);
          if (r.ok) drawer.close();
        }}
      >
        {busy ? "מפרסמים…" : c.published ? "להפעיל עכשיו" : "לפרסם עכשיו"}
      </button>
    </div>
  );
}

export function BudgetButton({ id, name, daily, symbol }: { id: string; name: string; daily: number | null; symbol: string }) {
  const drawer = useDrawer();
  if (daily === null) return null;
  return (
    <button type="button" className="btn" onClick={() => drawer.open({ title: "תקציב יומי", content: <BudgetForm id={id} name={name} daily={daily} symbol={symbol} /> })}>
      שינוי תקציב
    </button>
  );
}

function BudgetForm({ id, name, daily, symbol }: { id: string; name: string; daily: number; symbol: string }) {
  const runner = useRunner();
  const drawer = useDrawer();
  const [v, setV] = useState(String(daily));
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="sheet-body"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const n = Number(v);
        if (!Number.isFinite(n) || n < 1) return setErr("צריך לכתוב סכום");
        setErr("");
        setBusy(true);
        const r = await runner(setCampaignBudgetAction(id, n));
        setBusy(false);
        if (r.ok) drawer.close();
      }}
    >
      <p className="muted">{name}</p>
      <label className="fld">
        <span className="req">תקציב יומי ({symbol})</span>
        <input inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ""))} autoComplete="off" />
        <small>פייסבוק מחלקים את התקציב בין הימים: ביום מסוים ההוצאה יכולה להיות עד 75% יותר, ובממוצע השבועי היא לא עוברת את התקציב.</small>
      </label>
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

export function ProjectSelect({ id, value, projects }: { id: string; value: string | null; projects: { id: string; name: string }[] }) {
  const runner = useRunner();
  return (
    <label className="sel">
      <span className="sr">פרויקט</span>
      <select value={value ?? ""} onChange={(e) => runner(setCampaignProjectAction(id, e.target.value || null))}>
        <option value="">בלי פרויקט</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}
