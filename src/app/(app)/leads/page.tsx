import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { Icon } from "@/components/Icon";
import { ST, ST_ORDER } from "@/lib/crm/constants";
import { getLists } from "@/lib/lists";
import { extraValue } from "@/lib/crm/extraStatus";
import { CONF_FILTER, CONF_LABEL, confirmedSoon } from "@/lib/crm/confirm";
import { fD, fT, wall } from "@/lib/crm/dates";
import {
  ACT,
  BC_ANY,
  BCR,
  createdRange,
  FILTER_KEYS,
  leadsQuery,
  many,
  withoutLevel,
  MEETING,
  NEXT,
  SORTS,
  COLUMN_SORTS,
  sortKey,
  TRIES,
  VIEW_KEYS,
  VIEWS,
  WHEN,
  YES_NO,
} from "@/lib/crm/leadViews";
import {
  canEditView,
  cleanParams,
  findVisibleView,
  sameParams,
  viewHref,
  visibleViews,
} from "@/lib/savedViews";
import {
  SaveView,
  ViewActions,
  ViewsPanel,
  type ViewGroups,
  type ViewItem,
} from "./ViewsPanel";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { can, isManagement, requirePageUser } from "@/lib/session";
import { LeadsTable, type ColumnSorts, type LeadRow } from "./LeadsTable";
import { LEAD_COLUMNS, LEAD_COLUMNS_OFF } from "./columns";
import { ColumnPicker } from "@/components/ui/ColumnPicker";
import { hiddenColumns } from "@/lib/columns";
import { AutoSubmitForm } from "@/components/ui/AutoSubmitForm";
import { MultiPick } from "@/components/ui/MultiPick";
import { LEVEL_ORDER, LEVELS } from "@/lib/crm/score";
import { rescoreStale } from "@/lib/crm/scoreStore";

