// Sending clients' stages to Meta: the Conversions API for CRM ("conversion leads"). The stages are queued in
// metaStages.ts, in the same transaction as each status change; this sends them every minute, keeps the settings
// (the CRM dataset and, optionally, its own token), and sends test events.
//
// Meta's rules this follows: action_source "system_generated", custom_data.event_source "crm", the lead's id in
// user_data.lead_id (a number), events at most 7 days old, and one wrong event makes Meta drop the whole request,
// so a refused batch is sent again one by one to find it. Each event has its own id (the lead and the stage), so an
// event that reaches Meta twice (a request that timed out after Meta took it) is counted once.
//
// Nothing is given up while Meta would still take it: when the token, its permissions or the dataset are wrong,
// sending stops for a while and says why on the settings screen; when Facebook doesn't answer, each event is tried
// again later. Only an event Meta refuses for itself fails; the rest wait for up to 7 days.
import { createHash } from "node:crypto";
import { prisma } from "./db";
import { graph, MetaError, metaConfig, openToken, sealToken } from "./meta";
import { adsClient, AdsError, adsErrorText, probeToken, syncAll, type AdsClient } from "./metaAds";
import { CAPI_KEY, MAX_AGE_MS, STAGE_EVENTS, STAGES, type Stage } from "./metaStages";

/** How Meta sees the system in Events Manager. */
export const LEAD_EVENT_SOURCE = "Meitar CRM";
const BATCH = 100;
/** After the token or the dataset was refused: the next try. Saving the settings tries again at once. */
const PAUSE_MS = 15 * 60_000;
/** A round stops taking events after this (sending a refused batch one by one too), so no event stays claimed for long. */
const ALONE_MS = 4 * 60_000;
/** When the first events sent alone are all refused like their batch, it is not the events that are wrong. */
const PROBE = 3;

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
type CapiState = { lastSentAt: string | null; lastError: string | null; lastErrorAt: string | null; pausedUntil: string | null };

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
  return { lastSentAt: v.lastSentAt ?? null, lastError: v.lastError ?? null, lastErrorAt: v.lastErrorAt ?? null, pausedUntil: v.pausedUntil ?? null };
}

/** What the sender saw last. Kept apart from the settings, so the sender never overwrites them; saving them clears it. */
async function writeState(patch: Partial<CapiState>): Promise<void> {
  const next = { ...(await readState()), ...patch };
  await prisma.setting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value: next as never }, update: { value: next as never } });
}

export async function capiSettings(): Promise<CapiSettings> {
  const { token, ...rest } = await readCapi();
  return { ...rest, ...(await readState()), ownToken: !!token };
}

/** Sending was stopped because the token or the dataset was refused: try again at the next round (after fixing them). */
export async function resumeCapi(): Promise<void> {
  const st = await readState();
  if (st.pausedUntil) await writeState({ pausedUntil: null });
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
  if (input.enabled) await writeState({ lastError: null, lastErrorAt: null, pausedUntil: null });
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

/** `eventId`: the same for the same lead and stage, so Meta counts an event it got twice once. */
export type OutEvent = { metaLeadId: string; eventName: string; eventTime: Date; eventId?: string; phone?: string | null; email?: string | null };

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
      ...(e.eventId ? { event_id: e.eventId } : {}),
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
/**
 * Failures of the token, its permissions or the dataset (a wrong number, or one not shared with the token's user:
 * code 100 with subcode 33, or 803): nothing can be sent until someone fixes them.
 */
const blocked = (e: MetaError) =>
  e.code === 190 || e.code === 102 || e.code === 10 || e.code === 803 || (e.code === 100 && e.subcode === 33) || (e.code !== null && e.code >= 200 && e.code < 300);
const sameAs = (a: MetaError, b: MetaError) => a.code === b.code && a.subcode === b.subcode;

/**
 * Back to the queue. Tried and Facebook didn't answer: again later (2, 4, 8 ... up to 120 minutes), until Meta wouldn't
 * take it any more (tidyQueue). `tried: false`: not this event's doing (the token, the dataset, or not sent at all),
 * so the try isn't counted and it goes out with the next round that can send.
 */
async function release(rows: Claimed[], now: Date, e: MetaError | null, tried = true): Promise<void> {
  if (!rows.length) return;
  if (!tried) {
    await prisma.metaEvent.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "pending", lockedAt: null, attempts: { decrement: 1 } } });
    return;
  }
  for (const r of rows) {
    await prisma.metaEvent.update({
      where: { id: r.id },
      data: { status: "pending", lockedAt: null, sendAfter: new Date(now.getTime() + Math.min(2 ** r.attempts, 120) * 60_000), ...(e ? { error: e.message.slice(0, 500), trace: e.trace } : {}) },
    });
  }
}

