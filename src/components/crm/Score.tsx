import { HOT_FROM, COLD_BELOW, LEVELS, isScoreLevel } from "@/lib/crm/score";

export type ScoreView = { level: string; points: number; reasons: string[]; nextStep: string | null };

/** 🔥 חם, 🌤 פושר, ❄️ קר: the client's level as a small pill. Nothing for a closed client. */
export function ScorePill({ level, points }: { level: string | null | undefined; points?: number }) {
  if (!level || !isScoreLevel(level) || level === "closed") return null;
  const L = LEVELS[level];
  return (
    <span className={"sc-pill " + L.c} title={points !== undefined && level !== "unknown" ? `${points} מתוך 100` : undefined}>
      {level === "unknown" ? "אין מספיק מידע" : `${L.icon} ${L.l}`}
    </span>
  );
}

/** On the lead card: the level, why, and what to do next. */
export function ScorePanel({ s }: { s: ScoreView | null }) {
  if (!s || !isScoreLevel(s.level) || s.level === "closed") return null;
  return (
    <div className={"panel sc-panel " + LEVELS[s.level].c}>
      <div className="panel-head" style={{ marginBottom: 6 }}>
        <h2 className="h-sm">רמת הלקוח</h2>
        <ScorePill level={s.level} points={s.points} />
      </div>
      {s.level !== "unknown" && (
        <div className="sc-meter" aria-label={`${s.points} מתוך 100`}>
          <span style={{ width: `${s.points}%` }} />
          <i style={{ insetInlineStart: `${COLD_BELOW}%` }} />
          <i style={{ insetInlineStart: `${HOT_FROM}%` }} />
        </div>
      )}
      <ul className="sc-reasons">
        {s.reasons.map((r) => (
          <li key={r} className={r.startsWith("−") ? "neg" : r.startsWith("+") ? "pos" : ""}>
            {r}
          </li>
        ))}
      </ul>
      {s.nextStep && (
        <p className="sc-next">
          <b>הצעד הבא:</b> {s.nextStep}
        </p>
      )}
      <p className="muted sc-how">לפי הפגישות, השיחות, הפניות וההערות שנרשמו בכרטיס. מתעדכן לבד אחרי כל שינוי.</p>
    </div>
  );
}