export const metadata = { title: "לקוחות" };

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const u = await requirePageUser();
  // the client's level: system administrators only
  const admin = isManagement(u);
  const sp = admin ? await searchParams : withoutLevel(await searchParams);
  // what changed since the last round is scored before the list is read, so the levels on it are current
  if (admin) await rescoreStale(300).catch((e) => console.error("[score]", e));
  const { manager, viewKeys, view, q, scope, where, orderBy } = leadsQuery(
    u,
    sp,
  );
  const limit = Math.min(500, Math.max(50, Number(sp.limit) || 50));
  // an agent's views are on the clients they manage
  const own: Prisma.LeadWhereInput = manager ? {} : { ownerId: u.id };
  const [active, saved] = await Promise.all([
    sp.sv ? findVisibleView(u, sp.sv) : null,
    visibleViews(u),
  ]);
  // each saved view's count, up to a sensible number of them
  const savedAll = [
    ...saved.mine,
    ...saved.team,
    ...saved.people.flatMap((p) => p.views),
  ].slice(0, 80);

  const [
    rows,
    total,
    counts,
    savedCounts,
    projects,
    users,
    stored,
    lists,
    campaigns,
    storedReasons,
  ] = await Promise.all([
    prisma.lead.findMany({
      where,
      orderBy,
      take: limit,
      include: {
        project: { select: { name: true } },
        owner: { select: { name: true } },
        score: { select: { level: true, points: true } },
        meetings: { where: confirmedSoon(), orderBy: { startAt: "asc" }, take: 1, select: { startAt: true } },
      },
    }),
    prisma.lead.count({ where }),
    Promise.all(
      viewKeys.map((k) =>
        prisma.lead.count({ where: { AND: [scope, own, VIEWS[k].where(u)] } }),
      ),
    ),
    Promise.all(
      savedAll.map((v) =>
        prisma.lead.count({
          where: leadsQuery(u, cleanParams(v.params)).where,
        }),
      ),
    ),
    // the filters offer what the clients actually have: a project that closed since, and someone who left, too
    prisma.project.findMany({
      where: { OR: [{ active: true }, { leads: { some: scope } }] },
      orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, active: true },
    }),
    prisma.user.findMany({
      where: {
        OR: [
          { active: true, deletedAt: null },
          { ownedLeads: { some: scope } },
        ],
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true, active: true, deletedAt: true },
    }),
    prisma.lead.groupBy({ by: ["source"], where: scope }),
    getLists(),
    prisma.inquiry.groupBy({
      by: ["campaign"],
      where: { campaign: { not: null }, lead: scope },
      orderBy: { campaign: "asc" },
      take: 300,
    }),
    prisma.lead.groupBy({
      by: ["lostReason"],
      where: { AND: [scope, { lostReason: { not: null } }] },
    }),
  ]);
  // WhatsApp broadcasts, for "who got which": those who send them see the filter, and anyone with it in the address
  const showBc = can(u, "whatsapp.send") || !!sp.bc || !!sp.bcr;
  const broadcasts = showBc
    ? await prisma.broadcast.findMany({
        where: {
          OR: [
            { status: { not: "DRAFT" } },
            ...(sp.bc && !BC_ANY[sp.bc] ? [{ id: sp.bc }] : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 40,
        select: { id: true, name: true, startedAt: true, confirmedAt: true, createdAt: true },
      })
    : [];
  // who can receive clients: only people who are still here
  const people = users
    .filter((p) => p.active && !p.deletedAt)
    .map((p) => ({ id: p.id, name: p.name }));
  const owners = users.map((p) => ({
    id: p.id,
    name: p.name + (p.active && !p.deletedAt ? "" : " (לא פעיל)"),
  }));

  const data: LeadRow[] = rows.map((l) => ({
    id: l.id,
    name: l.name,
    phone: formatPhone(l.phone),
    phoneRaw: l.phone,
    source: l.source,
    projectName: l.project?.name ?? "",
    status: l.status,
    sub: l.subStatus,
    conf: l.meetings[0]?.startAt.toISOString() ?? null,
    lostReason: l.lostReason,
    email: l.email,
    lastActivity: createdText(l.lastActivityAt),
    ownerName: l.owner?.name ?? null,
    nextAt:
      l.nextAt && l.status !== "won" && l.status !== "lost"
        ? l.nextAt.toISOString()
        : null,
    created: createdText(l.createdAt),
    createdIso: l.createdAt.toISOString(),
    consent: l.consent,
    optedOut: !!l.optOutAt,
    level: l.score?.level ?? null,
    points: l.score?.points ?? null,
  }));

  const keep = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged: Record<string, string | undefined> = {
      sv: active?.id,
      view: view.key,
      ...Object.fromEntries(FILTER_KEYS.map((k) => [k, sp[k]])),
      sort: sp.sort,
      ...extra,
    };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    return `/leads?${p.toString()}`;
  };
  // the column names sort the list: the first click one way, the next click the other way
  const sorted = sortKey(sp.sort, view, !!q);
  const colSort: ColumnSorts = Object.fromEntries(
    Object.entries(COLUMN_SORTS).map(([col, s]) => {
      const cur = sorted === s.first ? s.first : sorted === s.second ? s.second : null;
      const key = cur === s.first ? s.second : s.first;
      const on = cur ? (cur === "new" || cur.endsWith("_desc") ? "desc" : "asc") : null;
      return [col, { href: keep({ sort: key, q: q || undefined }), on, next: SORTS[key] }];
    }),
  );
  // which columns this person shows on the list
  const hiddenCols = await hiddenColumns("leads", LEAD_COLUMNS_OFF);
  const range = createdRange(sp);
  const dated = !!(range.from || range.to);
  // how many filters are on: the dates count once, and the client manager only for managers
  const fcount =
    FILTER_KEYS.filter(
      (k) =>
        sp[k] &&
        !["from", "to", "when"].includes(k) &&
        (k !== "owner" || manager),
    ).length + (dated || sp.when === "custom" ? 1 : 0);
  const clearAll = keep(
    Object.fromEntries(FILTER_KEYS.map((k) => [k, undefined])),
  );
  const rangeText =
    range.from && range.to
      ? range.from.getTime() === range.to.getTime()
        ? `ב-${fD(range.from)}`
        : `בין ${fD(range.from)} ל-${fD(range.to)}`
      : range.from
        ? `מ-${fD(range.from)}`
        : range.to
          ? `עד ${fD(range.to)}`
          : "";
  // the sources on the list first, then any other source clients came from (Fireberry, the intake API)
  const others = stored
    .map((x) => x.source)
    .filter((x) => !lists.sources.includes(x));
  const sources = [
    ...new Set([
      ...lists.sources,
      ...others.sort((x, y) => x.localeCompare(y, "he")),
    ]),
  ];
  const reasons = [
    ...new Set([
      ...lists.reasons.map((r) => r.label),
      ...storedReasons.map((r) => r.lostReason as string),
      ...(sp.reason ? [sp.reason] : []),
    ]),
  ];
  const campaignNames = [
    ...new Set([
      ...campaigns.map((c) => c.campaign as string),
      ...(sp.campaign ? [sp.campaign] : []),
    ]),
  ];
  const customDates = sp.when === "custom" || (!sp.when && dated);
  // the views panel: built-in, mine (and made for me), the team's, and (for a manager) every agent's
  const countOf = new Map(savedAll.map((v, i) => [v.id, savedCounts[i]]));
  const savedItem = (
    v: { id: string; name: string; params: unknown },
    note?: string | null,
  ): ViewItem => ({
    key: v.id,
    label: v.name,
    href: viewHref(v as never),
    count: countOf.get(v.id) ?? null,
    active: active?.id === v.id,
    note,
  });
  const groups: ViewGroups = {
    builtIns: viewKeys.map((k, i) => ({
      key: k,
      label: VIEWS[k].label,
      href: `/leads?view=${k}`,
      count: counts[i],
      active: !active && !q && k === view.key,
    })),
    mine: saved.mine.map((v) => savedItem(v, v.from ? `מאת ${v.from}` : null)),
    team: saved.team.map((v) => savedItem(v)),
    people: saved.people.map((p) => ({
      id: p.id,
      name: p.name,
      items: p.views.map((v) =>
        savedItem(v, v.shareWith === "user" ? "הכין מנהל" : null),
      ),
    })),
  };
  // what is on screen, as a view: the built-in view, the filters and the order
  const current = Object.fromEntries(
    VIEW_KEYS.map((k) => [k, k === "view" ? view.key : sp[k]]).filter(
      ([, v]) => v,
    ),
  ) as Record<string, string>;
  const dirty =
    !!active &&
    (leadsQuery(u, cleanParams(active.params)).view.key !== view.key ||
      !sameParams(cleanParams(current), cleanParams(active.params), manager));
  const activeNote = active
    ? active.shareWith === "team"
      ? "של הצוות"
      : active.shareWith === "user" && active.forUserId !== u.id
        ? "של נציג"
        : null
    : null;
  const exportQuery = new URLSearchParams(
    Object.entries({
      view: view.key,
      q: q || undefined,
      ...Object.fromEntries(FILTER_KEYS.map((k) => [k, sp[k]])),
    }).filter(([, v]) => v) as [string, string][],
  );

  return (
    <section className="leads-page">
      <div className="page-head">
        <h1>
          לקוחות <span className="count-lg">{total}</span>
        </h1>
        {can(u, "leads.export") && (
          <div className="head-actions">
            <a className="btn ghost" href={`/api/export/leads?${exportQuery}`}>
              <Icon name="upload" />
              ייצוא לאקסל
            </a>
          </div>
        )}
      </div>
      <div className="leads-layout">
        {!q && (
          <ViewsPanel groups={groups} current={active?.name ?? view.label} />
        )}
        <div className="leads-main">
          {active && !q && (
            <ViewActions
              id={active.id}
              name={active.name}
              canEdit={canEditView(active, u)}
              dirty={dirty}
              params={current}
              note={activeNote}
            />
          )}
          <div className="toolbar">
            {!q && (
              <details className="fbox" open={fcount > 0}>
                <summary className={"filter" + (fcount ? " on" : "")}>
                  <Icon name="filter" />
                  סינון{fcount ? ` (${fcount})` : ""}
                </summary>
                <AutoSubmitForm className="fgrid" action="/leads">
                  <input type="hidden" name="view" value={view.key} />
                  {active && (
                    <input type="hidden" name="sv" value={active.id} />
                  )}
                  <MultiPick
                    key={`project:${sp.project ?? ""}`}
                    label="פרויקט"
                    name="project"
                    value={many(sp.project)}
                    placeholder="כל הפרויקטים"
                    options={[
                      ["none", "בלי פרויקט"],
                      ...projects.map(
                        (p) =>
                          [p.id, p.name + (p.active ? "" : " (לא פעיל)")] as [
                            string,
                            string,
                          ],
                      ),
                    ]}
                  />
                  <MultiPick
                    key={`source:${sp.source ?? ""}`}
                    label="מקור הגעה"
                    name="source"
                    value={many(sp.source)}
                    placeholder="כל המקורות"
                    options={sources.map((x) => [x, x] as [string, string])}
                  />
                  <MultiPick
                    key={`status:${sp.status ?? ""}`}
                    label="סטטוס"
                    name="status"
                    value={many(sp.status)}
                    placeholder="כל הסטטוסים"
                    options={[...ST_ORDER.map((x) => [x, ST[x].l] as [string, string]), [CONF_FILTER.today, CONF_LABEL.today], [CONF_FILTER.tomorrow, CONF_LABEL.tomorrow], ...lists.leadExtra.map((x) => [extraValue(x.id), x.name] as [string, string])]}
                  />
                  {admin && (
                  <Pick
                    label="רמת לקוח"
                    name="level"
                    value={sp.level}
                    options={[
                      ["", "כל הרמות"],
                      ...LEVEL_ORDER.map((x) => [x, (LEVELS[x].icon && x !== "unknown" ? LEVELS[x].icon + " " : "") + LEVELS[x].l] as [string, string]),
                    ]}
                  />
                  )}
                  {manager && (
                    <MultiPick
                      key={`owner:${sp.owner ?? ""}`}
                      label="מנהל לקוח"
                      name="owner"
                      value={many(sp.owner)}
                      placeholder="כל הצוות"
                      options={[
                        ["none", "לא שויכו"],
                        ...owners.map(
                          (p) => [p.id, p.name] as [string, string],
                        ),
                      ]}
                    />
                  )}
                  <Pick
                    label="נכנסו"
                    name="when"
                    value={sp.when ?? (dated ? "custom" : "")}
                    options={[["", "בכל זמן"], ...Object.entries(WHEN)]}
                  />
                  {customDates && (
                    <>
                      <label className="fsel">
                        <span>מתאריך</span>
                        <input
                          type="date"
                          name="from"
                          defaultValue={sp.from ?? ""}
                        />
                      </label>
                      <label className="fsel">
                        <span>עד תאריך</span>
                        <input
                          type="date"
                          name="to"
                          defaultValue={sp.to ?? ""}
                        />
                      </label>
                    </>
                  )}
                  <Pick
                    label="פעילות אחרונה"
                    name="act"
                    value={sp.act}
                    options={[["", "בכל זמן"], ...Object.entries(ACT)]}
                  />
                  <Pick
                    label="מתי לחזור"
                    name="next"
                    value={sp.next}
                    options={[["", "בכל מועד"], ...Object.entries(NEXT)]}
                  />
                  <Pick
                    label="פגישות"
                    name="meeting"
                    value={sp.meeting}
                    options={[["", "הכול"], ...Object.entries(MEETING)]}
                  />
                  <Pick
                    label="שיחות בלי מענה"
                    name="tries"
                    value={sp.tries}
                    options={[["", "הכול"], ...Object.entries(TRIES)]}
                  />
                  <Pick
                    label="סיבה ל״לא רלוונטי״"
                    name="reason"
                    value={sp.reason}
                    options={[
                      ["", "כל הסיבות"],
                      ...reasons.map((x) => [x, x] as [string, string]),
                    ]}
                  />
                  {campaignNames.length > 0 && (
                    <Pick
                      label="קמפיין"
                      name="campaign"
                      value={sp.campaign}
                      options={[
                        ["", "כל הקמפיינים"],
                        ...campaignNames.map((x) => [x, x] as [string, string]),
                      ]}
                    />
                  )}
                  <Pick
                    label="אישור דיוור"
                    name="consent"
                    value={sp.consent}
                    options={[["", "הכול"], ...Object.entries(YES_NO)]}
                  />
                  {showBc && (
                    <Pick
                      label="דיוור וואטסאפ"
                      name="bc"
                      value={sp.bc}
                      options={[
                        ["", "בלי קשר לדיוורים"],
                        ...Object.entries(BC_ANY),
                        ...broadcasts.map(
                          (b) =>
                            [
                              b.id,
                              `${b.name} (${fD(b.startedAt ?? b.confirmedAt ?? b.createdAt)})`,
                            ] as [string, string],
                        ),
                      ]}
                    />
                  )}
                  {showBc && sp.bc !== "none" && (
                    <Pick
                      label={sp.bc && !BC_ANY[sp.bc] ? "מה קרה בדיוור הזה" : "תוצאה בדיוור"}
                      name="bcr"
                      value={sp.bcr}
                      options={[["", "הכול"], ...Object.entries(BCR)]}
                    />
                  )}
                  <Pick
                    label="אימייל"
                    name="email"
                    value={sp.email}
                    options={[
                      ["", "הכול"],
                      ["yes", "יש אימייל"],
                      ["no", "אין אימייל"],
                    ]}
                  />
                  <Pick
                    label="מיון"
                    name="sort"
                    value={sp.sort}
                    options={[["", "לפי התצוגה"], ...Object.entries(SORTS).filter(([k]) => admin || !k.startsWith("level"))]}
                  />
                  <div className="fgrid-foot">
                    {!manager && (
                      <small className="muted">
                        הסינון מציג את הלקוחות שלך.
                      </small>
                    )}
                    <button type="submit" className="btn sm">
                      הצגה
                    </button>
                    {fcount > 0 && (
                      <Link className="btn sm ghost" href={clearAll}>
                        ניקוי הכול
                      </Link>
                    )}
                    <SaveView
                      params={current}
                      manager={manager}
                      people={people}
                    />
                  </div>
                </AutoSubmitForm>
              </details>
            )}
            {rangeText && !q && (
              <Link
                className="filter on"
                href={keep({ from: undefined, to: undefined, when: undefined })}
                aria-label={`נכנסו ${rangeText}. הסרת הסינון לפי תאריך`}
              >
                נכנסו {rangeText} <Icon name="x" />
              </Link>
            )}
            {q && (
              <Link className="filter on" href={keep({ q: undefined })}>
                חיפוש: {q} <Icon name="x" />
              </Link>
            )}
            <ColumnPicker table="leads" columns={LEAD_COLUMNS.filter((c) => admin || c.key !== "level")} hidden={hiddenCols} defaults={LEAD_COLUMNS_OFF} />
          </div>
          {q && (
            <p className="search-note">
              {total
                ? `חיפשנו בכל הלקוחות: ${total === 1 ? "נמצא לקוח אחד" : `נמצאו ${total} לקוחות`}`
                : ""}
            </p>
          )}
          <LeadsTable
            showLevel={admin}
            rows={data}
            canBulk={manager && can(u, "leads.bulk")}
            bulk={{
              people,
              projects: projects.filter((p) => p.active),
              sources,
              reasons: lists.reasons.map((r) => r.label),
              campaigns: campaignNames,
              canEdit: can(u, "leads.edit"),
              canAssign: can(u, "leads.assign"),
              canArchive: can(u, "archive.manage"),
              canMessage: can(u, "leads.bulk_message"),
              canBroadcast: can(u, "whatsapp.send"),
            }}
            total={total}
            filter={{ ...current, ...(q ? { q } : {}) }}
            query={q}
            sorts={colSort}
            canCreate={can(u, "leads.create")}
          />
          {total > rows.length && (
            <div className="more-row">
              <Link
                className="btn sm"
                href={keep({ limit: String(limit + 50), q: q || undefined })}
                scroll={false}
              >
                הצגת עוד {Math.min(50, total - rows.length)} מתוך{" "}
                {total - rows.length}
              </Link>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** When the client came in, in Israel time: "9.12.26 14:05". */
function createdText(d: Date): string {
  return `${fD(d)}.${String(wall(d).getFullYear()).slice(2)} ${fT(d)}`;
}

/** One filter: a visible name and its choices. A choice in the address that is not on the list is kept, so it shows as chosen. */
function Pick({
  label,
  name,
  value,
  options,
}: {
  label: string;
  name: string;
  value: string | undefined;
  options: [string, string][];
}) {
  const list =
    value && !options.some(([v]) => v === value)
      ? [...options, [value, value] as [string, string]]
      : options;
  return (
    <label className="fsel">
      <span>{label}</span>
      <select name={name} defaultValue={value ?? ""}>
        {list.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