async function markSent(rows: Claimed[], trace: string | null): Promise<void> {
  await prisma.metaEvent.updateMany({ where: { id: { in: rows.map((row) => row.id) } }, data: { status: "sent", sentAt: new Date(), lockedAt: null, error: null, trace } });
}

async function markFailed(row: Claimed, e: MetaError): Promise<void> {
  await prisma.metaEvent.update({ where: { id: row.id }, data: { status: "failed", lockedAt: null, error: e.message.slice(0, 500), trace: e.trace } });
}

const outOf = (r: Claimed, who: Who): OutEvent => ({
  metaLeadId: r.metaLeadId,
  eventName: r.eventName || STAGE_EVENTS[r.stage as Stage] || r.stage,
  eventTime: r.eventTime,
  eventId: `crm-${r.metaLeadId}-${r.stage}`,
  phone: who.get(r.leadId)?.phone ?? null,
  email: who.get(r.leadId)?.email ?? null,
});

/** One request. Meta's refusal comes back as the result; anything else is thrown, with the rows back in the queue. */
async function attempt(c: AdsClient, datasetId: string, rows: Claimed[], who: Who, now: Date): Promise<{ trace: string | null } | MetaError> {
  try {
    const r = await post(c, datasetId, rows.map((row) => outOf(row, who)));
    return { trace: r.fbtrace_id ?? null };
  } catch (e) {
    if (e instanceof MetaError) return e;
    await release(rows, now, null);
    throw e;
  }
}

/**
 * Sends rows. One wrong event makes Meta refuse the whole request, so a refused batch is sent again one event at a
 * time to find it. "stop": nothing more can go out now (the token, the dataset, or Facebook not answering); the rows
 * not sent are back in the queue.
 */
async function sendRows(c: AdsClient, datasetId: string, rows: Claimed[], who: Who, now: Date, out: Tally, until: number): Promise<{ stop: MetaError | null }> {
  const r = await attempt(c, datasetId, rows, who, now);
  if (!(r instanceof MetaError)) {
    await markSent(rows, r.trace);
    out.sent += rows.length;
    return { stop: null };
  }
  if (blocked(r)) {
    await release(rows, now, r, false);
    out.retry += rows.length;
    return { stop: r };
  }
  if (transient(r)) {
    await release(rows, now, r);
    out.retry += rows.length;
    return { stop: r };
  }
  if (rows.length === 1) {
    await markFailed(rows[0], r);
    out.failed++;
    return { stop: null };
  }
  // one by one. The first few are judged together: refused just like the batch and none taken, the trouble is not in
  // the events (most likely the dataset), so none fails and sending stops, as when the token is refused
  const probe = Math.min(PROBE, rows.length);
  const held: { row: Claimed; e: MetaError }[] = []; // refused, not judged yet
  const judge = async () => {
    for (const f of held) await markFailed(f.row, f.e);
    out.failed += held.length;
    held.length = 0;
  };
  // the events not judged and not sent go back to the queue, without counting the try
  const putBack = async (from: number) => {
    await release([...held.map((f) => f.row), ...rows.slice(from)], now, null, false);
    out.retry += held.length + rows.length - from;
    held.length = 0;
  };
  let taken = 0;
  for (const [i, row] of rows.entries()) {
    if (Date.now() > until) {
      await putBack(i);
      return { stop: null };
    }
    let one: { trace: string | null } | MetaError;
    try {
      one = await attempt(c, datasetId, [row], who, now);
    } catch (e) {
      await putBack(i + 1);
      throw e;
    }
    if (!(one instanceof MetaError)) {
      await markSent([row], one.trace);
      out.sent++;
      taken++;
    } else if (blocked(one) || transient(one)) {
      await release([row], now, one, transient(one));
      out.retry++;
      await putBack(i + 1);
      return { stop: one };
    } else held.push({ row, e: one });
    if (i === probe - 1 && !taken && held.every((f) => sameAs(f.e, r))) {
      await putBack(i + 1);
      return { stop: r };
    }
    if (i >= probe - 1) await judge();
  }
  return { stop: null };
}

