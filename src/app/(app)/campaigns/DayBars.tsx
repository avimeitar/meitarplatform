"use client";

import { useState, type CSSProperties } from "react";
import { MON } from "@/lib/crm/dates";
import { money } from "@/lib/metaAdsSpec";

type Day = { key: string; spend: number; metaLeads: number; leads: number };

const shortOf = (k: string) => `${Number(k.slice(8, 10))}.${Number(k.slice(5, 7))}`;
const longOf = (k: string) => `${Number(k.slice(8, 10))} ב${MON[Number(k.slice(5, 7)) - 1]}`;

/**
 * Each day of the period: what was spent (above) and the leads that came in (below), on one row of days, so a day's
 * spend sits right over its leads. Hovering, focusing or tapping a day shows its numbers.
 */
export function DayBars({ days, currency }: { days: Day[]; currency: string }) {
  const [tip, setTip] = useState<number | null>(null);
  if (!days.some((d) => d.spend > 0 || d.leads > 0)) return <p className="empty">אין עדיין נתונים בתקופה הזו.</p>;
  const maxSpend = Math.max(1, ...days.map((d) => d.spend));
  const maxLeads = Math.max(1, ...days.map((d) => d.leads));
  const lots = days.length > 12;
  // up to 90 days in a row: a few dates under them, a week or more apart, counted back from the last day (which always has one)
  const step = days.length <= 8 ? 1 : days.length <= 16 ? 2 : days.length <= 35 ? 7 : days.length <= 63 ? 14 : 21;
  const totalSpend = days.reduce((n, d) => n + d.spend, 0);
  const totalLeads = days.reduce((n, d) => n + d.leads, 0);
  const style = { "--n": days.length } as CSSProperties;
  const col = (i: number) => "pc-col" + (tip === i ? " on" : "") + (i < 2 ? " first" : i >= days.length - 2 ? " last" : "");
  const events = (i: number) => ({ onPointerEnter: () => setTip(i), onFocus: () => setTip(i), onBlur: () => setTip((t) => (t === i ? null : t)), onClick: () => setTip(i) });

  return (
    <div className="cp-days" onPointerLeave={() => setTip(null)}>
      <figure className="pc" style={style} aria-label="הוצאה בכל יום">
        <figcaption className="pc-legend">
          <span>
            <i className="sw c1" aria-hidden="true" />
            הוצאה <b className="num">{money(totalSpend, currency)}</b>
          </span>
        </figcaption>
        <div className="pc-plot">
          {days.map((d, i) => (
            <div key={d.key} className={col(i)} tabIndex={0} role="img" aria-label={`${longOf(d.key)}: הוצאה ${money(d.spend, currency)}, ${d.leads} לידים`} {...events(i)}>
              <span className="pc-bar c1" style={{ height: `${(d.spend / maxSpend) * 100}%` }} />
              {tip === i && (
                <span className="pc-tip" aria-hidden="true">
                  <b>{longOf(d.key)}</b>
                  <span>הוצאה: {money(d.spend, currency)}</span>
                  <span>לידים שנכנסו: {d.leads}</span>
                  <span>לידים לפי פייסבוק: {d.metaLeads}</span>
                </span>
              )}
            </div>
          ))}
        </div>
      </figure>
      <figure className="pc cp-leads-bars" style={style} aria-label="לידים בכל יום">
        <figcaption className="pc-legend">
          <span>
            <i className="sw c3" aria-hidden="true" />
            לידים שנכנסו <b className="num">{totalLeads}</b>
          </span>
        </figcaption>
        <div className="pc-plot">
          {days.map((d, i) => (
            <div key={d.key} className={col(i)} aria-hidden="true" {...events(i)}>
              <span className="pc-bar c3" style={{ height: `${(d.leads / maxLeads) * 100}%` }}>
                {d.leads > 0 && !lots && <b className="num">{d.leads}</b>}
              </span>
            </div>
          ))}
        </div>
        <div className="pc-x" aria-hidden="true">
          {days.map((d, i) => (
            <span key={d.key} className={i === 0 ? "first" : i === days.length - 1 ? "last" : undefined}>
              {(days.length - 1 - i) % step === 0 ? shortOf(d.key) : ""}
            </span>
          ))}
        </div>
      </figure>
    </div>
  );
}
