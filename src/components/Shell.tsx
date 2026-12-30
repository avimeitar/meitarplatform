"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, Fragment, Suspense, useContext, useEffect, useState, type ReactNode } from "react";
import { signOutAction } from "@/app/actions/auth";
import { Icon, type IconName } from "@/components/Icon";
import { useDrawer, Overlays } from "@/components/ui/Overlays";
import { NewLeadForm, type PersonOption, type ProjectOption } from "@/components/leads/NewLeadForm";
import { ShiftButton, type ShiftInfo } from "@/components/hours/ShiftButton";
import { ShellDataProvider } from "@/components/ShellData";
import type { ClientLists } from "@/lib/lists";
import { TaskReminders } from "@/components/crm/TaskReminders";
import { PresenceTracker } from "@/components/crm/PresenceTracker";
import type { Permission } from "@/lib/permissions";

// Opens the "new lead" form from anywhere (for example from an empty search, with the number filled in).
const NewLeadCtx = createContext<(prefill?: string) => void>(() => {});
export const useNewLead = () => useContext(NewLeadCtx);

/** management: the system administrators, who see the management screens and look different in the menu */
export type ShellUser = { id: string; name: string; firstName: string; roleName: string; permissions: Permission[]; management?: boolean; tax?: boolean; archive?: boolean };
export type NavCounts = Partial<Record<"work" | "leads" | "wa" | "meetings" | "tasks", number>>;

// hours: shown to whoever reports hours, and to whoever manages them
export type SavedViewLink = { id: string; name: string; href: string };
type NavItem = { href: string; label: string; icon: IconName; key?: keyof NavCounts; need?: Permission[]; hours?: true; admin?: true; tax?: true; archive?: true };
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "עבודה יומית",
    items: [
      { href: "/dashboard", label: "ראשי", icon: "home" },
      { href: "/work", label: "תור שיחות", icon: "phone", key: "work" },
      { href: "/leads", label: "לקוחות", icon: "users", key: "leads" },
      { href: "/whatsapp", label: "וואטסאפ", icon: "wa", key: "wa", need: ["whatsapp.chat", "whatsapp.send", "whatsapp.templates"] },
      { href: "/meetings", label: "פגישות", icon: "cal", key: "meetings" },
      { href: "/calendar", label: "יומן פגישות", icon: "layout" },
      { href: "/tasks", label: "משימות", icon: "check", key: "tasks" },
      { href: "/hours", label: "שעות עבודה", icon: "clock", hours: true },
    ],
  },
  {
    group: "ניהול",
    items: [
      { href: "/team", label: "נציגים", icon: "users", admin: true },
      { href: "/performance", label: "ביצועים", icon: "chart", need: ["reports.view"] },
      { href: "/projects", label: "פרויקטים", icon: "grid", need: ["reports.view"] },
      { href: "/deals", label: "עסקאות סגורות", icon: "key", need: ["reports.view"] },
      { href: "/campaigns", label: "עלות לליד ולעסקה", icon: "mega", admin: true },
      { href: "/tax", label: "החזרי מס", icon: "key", tax: true },
    ],
  },
  {
    group: "הגדרות",
    items: [
      { href: "/users", label: "משתמשים", icon: "users", need: ["users.manage"] },
      { href: "/roles", label: "הרשאות", icon: "shield", need: ["roles.manage"] },
      { href: "/automations", label: "אוטומציות", icon: "zap", admin: true },
      { href: "/intake", label: "קליטת לידים", icon: "link", need: ["settings.manage"] },
      { href: "/settings", label: "רשימות והגדרות", icon: "filter", need: ["lists.manage"] },
      { href: "/import", label: "ייבוא מפיירברי", icon: "upload", need: ["leads.import"] },
      { href: "/audit", label: "יומן פעולות", icon: "list", need: ["audit.view"] },
      { href: "/archive", label: "ארכיון", icon: "archive", archive: true },
    ],
  },
];

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return (p[0]?.[0] ?? "") + (p[1]?.[0] ?? "");
}