/** Rows Meta won't take any more (older than 7 days), and rows a stopped sender left half way. Runs even when sending is off. */
export async function tidyQueue(now = new Date()): Promise<void> {
  await prisma.metaEvent.updateMany({ where: { status: { in: ["pending", "sending"] }, eventTime: { lt: new Date(now.getTime() - MAX_AGE_MS) } }, data: { status: "expired", lockedAt: null } });
  await prisma.metaEvent.updateMany({ where: { status: "sending", lockedAt: { lt: new Date(now.getTime() - 10 * 60_000) } }, data: { status: "pending", lockedAt: null } });
}

/** Why sending stopped, for the settings screen. */
function stopText(e: MetaError, ownToken: boolean): string {
  if (e.code === 190 && ownToken) return "הטוקן של מערך הנתונים פג או בוטל. צריך להדביק טוקן חדש בהגדרות, או להסיר אותו ולשלוח עם החיבור לחשבון המודעות";
  if (e.code === 190 || e.code === 10 || (e.code !== null && e.code >= 200 && e.code < 300)) return adsErrorText(e);
  return `פייסבוק לא מקבלים את האירועים. כדאי לבדוק את המספר של מערך הנתונים, ושהוא משויך למשתמש של החיבור. ${adsErrorText(e)}`;
}

/** One round: the stages that are due, up to a few hundred. */
export async function sendDue(now = new Date()): Promise<Tally & { off: boolean }> {
  await tidyQueue(now);
  const s = await readCapi();
  const out: Tally = { sent: 0, failed: 0, retry: 0 };
  if (!s.enabled || !s.datasetId) return { ...out, off: true };
  const state = await readState();
  if (state.pausedUntil && new Date(state.pausedUntil) > now) return { ...out, off: false };
  let c: AdsClient;
  try {
    c = await capiClient(s);
  } catch (e) {
    if (!(e instanceof AdsError)) throw e;
    if (state.lastError !== e.message) await writeState({ lastError: e.message, lastErrorAt: now.toISOString() });
    return { ...out, off: false };
  }
  let stop: MetaError | null = null;
  const until = Date.now() + ALONE_MS;
  for (let round = 0; round < 5 && !stop && Date.now() < until; round++) {
    // claimed with SKIP LOCKED, so two copies of the server never send the same row
    // lockedAt is when this batch was taken: tidyQueue puts back only batches a stopped sender left
    const rows = await prisma.$queryRaw<Claimed[]>`
      UPDATE "MetaEvent" SET "status" = 'sending', "lockedAt" = ${new Date()}, "attempts" = "attempts" + 1
      WHERE "id" IN (
        SELECT "id" FROM "MetaEvent" WHERE "status" = 'pending' AND "sendAfter" <= ${now}
        ORDER BY "eventTime" ASC, "createdAt" ASC LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "leadId", "metaLeadId", "stage", "eventName", "eventTime", "attempts"`;
    if (!rows.length) break;
    rows.sort((a, b) => a.eventTime.getTime() - b.eventTime.getTime());
    const leads = await prisma.lead.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.leadId))] } }, select: { id: true, phone: true, email: true } });
    const who: Who = new Map(leads.map((l) => [l.id, { phone: l.phone, email: l.email }]));
    stop = (await sendRows(c, s.datasetId, rows, who, now, out, until)).stop;
    if (rows.length < BATCH) break;
  }
  if (stop && !transient(stop)) {
    // the token, its permissions or the dataset: the events wait (up to 7 days) for someone to fix it
    await writeState({
      ...(out.sent ? { lastSentAt: now.toISOString() } : {}),
      lastError: stopText(stop, !!s.token).slice(0, 400),
      lastErrorAt: now.toISOString(),
      pausedUntil: new Date(now.getTime() + PAUSE_MS).toISOString(),
    });
  } else if (out.sent) await writeState({ lastSentAt: now.toISOString(), lastError: null, lastErrorAt: null });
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
