import Link from "next/link";
import { redirect } from "next/navigation";
import { campaignReport, isCostKind, isMonth, monthOf, monthRange, per, shiftMonth, totals, type CampaignRow, type CostKind } from "@/lib/crm/campaigns";
import { MON } from "@/lib/crm/dates";
import { isManagement, requirePageUser } from "@/lib/session";
import { AddCost, CostCell } from "./CostTools";

export const metadata = { title: "עלות לליד ולעסקה" };

const nis = (n: number | null) => (n == null ? "—" : `₪${n.toLocaleString("he-IL")}`);
const monthName = (m: string) => {
  const [from] = monthRange(m);
  return `${MON[from.getMonth()]} ${from.getFullYear()}`;
};

function Cells({ r, sum }: { r: CampaignRow; sum?: boolean }) {
  const n = (v: number) => (sum ? <b>{v}</b> : v || <span className="muted">0</span>);
  return (
    <>
      <td className="num">{n(r.leads)}</td>
      <td className="num cc-per">{nis(per(r.cost, r.leads))}</td>
      <td className="num">{n(r.meetings)}</td>
      <td className="num cc-per">{nis(per(r.cost, r.meetings))}</td>
      <td className="num">{n(r.held)}</td>
      <td className="num cc-per">{nis(per(r.cost, r.held))}</td>
      <td className="num">{n(r.deals)}</td>
      <td className="num cc-per">{nis(per(r.cost, r.deals))}</td>
    </>
  );
}

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<{ m?: string; by?: string }> }) {
  if (!isManagement(await requirePageUser())) redirect("/denied");
  const sp = await searchParams;
  const now = monthOf(new Date());
  const month = sp.m && isMonth(sp.m) ? sp.m : now;
  const kind: CostKind = sp.by && isCostKind(sp.by) ? sp.by : "campaign";
  const rows = await campaignReport(kind, month);
  const all = totals(rows);
  // the cost for each result counts only the rows that have a cost
  const paid = totals(rows.filter((r) => r.cost != null));
  const href = (x: { m?: string; by?: string }) => {
    const q = new URLSearchParams();
    const m = x.m ?? month;
    const b = x.by ?? kind;
    if (m !== now) q.set("m", m);
    if (b !== "campaign") q.set("by", b);
    const s = q.toString();
    return s ? `/campaigns?${s}` : "/campaigns";
  };

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>עלות לליד ולעסקה</h1>
          <p className="sub">כותבים כמה עלה כל קמפיין או מקור בחודש, ורואים כמה עלה כל ליד, כל פגישה וכל עסקה. ליד נספר בחודש שבו נכנס, גם אם הפגישה או העסקה היו אחר כך.</p>
        </div>
      </div>

      <div className="toolbar">
        <div className="seg" role="group" aria-label="חודש">
          <Link href={href({ m: shiftMonth(month, -1) })}>חודש קודם</Link>
          <span className="cc-month">{monthName(month)}</span>
          {month < now ? <Link href={href({ m: shiftMonth(month, 1) })}>חודש הבא</Link> : null}
        </div>
        <div className="seg" role="group" aria-label="לפי">
          <Link className={kind === "campaign" ? "on" : ""} href={href({ by: "campaign" })}>
            לפי קמפיין
          </Link>
          <Link className={kind === "source" ? "on" : ""} href={href({ by: "source" })}>
            לפי מקור
          </Link>
        </div>
      </div>

      <div className="kpis">
        <div className="kpi">
          <span>הוצאה בחודש</span>
          <b>{nis(paid.cost)}</b>
        </div>
        <div className="kpi">
          <span>עלות לליד</span>
          <b>{nis(per(paid.cost, paid.leads))}</b>
        </div>
        <div className="kpi">
          <span>עלות לפגישה</span>
          <b>{nis(per(paid.cost, paid.meetings))}</b>
        </div>
        <div className="kpi">
          <span>עלות לפגישה שהתקיימה</span>
          <b>{nis(per(paid.cost, paid.held))}</b>
        </div>
        <div className="kpi">
          <span>עלות לעסקה</span>
          <b>{nis(per(paid.cost, paid.deals))}</b>
        </div>
      </div>

      <div className="panel flush">
        {!rows.length ? (
          <p className="empty cc-empty">אין לידים בחודש הזה. אפשר להוסיף עלות למטה.</p>
        ) : (
          <table className="data cc-table">
            <thead>
              <tr>
                <th>{kind === "campaign" ? "קמפיין" : "מקור"}</th>
                <th>עלות בחודש</th>
                <th className="num">לידים</th>
                <th className="num">לליד</th>
                <th className="num">פגישות</th>
                <th className="num">לפגישה</th>
                <th className="num">התקיימו</th>
                <th className="num">לפגישה שהתקיימה</th>
                <th className="num">עסקאות</th>
                <th className="num">לעסקה</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td className="cc-name">{r.name}</td>
                  <td>
                    <CostCell kind={kind} name={r.name} month={month} amount={r.cost} />
                  </td>
                  <Cells r={r} />
                </tr>
              ))}
              <tr className="grp">
                <td>סה״כ</td>
                <td>{nis(all.cost)}</td>
                <td className="num">{all.leads}</td>
                <td className="num">{nis(per(paid.cost, paid.leads))}</td>
                <td className="num">{all.meetings}</td>
                <td className="num">{nis(per(paid.cost, paid.meetings))}</td>
                <td className="num">{all.held}</td>
                <td className="num">{nis(per(paid.cost, paid.held))}</td>
                <td className="num">{all.deals}</td>
                <td className="num">{nis(per(paid.cost, paid.deals))}</td>
              </tr>
            </tbody>
          </table>
        )}
      </div>
      <AddCost kind={kind} month={month} />
      <p className="muted auto-note">העלות לכל תוצאה בשורת הסיכום מחושבת רק מהשורות שיש להן עלות. הנתונים כאן גלויים רק למנהלי מערכת.</p>
    </section>
  );
}
