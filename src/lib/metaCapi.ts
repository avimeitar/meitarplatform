// Sending clients' stages to Meta: the Conversions API for CRM ("conversion leads"). The stages are queued in
// metaStages.ts, in the same transaction as each status change; this sends them every minute, keeps the settings
// (the CRM dataset and, optionally, its own token), and sends test events.
//
// Meta's rules this follows: action_source "system_generated", custom_data.event_source "crm", the lead's id in
// user_data.lead_id (a number), events at most 7 days old, and one wrong event makes Meta drop the whole request,
// so a refused batch is sent again one by one to find it.
import { createHash } from "node:crypto";
import { prisma } from "./db";
import { graph, MetaError, metaConfig, openToken, sealToken } from "./meta";
import { adsClient, AdsError, adsErrorText, probeToken, syncAll, type AdsClient } from "./metaAds";
import { CAPI_KEY, MAX_AGE_MS, STAGE_EVENTS, STAGES, type Stage } from "./metaStages";

/** How Meta sees the system in Events Manager. */
export const LEAD_EVENT_SOURCE = "Meitar CRM";
const BATCH = 100;
const MAX_ATTEMPTS = 10;

// ---------------------------------------------------------------- settings

type CapiStored = {
  enabled: boolean;
  /** the dataset (pixel) made for the CRM in Events Manager */
  datasetId: string | null;
  datasetName: string | null;
  /** sealed. null: the ads connection's token sends the events */
  token: string | null;
  /** appsecret_proof for the token above (a token made in Events Manager belongs to another app, and takes none) */
  proof: boolean;
};
type CapiState = { lastSentAt: string | null; lastError: string | null; lastErrorAt: string | null };

export type CapiSettings = Omit<CapiStored, "token"> & CapiState & { ownToken: boolean };

const STATE_KEY = "meta.capi.state";
const EMPTY: CapiStored = { enabled: false, datasetId: null, datasetName: null, token: null, proof: true };

async function readCapi(): Promise<CapiStored> {
  const row = await prisma.setting.findUnique({ where: { key: CAPI_KEY } });
  const v = row?.value;
  return { ...EMPTY, ...(v && typeof v === "object" && !Array.isArray(v) ? (v as Partial<CapiStored>) : {}) };
}

async function readState(): Promise<CapiState> {
  const row = await prisma.setting.findUnique({ where: { key: STATE_KEY } });
  const v = (row?.value ?? {}) as Partial<CapiState>;
  return { lastSentAt: v.lastSentAt ?? null, lastError: v.lastError ?? null, lastErrorAt: v.lastErrorAt ?? null };
}

/** What the sender saw last; written by the sender only, so it never races the settings screen. */
async function writeState(patch: Partial<CapiState>): Promise<void> {
  const next = { ...(await readState()), ...patch };
  await prisma.setting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value: next as never }, update: { value: next as never } });
}

export async function capiSettings(): Promise<CapiSettings> {
  const { token, ...rest } = await readCapi();
  return { ...rest, ...(await readState()), ownToken: !!token };
}

/** The dataset conversion-lead campaigns optimize with: only when the stages are actually being sent. */
export async function capiDatasetId(): Promise<string | null> {
  const s = await readCapi();
  return s.enabled && s.datasetId ? s.datasetId : null;
}

async function capiClient(s: CapiStored): Promise<AdsClient> {
  if (s.token) {
    const cfg = metaConfig();
    if (!cfg) throw new AdsError("החיבור לפייסבוק עוד לא הוגדר במערכת (META_APP_ID ו-META_APP_SECRET)");
    return { cfg, token: openToken(s.token), opts: { proof: s.proof } };
  }
  return adsClient();
}

export type CapiInput = { enabled: boolean; datasetId: string; token: string | null; clearToken: boolean };

