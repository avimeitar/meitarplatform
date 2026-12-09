// Saved views of the clients list: who sees which, who may change them, and the address that opens each one.
//   "me"    the person who made it (an agent's own views, a manager's own views)
//   "team"  everyone (made by a manager): an agent sees it on the clients they manage
//   "user"  one agent (made by a manager): it shows in that agent's list
// A manager also sees every agent's views, in a folder per agent.
import type { SavedView } from "@/generated/prisma/client";
import { VIEW_KEYS } from "./crm/leadViews";
import { prisma } from "./db";
import { can, type CurrentUser } from "./session";

export type ViewParams = Partial<Record<(typeof VIEW_KEYS)[number], string>>;
export type ShareWith = "me" | "team" | "user";

export const MAX_NAME = 50;

/** Only the view's own keys, as short text. */
export function cleanParams(raw: unknown): ViewParams {
  const out: ViewParams = {};
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const k of VIEW_KEYS) {
    const v = r[k];
    if (typeof v === "string" && v.trim() && v.length <= 400) out[k] = v.trim();
  }
  return out;
}

/**
 * An agent's view is about the clients they manage: the agent is kept as the view's client manager, so a manager
 * opening it sees the same clients. "הלקוחות שלי" is then that client manager, so it is not kept as the view.
 */
export function ownedParams(params: ViewParams, owner: string | null): ViewParams {
  if (!owner) return params;
  const { view, ...rest } = params;
  return { ...(view && view !== "mine" ? { view } : {}), ...rest, owner };
}

export function viewHref(v: Pick<SavedView, "id" | "params">): string {
  return `/leads?${new URLSearchParams({ sv: v.id, ...cleanParams(v.params) })}`;
}

/** Two addresses have the same filters and order (an agent's address never carries the client manager it is kept with). The built-in view is compared once resolved. */
export function sameParams(a: ViewParams, b: ViewParams, manager: boolean): boolean {
  const keys = VIEW_KEYS.filter((k) => k !== "view" && (manager || k !== "owner"));
  return keys.every((k) => (a[k] ?? "") === (b[k] ?? ""));
}

export const canEditView = (v: Pick<SavedView, "createdById">, u: CurrentUser) => v.createdById === u.id || can(u, "leads.assign");

export type VisibleViews = {
  mine: (SavedView & { from: string | null })[];
  team: SavedView[];
  people: { id: string; name: string; views: SavedView[] }[];
};

/** The views a person sees: their own and those made for them, the team's, and (for a manager) every agent's. */
export async function visibleViews(u: CurrentUser): Promise<VisibleViews> {
  const manager = can(u, "leads.assign");
  const rows = await prisma.savedView.findMany({
    where: manager ? {} : { OR: [{ createdById: u.id, shareWith: "me" }, { shareWith: "user", forUserId: u.id }, { shareWith: "team" }] },
    orderBy: [{ name: "asc" }],
    take: 300,
  });
  const ids = [...new Set(rows.flatMap((r) => [r.createdById, r.forUserId]).filter((x): x is string => !!x))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const name = new Map(users.map((x) => [x.id, x.name]));
  const out: VisibleViews = { mine: [], team: [], people: [] };
  const folders = new Map<string, SavedView[]>();
  for (const r of rows) {
    if (r.shareWith === "team") out.team.push(r);
    else if (r.shareWith === "me" && r.createdById === u.id) out.mine.push({ ...r, from: null });
    else if (r.shareWith === "user" && r.forUserId === u.id) out.mine.push({ ...r, from: name.get(r.createdById) ?? null });
    else if (manager) {
      const person = r.shareWith === "user" ? r.forUserId : r.createdById;
      if (person) folders.set(person, [...(folders.get(person) ?? []), r]);
    }
  }
  out.people = [...folders.entries()].map(([id, views]) => ({ id, name: name.get(id) ?? "לא ידוע", views })).sort((a, b) => a.name.localeCompare(b.name, "he"));
  return out;
}

/** One view, if this person may see it. */
export async function findVisibleView(u: CurrentUser, id: string): Promise<SavedView | null> {
  const v = await prisma.savedView.findUnique({ where: { id } });
  if (!v) return null;
  if (can(u, "leads.assign") || v.shareWith === "team" || (v.shareWith === "me" && v.createdById === u.id) || (v.shareWith === "user" && v.forUserId === u.id)) return v;
  return null;
}
