"use client";

import { meetingStateAction } from "@/app/actions/leads";
import { Icon, type IconName } from "@/components/Icon";
import { useLists } from "@/components/ShellData";
import { useRunner } from "@/components/ui/useRunner";
import { MEETING_STATE_ORDER, MEETING_STATES, meetingState, type MeetingState } from "@/lib/crm/constants";
import { confDay, CONF_LABEL } from "@/lib/crm/confirm";
import { extraOf, extraValue, type ExtraStatus } from "@/lib/crm/extraStatus";

type M = { id: string; status: string; confirmed: boolean; sub?: string | null; startAt?: string | null };

/** The name of a state; "אושרה הגעה" says the day when the meeting is today or tomorrow. */
function stateName(names: Record<MeetingState, string>, s: MeetingState, startAt?: string | null): string {
  const c = s === "confirmed" ? confDay(startAt) : null;
  return c ? CONF_LABEL[c] : names[s];
}

const cls = (x: ExtraStatus) => MEETING_STATES[x.base as MeetingState]?.c ?? "";
const icon = (x: ExtraStatus) => (MEETING_STATES[x.base as MeetingState]?.icon ?? "cal") as IconName;

/** The meeting's status as a pill (read only). An added status shows by its name, in its built-in one's colour. */
export function MeetingStatePill({ status, confirmed, sub, startAt }: Omit<M, "id">) {
  const { meeting: names, meetingExtra } = useLists();
  const x = extraOf(status, sub, meetingExtra);
  const st = meetingState({ status, confirmed });
  return <span className={"st-pill " + (x ? cls(x) : MEETING_STATES[st].c)}>{x?.name ?? stateName(names, st, startAt)}</span>;
}

/** A compact choice of the states, for rows in a list. */
export function MeetingStateSelect({ m, disabled }: { m: M; disabled?: boolean }) {
  const runner = useRunner();
  const { meeting: names, meetingExtra } = useLists();
  const x = extraOf(m.status, m.sub, meetingExtra);
  const st = meetingState(m);
  const value = x ? extraValue(x.id) : st;
  return (
    <label className={"msel " + (x ? cls(x) : MEETING_STATES[st].c)}>
      <span className="sr">סטטוס הפגישה</span>
      <Icon name={x ? icon(x) : (MEETING_STATES[st].icon as IconName)} />
      <select value={value} disabled={disabled} onChange={(e) => e.target.value !== value && runner(meetingStateAction(m.id, e.target.value))}>
        {MEETING_STATE_ORDER.map((s) => (
          <option key={s} value={s}>
            {stateName(names, s, m.startAt)}
          </option>
        ))}
        {meetingExtra.length > 0 && (
          <optgroup label="סטטוסים שלכם">
            {meetingExtra.map((e) => (
              <option key={e.id} value={extraValue(e.id)}>
                {e.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

/** All the states as buttons, for the meeting card. */
export function MeetingStateButtons({ m, disabled, onChange }: { m: M; disabled?: boolean; onChange?: (s: MeetingState) => void }) {
  const runner = useRunner();
  const { meeting: names, meetingExtra } = useLists();
  const x = extraOf(m.status, m.sub, meetingExtra);
  const st = meetingState(m);
  return (
    <>
      <div className="mstates" role="group" aria-label="סטטוס פגישה">
        {MEETING_STATE_ORDER.map((s) => {
          const on = !x && s === st;
          return (
            <button
              key={s}
              type="button"
              className={on ? "on " + MEETING_STATES[s].c : ""}
              aria-pressed={on}
              disabled={disabled}
              onClick={async () => {
                if (on) return;
                const r = await runner(meetingStateAction(m.id, s));
                if (r.ok) onChange?.(s);
              }}
            >
              <Icon name={MEETING_STATES[s].icon as IconName} />
              {stateName(names, s, m.startAt)}
            </button>
          );
        })}
      </div>
      {meetingExtra.length > 0 && (
        <div className="mstates mstates-x" role="group" aria-label="סטטוסים שלכם">
          {meetingExtra.map((e) => {
            const on = x?.id === e.id;
            return (
              <button key={e.id} type="button" className={on ? "on " + cls(e) : ""} aria-pressed={on} disabled={disabled} title={`מתנהג כמו ״${MEETING_STATES[e.base as MeetingState]?.l ?? e.base}״`} onClick={() => !on && runner(meetingStateAction(m.id, extraValue(e.id)))}>
                <Icon name={icon(e)} />
                {e.name}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
