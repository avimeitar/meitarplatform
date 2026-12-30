import Link from "next/link";
import { redirect } from "next/navigation";
import { Overlays } from "@/components/ui/Overlays";
import { authConfigured } from "@/lib/auth";
import { requirePageUser } from "@/lib/session";
import { setTaxOwners, taxAllowed, taxOwners } from "@/lib/tax";
import { TaxNav } from "./TaxNav";
import { ScopeSwitch } from "./ScopeSwitch";
import { taxScope } from "./scope";
import "./tax.css";

export const dynamic = "force-dynamic";
export const metadata = { title: { default: "החזרי מס", template: "%s · החזרי מס" } };

/** The tax refunds: their own place, look and menu. Only the system administrators it belongs to get in. */
export default async function TaxLayout({ children }: { children: React.ReactNode }) {
  if (!authConfigured().ok) redirect("/login");
  const u = await requirePageUser();
  const owners = await taxOwners();
  if (!(await taxAllowed(u, owners))) redirect("/denied");
  // the first administrator to open it makes it theirs: from then on no one else sees it unless they add them
  if (!owners.length) await setTaxOwners([u.id]);
  return (
    <div className="tx">
      <Overlays>
        <header className="tx-top">
          <div className="tx-brand">
            <span className="tx-mark" aria-hidden="true">₪</span>
            <div>
              <b>החזרי מס</b>
              <small>ניהול הקמפיין · רק לך</small>
            </div>
          </div>
          <TaxNav />
          <ScopeSwitch value={await taxScope()} />
          <Link className="tx-back" href="/dashboard">
            חזרה למערכת הנדל״ן
          </Link>
        </header>
        <main className="tx-main">{children}</main>
      </Overlays>
    </div>
  );
}
