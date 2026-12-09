import Link from "next/link";
import { Icon } from "@/components/Icon";
import { fD, fT, relTime } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { metaConfig } from "@/lib/meta";
import { ACCOUNT_STATUS, ADS_NEEDED, accountUsable, adsConnection } from "@/lib/metaAds";
import { capiSettings, capiStats } from "@/lib/metaCapi";
import { STAGE_EVENTS, STAGE_LABELS } from "@/lib/metaStages";
import { requirePageUser } from "@/lib/session";
import { SettingsScreen, type SettingsData } from "./SettingsScreen";
import "../campaigns.css";

export const metadata = { title: "הגדרות קמפיינים" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const when = (d: Date) => `${fD(d)}.${String(d.getFullYear()).slice(2)} ${fT(d)}`;

export default async function CampaignSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser("campaigns.manage");
  const sp = await searchParams;
  const [conn, accounts, capi, stats] = await Promise.all([
    adsConnection(),
    prisma.metaAdAccount.findMany({ where: { active: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    capiSettings(),
    capiStats(),
  ]);
  const expires = conn?.expiresAt ? new Date(conn.expiresAt) : null;
  const d: SettingsData = {
    configured: !!metaConfig(),
    status: one(sp.ads) ? { kind: one(sp.ads), accounts: one(sp.accounts), missing: one(sp.missing), why: one(sp.why).slice(0, 200) } : null,
    conn: conn
      ? {
          kind: conn.kind,
          name: conn.name,
          by: conn.byName,
          at: when(new Date(conn.at)),
          expires: expires ? fD(expires) + `.${String(expires.getFullYear()).slice(2)}` : null,
          expiresSoon: !!expires && expires.getTime() - Date.now() < 10 * 86_400_000,
          missing: conn.scopes.length ? ADS_NEEDED.filter((s) => !conn.scopes.includes(s)) : [],
          lastError: conn.lastError,
        }
      : null,
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      business: a.business,
      status: ACCOUNT_STATUS[a.status] ?? String(a.status),
      usable: accountUsable(a.status),
      isDefault: a.isDefault,
      synced: a.lastSyncAt ? relTime(a.lastSyncAt) : null,
      lastError: a.lastError,
    })),
    capi: {
      enabled: capi.enabled,
      datasetId: capi.datasetId ?? "",
      datasetName: capi.datasetName,
      ownToken: capi.ownToken,
      lastSent: capi.lastSentAt ? relTime(new Date(capi.lastSentAt)) : null,
      lastError: capi.lastError,
      lastErrorAt: capi.lastErrorAt ? relTime(new Date(capi.lastErrorAt)) : null,
    },
    stats: {
      ...stats.counts,
      byStage: stats.byStage.map((s) => ({ stage: s.stage, label: STAGE_LABELS[s.stage], event: STAGE_EVENTS[s.stage], sent: s.sent })),
      failures: stats.failures.map((f) => ({ at: when(f.at), stage: STAGE_LABELS[f.stage as keyof typeof STAGE_LABELS] ?? f.stage, error: f.error ?? "", leadId: f.leadId })),
    },
  };
  return (
    <section className="cp cp-settings">
      <Link href="/campaigns" className="back cp-back">
        <Icon name="back" />
        הקמפיינים
      </Link>
      <div className="page-head">
        <div>
          <h1>הגדרות קמפיינים</h1>
          <p className="sub">החיבור לחשבון המודעות של פייסבוק, ושליחת תוצאות הטיפול בלידים בחזרה לפייסבוק.</p>
        </div>
      </div>
      <SettingsScreen d={d} />
    </section>
  );
}
