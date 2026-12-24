import Link from "next/link";
import { Fragment } from "react";
import { redirect } from "next/navigation";
import type { Prisma } from "@/generated/prisma/client";
import { Icon } from "@/components/Icon";
import { StatusPill } from "@/components/crm/bits";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { chatScope } from "@/lib/crm/views";
import { can, requirePageUser } from "@/lib/session";
import { chatFor, windowEnds, windowOpen } from "@/lib/whatsapp/chat";
import { fD, fT } from "@/lib/crm/dates";
import { fieldsOf, leadValues, parseButtons } from "@/lib/whatsapp/templates";
import { Composer, LiveRefresh, MsgScroller, type ComposerTemplate } from "./Chat";
import { AddLeadButton, DeleteChatButton } from "./AddLeadButton";
import { unknownMode } from "@/lib/whatsapp/unassigned";
import { NewBroadcastButton } from "./NewBroadcastButton";
import { WaHead } from "./WaHead";
import { dayTitle, initials, listTime, sameDay, tone, Ticks } from "./ui";

export const metadata = { title: "וואטסאפ" };

type SP = Promise<Record<string, string | undefined>>;

export default async function InboxPage({ searchParams }: { searchParams: SP }) {
  const u = await requirePageUser();
  if (!can(u, "whatsapp.chat")) {
    if (can(u, "whatsapp.send")) redirect("/whatsapp/broadcasts");
    if (can(u, "whatsapp.templates")) redirect("/whatsapp/templates");
    redirect("/denied");
  }
  const sp = await searchParams;
  // from the client's card: the conversation with that client, opened if there is none yet
  if (sp.lead) {
    const lead = await prisma.lead.findFirst({ where: { id: sp.lead, ...(can(u, "leads.view_all") ? {} : { ownerId: u.id }) }, select: { id: true, phone: true } });
    if (lead) redirect(`/whatsapp?c=${(await chatFor(lead.phone, lead.id)).id}`);
  }
  const unassigned = can(u, "whatsapp.unassigned");
  const f = sp.f === "unread" || sp.f === "mine" || (sp.f === "none" && unassigned) ? sp.f : "";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const now = new Date();

  // only the conversations this person sees. "הכול" is the clients'; numbers that aren't clients are under "לא משויכים"
  // (and under "לא נקראו" while they wait), for those who may see them
  const where: Prisma.WaChatWhereInput[] = [{ listed: true }, chatScope(u)];
  if (f === "") where.push({ leadId: { not: null } });
  if (f === "unread") where.push({ unread: { gt: 0 } });
  if (f === "mine") where.push({ lead: { ownerId: u.id } });
  if (f === "none") where.push({ leadId: null });
  if (q) {
    const digits = q.replace(/\D/g, "").replace(/^0/, "");
    where.push({ OR: [{ lead: { name: { contains: q, mode: "insensitive" } } }, { profileName: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] });
  }
  const [chats, unreadCount, noneCount, noneTotal, mode] = await Promise.all([
    prisma.waChat.findMany({
      where: { AND: where },
      orderBy: { lastAt: "desc" },
      take: 80,
      include: {
        lead: { select: { id: true, name: true, status: true, subStatus: true, source: true, createdAt: true, optOutAt: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, select: { direction: true, status: true } },
      },
    }),
    prisma.waChat.count({ where: { AND: [{ listed: true, unread: { gt: 0 } }, chatScope(u)] } }),
    unassigned ? prisma.waChat.count({ where: { listed: true, unread: { gt: 0 }, leadId: null } }) : 0,
    unassigned ? prisma.waChat.count({ where: { listed: true, leadId: null } }) : 0,
    unknownMode(),
  ]);
  // the tab shows while there are such conversations, or while the settings keep them
  const noneTab = unassigned && (mode === "keep" || noneTotal > 0 || f === "none");

  const chat = sp.c
    ? await prisma.waChat.findFirst({
        where: { AND: [{ id: sp.c }, chatScope(u)] },
        include: {
          lead: { include: { owner: { select: { name: true } }, project: { select: { name: true } } } },
          messages: { orderBy: { createdAt: "desc" }, take: 200 },
        },
      })
    : null;

  const keep = (extra: Record<string, string | null>) => {
    const p = new URLSearchParams();
    if (f) p.set("f", f);
    if (q) p.set("q", q);
    if (chat) p.set("c", chat.id);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    else p.delete(k);
    const s = p.toString();
    return s ? `/whatsapp?${s}` : "/whatsapp";
  };

  return (
    <section className="wa-page">
      <WaHead u={u} tab="inbox" actions={can(u, "whatsapp.send") ? <NewBroadcastButton /> : null} />
      <div className={"wa-inbox" + (chat ? " has-chat" : "")}>
        <div className="wa-threads">
          <div className="wa-threads-top">
            <form className="vsearch" role="search" action="/whatsapp">
              <Icon name="search" />
              <span className="sr">חיפוש שיחות</span>
              <input type="search" name="q" defaultValue={q} placeholder="חיפוש לפי שם או טלפון" />
              {f && <input type="hidden" name="f" value={f} />}
            </form>
            <div className="mseg">
              <Link className={f === "" ? "on" : ""} href={keep({ f: null })}>
                הכול
              </Link>
              <Link className={f === "unread" ? "on" : ""} href={keep({ f: "unread" })}>
                לא נקראו {unreadCount > 0 && <span className="wa-un">{unreadCount}</span>}
              </Link>
              <Link className={f === "mine" ? "on" : ""} href={keep({ f: "mine" })}>
                הלקוחות שלי
              </Link>
              {noneTab && (
                <Link className={f === "none" ? "on" : ""} href={keep({ f: "none" })} title="שיחות ממספרים שאינם לקוחות">
                  לא משויכים {noneCount > 0 && <span className="wa-un">{noneCount}</span>}
                </Link>
              )}
            </div>
          </div>
          <ul className="wa-convs">
            {chats.map((c) => {
              const name = c.lead?.name ?? c.profileName ?? formatPhone(c.phone);
              const last = c.messages[0];
              const fresh = c.lead && c.lead.source === "וואטסאפ" && c.lead.status === "new" && now.getTime() - c.lead.createdAt.getTime() < 3 * 86_400_000;
              return (
                <li key={c.id}>
                  <Link className={"wa-conv" + (c.unread ? " unread" : "") + (chat?.id === c.id ? " on" : "")} href={keep({ c: c.id })}>
                    <span className={"av " + tone(c.id)}>{initials(name)}</span>
                    <span className="wa-who">
                      <b>{name}</b>
                      {fresh && <span className="wa-new">ליד חדש</span>}
                      {!c.lead && f !== "none" && <span className="wa-unlinked">לא משויך</span>}
                      <time suppressHydrationWarning>{listTime(c.lastAt, now)}</time>
                    </span>
                    <span className="wa-last">
                      {last?.direction === "out" && <Ticks status={last.status} />}
                      <span className="txt">{c.preview ?? ""}</span>
                      {c.lead?.optOutAt && <span className="tag bad">הסרה מדיוורים</span>}
                      {c.unread > 0 && <span className="wa-un">{c.unread}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
            {!chats.length && (
              <li className="wa-empty muted">
                {q
                  ? "לא נמצאו שיחות בחיפוש הזה."
                  : f === "unread"
                    ? "אין הודעות שלא נקראו."
                    : f === "none"
                      ? mode === "keep"
                        ? "אין שיחות ממספרים שאינם לקוחות. הודעה ממספר שלא קיים במערכת תחכה כאן עד שמישהו יוסיף אותה כליד."
                        : "אין שיחות ממספרים שאינם לקוחות. הודעות ממספרים כאלה לא נשמרות במערכת, ונשארות רק בוואטסאפ בטלפון."
                      : "עוד אין שיחות. כשלקוח יכתוב למספר העסקי, השיחה תופיע כאן."}
              </li>
            )}
          </ul>
        </div>
        <div className="wa-chat">{chat ? <ChatView chat={chat} u={u} now={now} back={keep({ c: null })} /> : <div className="wa-pick muted">בחרו שיחה מהרשימה</div>}</div>
      </div>
      <LiveRefresh />
    </section>
  );
}

type ChatFull = NonNullable<Awaited<ReturnType<typeof loadChat>>>;
const loadChat = (id: string) =>
  prisma.waChat.findUnique({ where: { id }, include: { lead: { include: { owner: { select: { name: true } }, project: { select: { name: true } } } }, messages: { orderBy: { createdAt: "desc" as const }, take: 200 } } });

async function ChatView({ chat, u, now, back }: { chat: ChatFull; u: Awaited<ReturnType<typeof requirePageUser>>; now: Date; back: string }) {
  const lead = chat.lead;
  const name = lead?.name ?? chat.profileName ?? formatPhone(chat.phone);
  const msgs = [...chat.messages].reverse();
  const byIds = [...new Set(msgs.map((m) => m.userId).filter(Boolean))] as string[];
  const bcIds = [...new Set(msgs.map((m) => m.broadcastId).filter(Boolean))] as string[];
  const [people, broadcasts, templates, meeting, sameNumber] = await Promise.all([
    byIds.length ? prisma.user.findMany({ where: { id: { in: byIds } }, select: { id: true, name: true } }) : [],
    bcIds.length ? prisma.broadcast.findMany({ where: { id: { in: bcIds } }, select: { id: true, name: true } }) : [],
    prisma.waTemplate.findMany({ where: { status: "APPROVED" }, orderBy: [{ category: "desc" }, { title: "asc" }] }),
    lead ? prisma.meeting.findFirst({ where: { leadId: lead.id, status: "set", startAt: { gte: now } }, orderBy: { startAt: "asc" }, include: { host: { select: { name: true } } } }) : null,
    // the number became a client some other way (from Facebook, say) since the conversation began
    lead ? null : prisma.lead.findUnique({ where: { phone: chat.phone }, select: { name: true } }),
  ]);
  const who = new Map(people.map((p) => [p.id, p.name]));
  const bcName = new Map(broadcasts.map((b) => [b.id, b.name]));
  const byWaId = new Map(msgs.filter((m) => m.waId).map((m) => [m.waId as string, m]));
  const open = windowOpen(chat.lastInAt, now);
  const own = leadValues({ name, owner: lead?.owner?.name, project: lead?.project?.name, sender: u.name, meetingAt: meeting?.startAt });
  const canMarketing = !!lead?.consent && !lead.optOutAt;
  const options: ComposerTemplate[] = templates.map((t) => ({
    id: t.id,
    title: t.title,
    category: t.category,
    body: t.body,
    header: t.headerKind === "text" ? t.header : null,
    footer: t.footer,
    buttons: parseButtons(t.buttons).map((b) => b.text),
    fields: fieldsOf(t.body),
    off: t.category === "MARKETING" && !canMarketing ? (lead?.optOutAt ? "לא זמינה: הלקוח ביקש הסרה מדיוורים" : "לא זמינה: אין ללקוח אישור דיוור") : null,
  }));

  return (
    <>
      <div className="wa-chat-head">
        <Link className="ib wa-back" href={back} aria-label="חזרה לשיחות">
          <Icon name="back" />
        </Link>
        <span className={"av " + tone(chat.id)}>{initials(name)}</span>
        <div className="wa-peer">
          {lead ? <Link href={`/leads/${lead.id}`}>{name}</Link> : <b>{name}</b>}
          <small>
            <span className="ltr">{formatPhone(chat.phone)}</span>
            {lead?.project && <span className="hide-m">{lead.project.name}</span>}
            {lead && <span className="hide-m">מנהל לקוח: {lead.owner?.name ?? "לא שויך"}</span>}
            {lead && <StatusPill status={lead.status} sub={lead.subStatus} />}
            {lead?.optOutAt && <span className="tag bad">הסרה מדיוורים</span>}
            {!lead && <span className="wa-unlinked">לא משויך: המספר אינו לקוח</span>}
          </small>
        </div>
        {lead ? (
          <div className="wa-head-end">
            <Link className="btn sm" href={`/leads/${lead.id}`}>
              <Icon name="users" />
              לכרטיס הלקוח
            </Link>
          </div>
        ) : (
          <div className="wa-head-end">
            {can(u, "whatsapp.add_lead") && <AddLeadButton chatId={chat.id} existing={sameNumber?.name ?? null} />}
            <DeleteChatButton chatId={chat.id} />
          </div>
        )}
      </div>
      <MsgScroller count={msgs.length} unread={chat.unread} chatId={chat.id}>
        {msgs.map((m, i) => {
          const prev = msgs[i - 1];
          const quoted = m.replyTo ? byWaId.get(m.replyTo) : null;
          const quote = m.direction === "in" && quoted ? (quoted.broadcastId ? `תשובה לדיוור ״${bcName.get(quoted.broadcastId) ?? ""}״` : quoted.text.slice(0, 90)) : null;
          return (
            <Fragment key={m.id}>
              {(!prev || !sameDay(prev.createdAt, m.createdAt)) && <span className="wa-day">{dayTitle(m.createdAt, now)}</span>}
              {m.kind === "reaction" ? (
                <span className="wa-sys">
                  {m.direction === "in" ? "תגובה של הלקוח" : "תגובה שלנו"}: {m.text}
                  {quoted ? ` להודעה ״${quoted.text.slice(0, 40)}״` : ""}
                </span>
              ) : (
                <div className={"wa-msg " + (m.direction === "in" ? "in" : "out")}>
                  <div className={"bubble " + (m.direction === "in" ? "in" : "out")}>
                    {quote && <span className="wa-quote">{quote}</span>}
                    {m.header && <span className="wa-tpl-h">{m.header}</span>}
                    {m.mediaId && (m.kind === "image" || m.kind === "sticker") ? (
                      <a href={`/api/whatsapp/media/${m.id}`} target="_blank" rel="noopener noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img className="wa-img" src={`/api/whatsapp/media/${m.id}`} alt={m.kind === "sticker" ? "סטיקר" : "תמונה מהלקוח"} loading="lazy" />
                      </a>
                    ) : m.mediaId ? (
                      <a className="wa-file" href={`/api/whatsapp/media/${m.id}`} target="_blank" rel="noopener noreferrer">
                        <Icon name={m.kind === "audio" ? "phone" : "clip"} />
                        {m.mediaName ?? (m.kind === "audio" ? "הודעה קולית" : m.kind === "video" ? "סרטון" : "קובץ")}
                      </a>
                    ) : null}
                    {m.text && <span className="wa-text">{m.text}</span>}
                    {m.footer && <span className="wa-tpl-f">{m.footer}</span>}
                    <span className="wa-meta">
                      {fT(m.createdAt)} {m.direction === "out" && <Ticks status={m.status} />}
                    </span>
                  </div>
                  {m.buttons.length > 0 && (
                    <div className="wa-bbtns">
                      {m.buttons.map((b) => (
                        <span key={b}>{b}</span>
                      ))}
                    </div>
                  )}
                  {m.direction === "out" && (
                    <span className="wa-by">
                      {m.broadcastId ? (
                        <>
                          <Icon name="mega" />
                          מהדיוור ״{bcName.get(m.broadcastId) ?? ""}״
                        </>
                      ) : m.userId ? (
                        who.get(m.userId) ?? ""
                      ) : m.via === "app" ? (
                        "נשלח מאפליקציית וואטסאפ בטלפון"
                      ) : (
                        "נשלח אוטומטית"
                      )}
                    </span>
                  )}
                  {m.status === "FAILED" && <span className="wa-err">{m.error ?? "ההודעה לא נמסרה"}</span>}
                </div>
              )}
            </Fragment>
          );
        })}
        {!msgs.length && <span className="wa-sys">עוד אין הודעות בשיחה הזו.</span>}
        {chat.lastInAt && !open && (
          <span className="wa-sys">
            <Icon name="clock" />
            החלון של 24 השעות נסגר ב-{fD(windowEnds(chat.lastInAt))} בשעה {fT(windowEnds(chat.lastInAt))}
          </span>
        )}
      </MsgScroller>
      <Composer
        chatId={chat.id}
        open={open}
        endsAt={chat.lastInAt ? windowEnds(chat.lastInAt).toISOString() : null}
        templates={options}
        own={own}
        firstName={own["לקוח"] || name}
        lead={lead ? { id: lead.id, name: lead.name, phoneRaw: lead.phone, projectName: lead.project?.name ?? "", meeting: meeting ? { startAt: meeting.startAt.toISOString(), hostName: meeting.host?.name ?? null } : null } : null}
      />
    </>
  );
}
