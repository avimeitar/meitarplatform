// Reading from Fireberry's REST API (api.fireberry.com), for copying what is still open there into the new system.
// Read only: nothing here writes to Fireberry. Fireberry gives at most 50 rows a page and 10 pages a query,
// and answers 429 when asked too fast, so queries go one at a time with a short pause.
import { prisma } from "./db";
import { openToken, sealToken } from "./meta";

const BASE = "https://api.fireberry.com";
const TOKEN_KEY = "fireberry.token";
const PAUSE_MS = 250;

export type FbRecord = Record<string, unknown>;

export class FireberryError extends Error {}

/** The token: saved (encrypted) from the screen, or FIREBERRY_TOKEN on the server. */
export async function fireberryToken(): Promise<string | null> {
  const s = await prisma.setting.findUnique({ where: { key: TOKEN_KEY } });
  const sealed = typeof s?.value === "string" ? s.value : null;
  if (sealed) {
    try {
      return openToken(sealed);
    } catch {
      return null;
    }
  }
  return process.env.FIREBERRY_TOKEN?.trim() || null;
}

export async function saveFireberryToken(token: string | null): Promise<void> {
  if (!token) {
    await prisma.setting.deleteMany({ where: { key: TOKEN_KEY } });
    return;
  }
  await prisma.setting.upsert({ where: { key: TOKEN_KEY }, update: { value: sealToken(token) }, create: { key: TOKEN_KEY, value: sealToken(token) } });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class Fireberry {
  constructor(
    private token: string,
    private doFetch: FetchLike = fetch,
    private pause = PAUSE_MS,
  ) {}

  private async call(path: string, body?: unknown): Promise<unknown> {
    let wait = 2000;
    for (let attempt = 0; ; attempt++) {
      await sleep(this.pause);
      let res: Response;
      try {
        res = await this.doFetch(BASE + path, {
          method: body ? "POST" : "GET",
          headers: { tokenid: this.token, "Content-Type": "application/json", Accept: "application/json" },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(60_000),
        });
      } catch {
        if (attempt < 3) {
          await sleep(wait);
          wait *= 2;
          continue;
        }
        throw new FireberryError("אין חיבור לפיירברי כרגע. אפשר לנסות שוב בעוד כמה דקות");
      }
      if (res.status === 401 || res.status === 403) throw new FireberryError("פיירברי לא מקבלת את הטוקן. צריך להעתיק אותו שוב מפיירברי: הגדרות ← כלים ← ממשקי אינטרנט ומרכזיות");
      if ((res.status === 429 || res.status >= 500) && attempt < 6) {
        await sleep(wait);
        wait = Math.min(wait * 2, 30_000);
        continue;
      }
      if (!res.ok) throw new FireberryError(`פיירברי ענתה בשגיאה (${res.status})`);
      return res.json();
    }
  }

  /** Every row that matches, in pages. Throws when there are more than Fireberry gives for one query (500). */
  async query(objecttype: number, query: string, fields = "*", sortBy = "createdon"): Promise<FbRecord[]> {
    const out: FbRecord[] = [];
    for (let page = 1; page <= 10; page++) {
      const d = (await this.call("/api/query", { objecttype, page_size: 50, page_number: page, fields, query, sort_by: sortBy, sort_type: "asc" })) as {
        success?: boolean;
        data?: { Data?: FbRecord[]; IsLastPage?: boolean };
        Message?: string;
      };
      if (!d?.data) throw new FireberryError(`פיירברי לא הבינה את הבקשה${d?.Message ? `: ${d.Message}` : ""}`);
      out.push(...(d.data.Data ?? []));
      if (d.data.IsLastPage !== false) return out;
    }
    throw new FireberryError("יותר מ-500 רשומות בבקשה אחת לפיירברי");
  }

  /** The same query for many ids, a few at a time (one long OR query each). */
  async queryIds(objecttype: number, field: string, ids: string[], fields = "*", extra = ""): Promise<FbRecord[]> {
    const out: FbRecord[] = [];
    for (let i = 0; i < ids.length; i += 10) {
      const part = ids.slice(i, i + 10).map((id) => `(${field} = '${safeId(id)}')`).join(" OR ");
      out.push(...(await this.query(objecttype, extra ? `(${part}) AND ${extra}` : part, fields)));
    }
    return out;
  }
}

/** Fireberry ids are GUIDs. Anything else is refused, so nothing odd ever goes into a query. */
export function safeId(id: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new FireberryError("מזהה לא תקין מפיירברי");
  return id;
}

/** A user's status comes as 1 / 2, or as its label ("פעיל" / "לא פעיל") when fields are named in the query. */
export function isActiveUser(u: FbRecord): boolean {
  return u.statuscode === 1 || u.statuscode === "1" || u.statuscode === "פעיל";
}

/** Fireberry's users, the active ones first. */
export async function fireberryUsers(fb: Fireberry): Promise<{ id: string; name: string; active: boolean }[]> {
  const rows = await fb.query(OBJ.user, "", "crmuserid,fullname,statuscode", "fullname");
  return rows.map((x) => ({ id: String(x.crmuserid), name: String(x.fullname ?? "").trim(), active: isActiveUser(x) })).sort((a, z) => Number(z.active) - Number(a.active));
}

export const OBJ = { account: 1, meeting: 6, note: 7, user: 9, task: 10 } as const;
