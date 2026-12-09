import Link from "next/link";
import { redirect } from "next/navigation";
import { Icon } from "@/components/Icon";
import { appBaseURL } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { accountUsable, adPages, adsConnection, adsErrorText, type AdPage } from "@/lib/metaAds";
import { capiDatasetId } from "@/lib/metaCapi";
import { requirePageUser } from "@/lib/session";
import { Wizard } from "./Wizard";
import "../campaigns.css";

export const metadata = { title: "קמפיין חדש" };

export default async function NewCampaignPage() {
  await requirePageUser("campaigns.manage");
  if (!(await adsConnection())) redirect("/campaigns/settings");
  const [accounts, projects, dataset] = await Promise.all([
    prisma.metaAdAccount.findMany({ where: { active: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    prisma.project.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    capiDatasetId(),
  ]);
  let pages: AdPage[] = [];
  let pagesError: string | null = null;
  try {
    pages = await adPages();
  } catch (e) {
    pagesError = adsErrorText(e);
  }
  return (
    <section className="cp cp-new">
      <Link href="/campaigns" className="back cp-back">
        <Icon name="back" />
        הקמפיינים
      </Link>
      <div className="page-head">
        <div>
          <h1>קמפיין לידים חדש</h1>
          <p className="sub">בפייסבוק ובאינסטגרם, עם טופס לידים שנכנס ישר למערכת. הקמפיין נשמר מושהה, ומתחיל לרוץ רק כשמפרסמים אותו.</p>
        </div>
      </div>
      {pagesError && (
        <p className="warn-line cp-line">
          <Icon name="alert" />
          <span>לא הצלחנו לקרוא את העמודים מפייסבוק: {pagesError}</span>
        </p>
      )}
      <Wizard
        accounts={accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, usable: accountUsable(a.status) }))}
        projects={projects}
        pages={pages}
        capiReady={!!dataset}
        privacyUrl={`${appBaseURL()}/privacy`}
      />
    </section>
  );
}