function ShellInner({ user, counts, projects, people, shift, leadOwner, lists, views, theme, children }: { theme?: string; user: ShellUser; counts: NavCounts; projects: ProjectOption[]; people: PersonOption[]; shift: ShiftInfo; leadOwner: string | null; lists: ClientLists; views: SavedViewLink[]; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const drawer = useDrawer();
  // the person's own colors, also for the drawers and sheets outside this box
  useEffect(() => {
    const root = document.documentElement;
    if (theme && theme !== "default") root.dataset.theme = theme;
    else delete root.dataset.theme;
    return () => {
      delete root.dataset.theme;
    };
  }, [theme]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  const [q, setQ] = useState("");
  const has = (p: Permission) => user.permissions.includes(p);

  useEffect(() => {
    setMenuOpen(false);
    setMeOpen(false);
  }, [pathname]);

  // the phone menu: focus moves into it when it opens, and Escape closes it
  useEffect(() => {
    if (!menuOpen) return;
    document.querySelector<HTMLElement>(".side .nav a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      document.querySelector<HTMLElement>(".top .menu-btn")?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const active = (href: string) => pathname === href || pathname.startsWith(href + "/");

  function openNewLead(prefill?: string) {
    drawer.open({ title: "לקוח חדש", content: <NewLeadForm projects={projects} people={people} sources={lists.sources} canAssign={has("leads.assign")} me={user} defaultOwner={people.find((p) => p.id === leadOwner) ?? null} prefill={prefill} /> });
  }

  async function signOut() {
    await signOutAction();
    window.location.assign("/login");
  }

  return (
    <NewLeadCtx.Provider value={openNewLead}>
    <div className={"app" + (theme && theme !== "default" ? " theme-" + theme : "")}>
      <aside id="side-menu" className={"side" + (menuOpen ? " open" : "")} aria-label="תפריט">
        <button type="button" className="ib side-close" aria-label="סגירת התפריט" onClick={() => setMenuOpen(false)}>
          <Icon name="x" />
        </button>
        <div className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/logo-white.webp" alt="מיתר נדל״ן והשקעות" />
        </div>
        <nav className="nav" aria-label="ניווט ראשי">
          {NAV.map((g) => {
            const items = g.items.filter((it) => (it.archive ? !!user.archive : it.tax ? !!user.tax : it.admin ? !!user.management : it.hours ? shift.tracked || has("hours.manage") : !it.need || it.need.some(has)));
            if (!items.length) return null;
            return (
              <div key={g.group}>
                <p className="nav-group">{g.group}</p>
                {items.map((it) => {
                  const n = it.key ? counts[it.key] : 0;
                  return (
                    <Fragment key={it.href}>
                      <Link href={it.href} className={(active(it.href) ? "on" : "") + (it.tax ? " nav-tax" : "")} aria-current={active(it.href) ? "page" : undefined}>
                        <Icon name={it.icon} />
                        {it.label}
                        {n ? <span className="count">{n}</span> : null}
                      </Link>
                      {/* the person's saved views of the clients list */}
                      {it.href === "/leads" && views.length > 0 && (
                        <Suspense fallback={<ViewLinks views={views} current={null} />}>
                          <CurrentViewLinks views={views} />
                        </Suspense>
                      )}
                    </Fragment>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="me-wrap">
          <button type="button" className={"me" + (user.management ? " mgmt" : "")} aria-expanded={meOpen} onClick={() => setMeOpen((v) => !v)}>
            <span className="av p1">{initials(user.name)}</span>
            <div>
              <b>{user.name}</b>
              <small>
                {user.management && <span className="mgmt-tag">הנהלה</span>}
                {user.roleName}
              </small>
            </div>
            <Icon name="chev" />
          </button>
          {meOpen && (
            <div className="me-pop">
              <Link href="/account">
                <Icon name="lock" />
                החשבון שלי והסיסמה
              </Link>
              <button type="button" onClick={signOut}>
                <Icon name="out" />
                יציאה מהמערכת
              </button>
            </div>
          )}
        </div>
      </aside>
      {menuOpen && <div className="scrim side-scrim" onClick={() => setMenuOpen(false)} />}

      <header className="top">
        <button type="button" className="ib mob menu-btn" aria-label="פתיחת התפריט" aria-expanded={menuOpen} aria-controls="side-menu" onClick={() => setMenuOpen(true)}>
          <Icon name="menu" />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="top-mark mob" src="/brand/mark-blue.webp" alt="" />
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            const v = q.trim();
            router.push(v ? `/leads?q=${encodeURIComponent(v)}` : "/leads");
          }}
        >
          <Icon name="search" />
          <input type="search" placeholder="חיפוש לפי שם או טלפון" aria-label="חיפוש לקוחות" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <ShiftButton info={shift} />
        {has("leads.create") && (
          <button type="button" className="btn primary new-lead" onClick={() => openNewLead()}>
            <Icon name="plus" />
            לקוח חדש
          </button>
        )}
      </header>

      <main className="main" id="main">
        {children}
      </main>
      <TaskReminders />
      <PresenceTracker />

      <nav className="tabbar" aria-label="ניווט מהיר">
        {[
          { href: "/dashboard", label: "ראשי", icon: "home" as IconName },
          { href: "/leads", label: "לקוחות", icon: "users" as IconName },
          { href: "/work", label: "תור שיחות", icon: "phone" as IconName },
          { href: "/meetings", label: "פגישות", icon: "cal" as IconName },
        ].map((t) => (
          <Link key={t.href} href={t.href} className={active(t.href) ? "on" : ""} aria-current={active(t.href) ? "page" : undefined}>
            <Icon name={t.icon} />
            {t.label}
          </Link>
        ))}
        <button type="button" aria-expanded={menuOpen} aria-controls="side-menu" onClick={() => setMenuOpen(true)}>
          <Icon name="menu" />
          עוד
        </button>
      </nav>
    </div>
    </NewLeadCtx.Provider>
  );
}

/** The person's saved views, under "לקוחות" in the menu. */
function ViewLinks({ views, current }: { views: SavedViewLink[]; current: string | null }) {
  return (
    <div className="nav-sub" aria-label="התצוגות שלי">
      {views.map((v) => (
        <Link key={v.id} href={v.href} className={current === v.id ? "on" : ""} aria-current={current === v.id ? "page" : undefined}>
          {v.name}
        </Link>
      ))}
    </div>
  );
}

function CurrentViewLinks({ views }: { views: SavedViewLink[] }) {
  const pathname = usePathname();
  const sv = useSearchParams().get("sv");
  return <ViewLinks views={views} current={pathname === "/leads" ? sv : null} />;
}

export function Shell(props: { user: ShellUser; counts: NavCounts; projects: ProjectOption[]; people: PersonOption[]; shift: ShiftInfo; meetingHost: string | null; leadOwner: string | null; lists: ClientLists; appUrl: string; views: SavedViewLink[]; theme?: string; children: ReactNode }) {
  // above the overlays, so sheets opened in the drawer can read it too
  return (
    <ShellDataProvider value={{ meId: props.user.id, meName: props.user.firstName, appUrl: props.appUrl, people: props.people, meetingHost: props.meetingHost, lists: props.lists }}>
      <Overlays>
        <ShellInner {...props} />
      </Overlays>
    </ShellDataProvider>
  );
}