/** Saves the settings. A new token is checked first; the dataset's name is read to show it was reached. */
export async function saveCapi(input: CapiInput): Promise<{ datasetName: string | null; warning: string | null }> {
  const cfg = metaConfig();
  if (!cfg) throw new AdsError("החיבור לפייסבוק עוד לא הוגדר במערכת (META_APP_ID ו-META_APP_SECRET)");
  const datasetId = input.datasetId.trim();
  if (!/^\d{5,30}$/.test(datasetId)) throw new AdsError("המספר של מערך הנתונים (Dataset ID) לא תקין: רק ספרות, כמו שהוא מופיע במנהל האירועים");
  const current = await readCapi();
  let token = current.token;
  let proof = current.proof;
  if (input.token?.trim()) {
    const t = input.token.trim();
    if (!/^[A-Za-z0-9|_.-]{20,1000}$/.test(t)) throw new AdsError("זה לא נראה כמו טוקן של פייסבוק");
    proof = (await probeToken(cfg, t)).proof;
    token = sealToken(t);
  } else if (input.clearToken) {
    token = null;
    proof = true;
  }
  const c: AdsClient | null = token ? { cfg, token: openToken(token), opts: { proof } } : await adsClient().catch(() => null);
  if (!c) throw new AdsError("צריך טוקן ששולח את האירועים: לחבר את חשבון המודעות, או להדביק טוקן של מערך הנתונים");
  // a token made in Events Manager may be allowed to send events and not to read the dataset: that is fine
  const ds = await graph<{ id: string; name?: string }>(cfg, datasetId, c.token, { fields: "id,name" }, "GET", c.opts).catch(() => null);
  const next: CapiStored = { enabled: input.enabled, datasetId, datasetName: ds?.name ?? null, token, proof };
  await prisma.setting.upsert({ where: { key: CAPI_KEY }, create: { key: CAPI_KEY, value: next as never }, update: { value: next as never } });
  if (input.enabled) await writeState({ lastError: null, lastErrorAt: null });
  return { datasetName: next.datasetName, warning: ds ? null : "לא הצלחנו לקרוא את מערך הנתונים עם הטוקן. אם אירוע הבדיקה מגיע למנהל האירועים, הכול תקין" };
}

// ---------------------------------------------------------------- what Meta gets

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** A phone number as Meta hashes it: digits only, with the country code (+972 50-123-4567 → 972501234567). */
export function phoneHash(phone: string | null | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  return d.length >= 8 ? sha(d) : null;
}

export function emailHash(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? sha(e) : null;
}

export type OutEvent = { metaLeadId: string; eventName: string; eventTime: Date; phone?: string | null; email?: string | null };

/**
 * The events as JSON for Meta. lead_id goes as a plain number, written as digits: Meta's lead ids are longer than a
 * JavaScript number holds exactly. The phone and email, hashed, help Meta when it can't match by the lead's id.
 */
export function eventsJson(events: OutEvent[]): string {
  const data = events.map((e) => {
    if (!/^\d{1,30}$/.test(e.metaLeadId)) throw new Error("bad lead id");
    const ph = phoneHash(e.phone);
    const em = emailHash(e.email);
    return {
      event_name: e.eventName,
      event_time: Math.floor(e.eventTime.getTime() / 1000),
      action_source: "system_generated",
      user_data: { lead_id: `@@lead:${e.metaLeadId}@@`, ...(ph ? { ph: [ph] } : {}), ...(em ? { em: [em] } : {}) },
      custom_data: { event_source: "crm", lead_event_source: LEAD_EVENT_SOURCE },
    };
  });
  return JSON.stringify(data).replace(/"@@lead:(\d{1,30})@@"/g, "$1");
}

type Reply = { events_received?: number; messages?: string[]; fbtrace_id?: string };

async function post(c: AdsClient, datasetId: string, events: OutEvent[], testCode?: string): Promise<Reply> {
  return graph<Reply>(c.cfg, `${datasetId}/events`, c.token, { data: eventsJson(events), ...(testCode ? { test_event_code: testCode } : {}) }, "POST", { ...c.opts, timeout: 30_000 });
}

// ---------------------------------------------------------------- sending

type Claimed = { id: string; leadId: string; metaLeadId: string; stage: string; eventName: string | null; eventTime: Date; attempts: number };
type Who = Map<string, { phone: string; email: string | null }>;
type Tally = { sent: number; failed: number; retry: number };

/** Failures that pass by themselves: Facebook not answering, or asking to slow down. */
const TRANSIENT = new Set([1, 2, 4, 17, 32, 341, 613, 80004]);
const transient = (e: MetaError) => e.status === 0 || e.status >= 500 || (e.code !== null && TRANSIENT.has(e.code));
/** Failures of the token or its permissions: nothing can be sent until someone fixes the connection. */
const blocked = (e: MetaError) => e.code === 190 || e.code === 102 || e.code === 10 || (e.code !== null && e.code >= 200 && e.code < 300);

