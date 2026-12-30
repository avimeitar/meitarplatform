import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { TAX_STATUS, type TaxStatus } from "@/lib/tax";
import { TaxLeadCard } from "./TaxLeadCard";

export const metadata = { title: "ליד" };

/** The fields that came from the form, other than the ones already shown. */
function formFields(payload: unknown): [string, string][] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const skip = /^(name|full_name|phone|phone_number|email|campaign|campaign_name|adset|adset_name|ad|ad_name|form|form_name|platform|key|id|created_time)$/i;
  return Object.entries(payload as Record<string, unknown>)
    .filter(([k, v]) => !skip.test(k) && (typeof v === "string" || typeof v === "number") && String(v).trim())
    .map(([k, v]) => [k.replace(/_/g, " "), String(v)] as [string, string])
    .slice(0, 30);
}

export default async function TaxLeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const l = await prisma.taxLead.findUnique({ where: { id }, include: { notes: { orderBy: { createdAt: "desc" } } } });
  if (!l) notFound();
  const st = TAX_STATUS[l.status as TaxStatus];
  return (
    <>
      <p style={{ margin: "0 0 10px" }}>
        <Link href="/tax/leads">→ לכל הלידים</Link>
      </p>
      <div className="tx-head">
        <div>
          <h1>{l.name}</h1>
          <p>
            <span className={"tx-st " + (st?.tone ?? "new")}>{st?.l ?? l.status}</span>
            {l.lostReason ? ` · ${l.lostReason}` : ""} · <span dir="ltr">{formatPhone(l.phone)}</span>
          </p>
        </div>
      </div>
      <TaxLeadCard
        lead={{
          id: l.id,
          name: l.name,
          phone: l.phone,
          email: l.email ?? "",
          status: l.status,
          campaign: l.campaign ?? "",
          topic: l.topic,
          refund: l.refund,
          fee: l.fee,
          nextAt: l.nextAt?.toISOString() ?? null,
          createdAt: l.createdAt.toISOString(),
          ad: [l.adset, l.ad, l.form, l.platform].filter(Boolean).join(" · "),
          fields: formFields(l.payload),
          notes: l.notes.map((n) => ({ id: n.id, kind: n.kind, text: n.text, by: n.byName, at: n.createdAt.toISOString() })),
        }}
      />
    </>
  );
}
