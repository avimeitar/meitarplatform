import Link from "next/link";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { prisma } from "@/lib/db";
import { chatScope } from "@/lib/crm/views";
import { can, type CurrentUser } from "@/lib/session";
import { waConfig } from "@/lib/whatsapp/config";

type Tab = "inbox" | "bc" | "tpl" | "conn";

/** The WhatsApp section's title and tabs, shown to each person by what they may do. */
export async function WaHead({ u, tab, actions }: { u: CurrentUser; tab: Tab; actions?: ReactNode }) {
  const unread = can(u, "whatsapp.chat") ? await prisma.waChat.count({ where: { AND: [{ listed: true, unread: { gt: 0 } }, chatScope(u)] } }) : 0;
  const tabs: [Tab, string, IconName, string, boolean][] = [
    ["inbox", "/whatsapp", "wa", "שיחות", can(u, "whatsapp.chat")],
    ["bc", "/whatsapp/broadcasts", "mega", "דיוורים", can(u, "whatsapp.send")],
    ["tpl", "/whatsapp/templates", "note", "תבניות", can(u, "whatsapp.templates") || can(u, "whatsapp.send")],
    ["conn", "/whatsapp/connect", "link", "הגדרות", true],
  ];
  const cfg = waConfig();
  return (
    <>
      <div className="page-head">
        <h1>וואטסאפ</h1>
        <div className="head-actions">{actions}</div>
      </div>
      <nav className="seg wa-tabs" aria-label="וואטסאפ">
        {tabs
          .filter((t) => t[4])
          .map(([k, href, icon, label]) => (
            <Link key={k} className={k === tab ? "on" : ""} href={href} aria-current={k === tab ? "page" : undefined}>
              <Icon name={icon} />
              {label}
              {k === "inbox" && unread > 0 && <span className="n">{unread}</span>}
            </Link>
          ))}
      </nav>
      {!cfg && tab !== "conn" && (
        <p className="warn-line wa-banner">
          <Icon name="alert" />
          <span>
            המספר העסקי עוד לא מחובר, ולכן אי אפשר לשלוח מכאן הודעות. <Link className="link" href="/whatsapp/connect">מה צריך כדי לחבר אותו</Link>
          </span>
        </p>
      )}
      {cfg?.fake && (
        <p className="note-line wa-banner">מצב בדיקה: ההודעות לא יוצאות באמת. מסירה וקריאה מדומות, ומספר שמסתיים ב-0000 נכשל כאילו אינו בוואטסאפ.</p>
      )}
    </>
  );
}