/** Back to the queue, tried again later (2, 4, 8 ... up to 120 minutes); after many tries, failed. `tried: false` for rows not sent at all. */
async function release(rows: Claimed[], now: Date, e: MetaError | null, tried = true): Promise<void> {
  for (const r of rows) {
    if (!tried) {
      await prisma.metaEvent.update({ where: { id: r.id }, data: { status: "pending", lockedAt: null, attempts: { decrement: 1 } } });
      continue;
    }
    const last = r.attempts >= MAX_ATTEMPTS;
    await prisma.metaEvent.update({
      where: { id: r.id },
      data: {
        status: last ? "failed" : "pending",
        lockedAt: null,
        sendAfter: new Date(now.getTime() + Math.min(2 ** r.attempts, 120) * 60_000),
        ...(e ? { error: e.message.slice(0, 500), trace: e.trace } : {}),
      },
    });
  }
}

const outOf = (r: Claimed, who: Who): OutEvent => ({
  metaLeadId: r.metaLeadId,
  eventName: r.eventName || STAGE_EVENTS[r.stage as Stage] || r.stage,
  eventTime: r.eventTime,
  phone: who.get(r.leadId)?.phone ?? null,
  email: who.get(r.leadId)?.email ?? null,
});

/** Sends rows; a refused batch is split so the one wrong event is found. "stop": the rest waits for the next round. */
async function sendRows(c: AdsClient, datasetId: string, rows: Claimed[], who: Who, now: Date, out: Tally): Promise<{ stop: MetaError | null }> {
  try {
    const r = await post(c, datasetId, rows.map((row) => outOf(row, who)));
    await prisma.metaEvent.updateMany({ where: { id: { in: rows.map((row) => row.id) } }, data: { status: "sent", sentAt: new Date(), lockedAt: null, error: null, trace: r.fbtrace_id ?? null } });
    out.sent += rows.length;
    return { stop: null };
  } catch (e) {
    if (!(e instanceof MetaError)) {
      await release(rows, now, null);
      throw e;
    }
    if (transient(e) || blocked(e)) {
      await release(rows, now, e);
      out.retry += rows.length;
      return { stop: e };
    }
    if (rows.length > 1) {
      for (const [i, row] of rows.entries()) {
        const r = await sendRows(c, datasetId, [row], who, now, out);
        if (r.stop) {
          await release(rows.slice(i + 1), now, null, false);
          return r;
        }
      }
      return { stop: null };
    }
    await prisma.metaEvent.update({ where: { id: rows[0].id }, data: { status: "failed", lockedAt: null, error: e.message.slice(0, 500), trace: e.trace } });
    out.failed++;
    return { stop: null };
  }
}

/** Rows Meta won't take any more (older than 7 days), and rows a stopped sender left half way. Runs even when sending is off. */
export async function tidyQueue(now = new Date()): Promise<void> {
  await prisma.metaEvent.updateMany({ where: { status: { in: ["pending", "sending"] }, eventTime: { lt: new Date(now.getTime() - MAX_AGE_MS) } }, data: { status: "expired", lockedAt: null } });
  await prisma.metaEvent.updateMany({ where: { status: "sending", lockedAt: { lt: new Date(now.getTime() - 10 * 60_000) } }, data: { status: "pending", lockedAt: null } });
}

/** One round: the stages that are due, up to a few hundred. */
export async function sendDue(now = new Date()): Promise<Tally & { off: boolean }> {
  await tidyQueue(now);
  const s = await readCapi();
  const out: Tally = { sent: 0, failed: 0, retry: 0 };
  if (!s.enabled || !s.datasetId) return { ...out, off: true };
  let c: AdsClient;
  try {
    c = await capiClient(s);
  } catch (e) {
    if (!(e instanceof AdsError)) throw e;
    const st = await readState();
    if (st.lastError !== e.message) await writeState({ lastError: e.message, lastErrorAt: now.toISOString() });
    return { ...out, off: false };
  }
  let stop: MetaError | null = null;
  for (let round = 0; round < 5 && !stop; round++) {
    // claimed with SKIP LOCKED, so two copies of the server never send the same row
    const rows = await prisma.$queryRaw<Claimed[]>`
      UPDATE "MetaEvent" SET "status" = 'sending', "lockedAt" = ${now}, "attempts" = "attempts" + 1
      WHERE "id" IN (
        SELECT "id" FROM "MetaEvent" WHERE "status" = 'pending' AND "sendAfter" <= ${now}
        ORDER BY "eventTime" ASC, "createdAt" ASC LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "leadId", "metaLeadId", "stage", "eventName", "eventTime", "attempts"`;
    if (!rows.length) break;
    rows.sort((a, b) => a.eventTime.getTime() - b.eventTime.getTime());
    const leads = await prisma.lead.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.leadId))] } }, select: { id: true, phone: true, email: true } });
    const who: Who = new Map(leads.map((l) => [l.id, { phone: l.phone, email: l.email }]));
    stop = (await sendRows(c, s.datasetId, rows, who, now, out)).stop;
    if (rows.length < BATCH) break;
  }
  if (stop && blocked(stop)) await writeState({ lastError: adsErrorText(stop), lastErrorAt: now.toISOString() });
  else if (out.sent) await writeState({ lastSentAt: now.toISOString(), lastError: null, lastErrorAt: null });
  return { ...out, off: false };
}

