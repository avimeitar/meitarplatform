import Link from "next/link";
import { redirect } from "next/navigation";
import { Icon } from "@/components/Icon";
import { fD, fT } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { can, requirePageUser } from "@/lib/session";
import { parseButtons } from "@/lib/whatsapp/templates";
import { freshLinks, READY } from "@/lib/whatsapp/ready";
import { ReadyButton, SyncButton } from "./SyncButton";
import { WaHead } from "../WaHead";
import { CatChip, TplStatus, sameDay } from "../ui";

export const metadata = { title: "תבניות וואטסאפ" };

const GROUPS: Record<string, { label: string; statuses: string[] }> = {
  approved: { label: "מאושרות", statuses: ["APPROVED"] },
  pending: { label: "ממתינות לאישור", statuses: ["PENDING", "IN_APPEAL"] },
  bad: { label: "נדחו או הושהו", statuses: ["REJECTED", "PAUSED", "DISABLED"] },
  draft: { label: "טיוטות", statuses: ["DRAFT"] },
};

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requirePageUser();
  if (!can(u, "whatsapp.templates") && !can(u, "whatsapp.send")) redirect("/denied");
  const sp = await searchParams;
  const group = sp.s && GROUPS[sp.s] ? sp.s : "";
  const all = await prisma.waTemplate.findMany({ where: { status: { notIn: ["DELETED", "PENDING_DELETION"] } }, orderBy: [{ updatedAt: "desc" }], include: { _count: { select: { broadcasts: true } } } });
  const chatUses = await prisma.waMessage.groupBy({ by: ["templateId"], where: { templateId: { in: all.map((t) => t.id) }, broadcastId: null, direction: "out" }, _count: { _all: true } });
  const uses = new Map(chatUses.map((r) => [r.templateId, r._count._all]));
  const shown = group ? all.filter((t) => GROUPS[group].statuses.includes(t.status)) : all;
  const now = new Date();
  const when = (d: Date) => (sameDay(d, now) ? `היום ${fT(d)}` : fD(d));
  const editable = can(u, "whatsapp.templates");
  // missing, or kept with an old Waze link
  const readyMissing = Object.values(READY).filter((c) => !all.some((t) => t.title === c.title)).length + all.filter((t) => freshLinks(t.buttons)).length;

  return (
    <section className="wa-page">
      <WaHead
        u={u}
        tab="tpl"
        actions={
          editable ? (
            <>
              {readyMissing > 0 && <ReadyButton missing={readyMissing} />}
              <SyncButton />
              <Link className="btn primary" href="/whatsapp/templates/new">
                <Icon name="plus" />
                תבנית חדשה
              </Link>
            </>
          ) : null
        }
      />
      <p className="note-line tpl-note">
        הודעה ראשונה ללקוח, או הודעה כשעברו 24 שעות מההודעה האחרונה שלו, יוצאת רק כתבנית ש-Meta אישרה. האישור לוקח בדרך כלל כמה דקות, לפעמים עד יום. כשהלקוח כותב, אפשר לענות לו בחופשיות במשך 24 שעות.
      </p>
      <div className="tpl-filter">
        <div className="seg">
          <Link className={!group ? "on" : ""} href="/whatsapp/templates">
            הכול {all.length}
          </Link>
          {Object.entries(GROUPS).map(([k, g]) => {
            const n = all.filter((t) => g.statuses.includes(t.status)).length;
            return n || group === k ? (
              <Link key={k} className={group === k ? "on" : ""} href={`/whatsapp/templates?s=${k}`}>
                {g.label} {n}
              </Link>
            ) : null;
          })}
        </div>
      </div>
      {shown.length ? (
        <div className="tpl-grid">
          {shown.map((t) => {
            const buttons = parseButtons(t.buttons);
            const parts = [t.headerKind === "text" && t.header ? "כותרת" : "", buttons.length === 1 ? "כפתור אחד" : buttons.length ? `${buttons.length} כפתורים` : ""].filter(Boolean).join(" · ");
            const sent = uses.get(t.id) ?? 0;
            const used = [t._count.broadcasts ? (t._count.broadcasts === 1 ? "דיוור אחד" : `${t._count.broadcasts} דיוורים`) : "", sent ? `נשלחה ${sent} ${sent === 1 ? "פעם" : "פעמים"} מהשיחות` : ""].filter(Boolean).join(" · ");
            const stamp = t.status === "DRAFT" ? `נערכה ${when(t.updatedAt)}` : t.status === "PENDING" && t.submittedAt ? `הוגשה ${when(t.submittedAt)}` : t.status === "REJECTED" ? `נדחתה ${when(t.updatedAt)}` : `עודכנה ${when(t.updatedAt)}`;
            return (
              <Link key={t.id} className="wa-card" href={`/whatsapp/templates/${t.id}`}>
                <header>
                  <div>
                    <h3>{t.title}</h3>
                    <p>
                      <CatChip category={t.category} />
                    </p>
                  </div>
                  <TplStatus status={t.status} />
                </header>
                {t.reason && <p className="tpl-why">{t.reason}</p>}
                {t.categoryWas && t.categoryWas !== t.category && (
                  <p className="tpl-why info">
                    {t.category === "MARKETING" ? "הוגשה כ״שירות״ ו-Meta סיווגה אותה כ״שיווק״, ולכן היא תישלח רק למי שאישר דיוור." : "הוגשה כ״שיווק״ ו-Meta סיווגה אותה כ״שירות״."}
                  </p>
                )}
                <div className="wa-preview">
                  <span className="clamp">{t.body}</span>
                </div>
                <footer>
                  <span>{parts}</span>
                  <span>{used || stamp}</span>
                </footer>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="panel wa-none">
          <p className="muted">{all.length ? "אין תבניות בקבוצה הזו." : "עוד אין תבניות. תבנית ראשונה נוצרת בכפתור ״תבנית חדשה״, ואחרי ש-Meta תאשר אותה אפשר לשלוח אותה ללקוחות."}</p>
        </div>
      )}
    </section>
  );
}