/**
 * A test event, shown in Events Manager's "Test events" tab (with the code copied from there) and not used for
 * optimizing. It is about the latest Facebook lead, so Meta can show whether it matched.
 */
export async function sendTest(code: string): Promise<{ received: number; trace: string | null; real: boolean }> {
  const s = await readCapi();
  if (!s.datasetId) throw new AdsError("צריך קודם לשמור את המספר של מערך הנתונים");
  const testCode = code.trim();
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(testCode)) throw new AdsError("קוד הבדיקה לא תקין. מעתיקים אותו מהלשונית Test events במנהל האירועים");
  const c = await capiClient(s);
  const iq = await prisma.inquiry.findFirst({ where: { externalId: { startsWith: "meta:" } }, orderBy: { createdAt: "desc" }, include: { lead: { select: { phone: true, email: true } } } });
  const id = iq?.externalId?.slice(5) ?? "";
  const real = /^\d{1,30}$/.test(id);
  const r = await post(c, s.datasetId, [{ metaLeadId: real ? id : "100000000000000", eventName: STAGE_EVENTS.lead, eventTime: new Date(), phone: iq?.lead.phone ?? null, email: iq?.lead.email ?? null }], testCode);
  return { received: r.events_received ?? 0, trace: r.fbtrace_id ?? null, real };
}

// ---------------------------------------------------------------- for the settings screen

export type CapiStats = {
  counts: Record<"pending" | "sent" | "failed" | "expired", number>;
  byStage: { stage: Stage; sent: number }[];
  failures: { at: Date; stage: string; error: string | null; leadId: string }[];
};

/** The last 30 days: how many stages were sent, of each kind, and the latest failures. */
export async function capiStats(now = new Date()): Promise<CapiStats> {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [byStatus, byStage, failures] = await Promise.all([
    prisma.metaEvent.groupBy({ by: ["status"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.metaEvent.groupBy({ by: ["stage"], where: { createdAt: { gte: since }, status: "sent" }, _count: { _all: true } }),
    prisma.metaEvent.findMany({ where: { status: "failed", createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 8, select: { createdAt: true, stage: true, error: true, leadId: true } }),
  ]);
  const n = (st: string) => byStatus.filter((b) => b.status === st).reduce((a, b) => a + b._count._all, 0);
  return {
    counts: { pending: n("pending") + n("sending"), sent: n("sent"), failed: n("failed"), expired: n("expired") },
    byStage: STAGES.map((stage) => ({ stage, sent: byStage.find((b) => b.stage === stage)?._count._all ?? 0 })),
    failures: failures.map((f) => ({ at: f.createdAt, stage: f.stage, error: f.error, leadId: f.leadId })),
  };
}

// ---------------------------------------------------------------- the clock

/** Every minute: the stages that are due. Every hour: campaigns, ads and their numbers. Only once a Meta app is set. */
export function startMetaAds() {
  const g = globalThis as { __meitarMetaAds?: boolean };
  if (g.__meitarMetaAds || !metaConfig()) return;
  g.__meitarMetaAds = true;
  let sending = false;
  setInterval(() => {
    if (sending) return;
    sending = true;
    sendDue()
      .catch((e) => console.error("[meta-capi] sending failed", e))
      .finally(() => (sending = false));
  }, 60_000);
  let syncing = false;
  const sync = () => {
    if (syncing) return;
    syncing = true;
    syncAll()
      .catch((e) => console.error("[meta-ads] sync failed", e))
      .finally(() => (syncing = false));
  };
  setTimeout(sync, 3 * 60_000);
  setInterval(sync, 60 * 60_000);
}
