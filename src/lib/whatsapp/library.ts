// The templates in the system and at Meta: saving a draft, submitting it for approval (or again, after an edit),
// bringing in what changed at Meta, and deleting.
import { prisma } from "@/lib/db";
import { apiCreateTemplate, apiDeleteTemplate, apiEditTemplate, apiListTemplates, WaApiError } from "./api";
import { waConfig, WaUserError } from "./config";
import { requireConfig } from "./chat";
import { waErrorInfo } from "./errors";
import { freshLinks, OLD_BODIES, OLD_TITLES, READY, type ReadyKey } from "./ready";
import { checkTemplate, cleanContent, fromMeta, metaPayload, newTemplateName, rejectionText } from "./templates";

type By = { id: string; name: string };

/** A template may be worded again before it is submitted, and after Meta answered (not while Meta is checking it). */
export const EDITABLE = ["DRAFT", "REJECTED", "PAUSED", "APPROVED"];

function metaFailure(e: unknown): string {
  if (e instanceof WaApiError) {
    if (e.code === 100 && e.details) return `Meta לא קיבלה את התבנית: ${e.details}`;
    if (e.code != null && e.code !== 100) return waErrorInfo(e.code, e.message).text;
    return `Meta לא קיבלה את התבנית: ${e.message}`;
  }
  return "לא הצלחנו להגיע ל-Meta. אפשר לנסות שוב בעוד רגע";
}

/** Saves a template; with submit, also sends it to Meta for approval. Returns its id. */
export async function saveTemplate(by: By, id: string | null, raw: unknown, submit: boolean): Promise<{ id: string; status: string }> {
  const t = cleanContent(raw);
  const old = id ? await prisma.waTemplate.findUnique({ where: { id } }) : null;
  if (id && !old) throw new WaUserError("התבנית לא נמצאה");
  if (old && !EDITABLE.includes(old.status)) throw new WaUserError(old.status === "PENDING" ? "Meta בודקת את התבנית עכשיו. אפשר לערוך אותה אחרי שתענה" : "אי אפשר לערוך את התבנית הזו");
  // what Meta already has must match what is kept here, so a submitted template changes only by submitting again
  if (old && old.status !== "DRAFT" && !submit) throw new WaUserError("תבנית שכבר הוגשה נשמרת רק בהגשה מחדש ל-Meta");
  if (!t.title) throw new WaUserError("צריך לתת לתבנית שם");
  if (submit) {
    const { problems } = checkTemplate(t);
    if (problems.length) throw new WaUserError(problems[0].text);
  }
  const same = await prisma.waTemplate.findFirst({ where: { title: t.title, status: { not: "DELETED" }, ...(old ? { id: { not: old.id } } : {}) }, select: { id: true } });
  if (same) throw new WaUserError("כבר יש תבנית בשם הזה");
  const content = { title: t.title, category: t.category, headerKind: t.headerKind, header: t.headerKind === "text" ? t.header : null, body: t.body, footer: t.footer || null, buttons: t.buttons, examples: t.examples };
  const row = old
    ? await prisma.waTemplate.update({ where: { id: old.id }, data: old.status === "DRAFT" ? content : {} })
    : await prisma.waTemplate.create({ data: { ...content, name: newTemplateName(), createdById: by.id } });
  if (!submit) return { id: row.id, status: row.status };

  const cfg = requireConfig();
  const payload = metaPayload(t, row.name, row.language);
  try {
    if (row.metaId) {
      // a rejected or paused template keeps its name at Meta; an approved one can't change its category
      await apiEditTemplate(cfg, row.metaId, { ...(row.status === "APPROVED" ? {} : { category: t.category }), components: payload.components });
      await prisma.waTemplate.update({ where: { id: row.id }, data: { ...content, ...(row.status === "APPROVED" ? { category: row.category } : {}), status: "PENDING", reason: null, categoryWas: null, submittedAt: new Date() } });
      return { id: row.id, status: "PENDING" };
    }
    const r = await apiCreateTemplate(cfg, payload);
    const status = String(r.status || "PENDING").toUpperCase();
    await prisma.waTemplate.update({
      where: { id: row.id },
      data: { metaId: String(r.id), status, category: r.category || t.category, categoryWas: r.category && r.category !== t.category ? t.category : null, reason: status === "REJECTED" ? rejectionText(null) : null, submittedAt: new Date() },
    });
    return { id: row.id, status };
  } catch (e) {
    throw new WaUserError(metaFailure(e));
  }
}

/** Brings in what changed at Meta: answers that were missed, and templates made in Meta's own screens. */
export async function syncTemplates(): Promise<{ added: number; changed: number }> {
  const cfg = requireConfig();
  if (cfg.fake) return { added: 0, changed: 0 };
  let list;
  try {
    list = await apiListTemplates(cfg);
  } catch (e) {
    throw new WaUserError(e instanceof WaApiError && e.code != null ? waErrorInfo(e.code, e.message).text : "לא הצלחנו להגיע ל-Meta. אפשר לנסות שוב בעוד רגע");
  }
  let added = 0;
  let changed = 0;
  const seen = new Set<string>();
  for (const m of list) {
    seen.add(String(m.id));
    const status = String(m.status ?? "").toUpperCase();
    const local = (await prisma.waTemplate.findUnique({ where: { metaId: String(m.id) } })) ?? (await prisma.waTemplate.findUnique({ where: { name_language: { name: m.name, language: m.language } } }));
    if (local) {
      const data = {
        metaId: String(m.id),
        status,
        category: m.category === "MARKETING" || m.category === "UTILITY" ? m.category : local.category,
        categoryWas: m.previous_category && m.previous_category !== m.category ? m.previous_category : local.categoryWas,
        reason: status === "REJECTED" ? (m.rejected_reason && m.rejected_reason !== "NONE" ? rejectionText(m.rejected_reason) : (local.reason ?? rejectionText(null))) : status === "APPROVED" ? null : local.reason,
      };
      if (data.status !== local.status || data.category !== local.category || data.metaId !== local.metaId || data.reason !== local.reason) {
        await prisma.waTemplate.update({ where: { id: local.id }, data });
        changed++;
      }
      continue;
    }
    const c = fromMeta(m);
    if (!c) continue;
    await prisma.waTemplate.create({
      data: { name: m.name, language: m.language, title: m.name.replace(/_/g, " ").slice(0, 60), metaId: String(m.id), status, category: c.category, headerKind: c.headerKind, header: c.header || null, body: c.body, footer: c.footer || null, buttons: c.buttons, examples: c.examples },
    });
    added++;
  }
  // deleted at Meta
  const gone = await prisma.waTemplate.updateMany({ where: { metaId: { not: null, notIn: [...seen] }, status: { not: "DELETED" } }, data: { status: "DELETED" } });
  return { added, changed: changed + gone.count };
}

/**
 * Adds the ready-made templates that are missing (found by their name in the system), and, when the number is
 * connected, submits the drafts among them to Meta as they stand (a draft someone already reworded keeps its words).
 */
export async function addReadyTemplates(by: By, keys: ReadyKey[]): Promise<{ ids: Partial<Record<ReadyKey, string>>; created: number; submitted: number; updated: number; problems: string[] }> {
  const ids: Partial<Record<ReadyKey, string>> = {};
  const problems: string[] = [];
  let created = 0;
  let updated = 0;
  let submitted = 0;
  const connected = !!waConfig();
  for (const k of keys) {
    const c = READY[k];
    const titles = [c.title, ...(OLD_TITLES[c.title] ? [OLD_TITLES[c.title]] : [])];
    let row = await prisma.waTemplate.findFirst({ where: { title: { in: titles }, status: { notIn: ["DELETED", "PENDING_DELETION"] } }, orderBy: { createdAt: "asc" } });
    if (!row) {
      row = await prisma.waTemplate.create({
        data: { title: c.title, category: c.category, headerKind: "none", header: null, body: c.body, footer: c.footer || null, buttons: c.buttons, examples: c.examples, name: newTemplateName(), createdById: by.id },
      });
      created++;
    }
    ids[k] = row.id;
    // an old Waze link: a draft takes the new one; one Meta already has is submitted again with it
    // what changed in the ready templates since this one was kept: buttons (Waze link, a dropped answer), the words, the title
    const fresh = freshLinks(row.buttons);
    const body = OLD_BODIES[row.body] ?? null;
    const title = row.title !== c.title ? c.title : null;
    if (fresh || body || title) {
      const links = fresh ?? (row.buttons as unknown[]);
      if (row.status === "DRAFT") {
        row = await prisma.waTemplate.update({ where: { id: row.id }, data: { buttons: links as never, ...(body ? { body } : {}), ...(title ? { title } : {}) } });
        updated++;
      }
      else if (row.status === "PENDING") problems.push(`${row.title}: Meta בודקת אותה עכשיו. אחרי שתענה לוחצים שוב כדי לעדכן את הכפתורים`);
      else if (connected && EDITABLE.includes(row.status)) {
        try {
          await saveTemplate(by, row.id, { title: title ?? row.title, category: row.category, headerKind: row.headerKind, header: row.header ?? "", body: body ?? row.body, footer: row.footer ?? "", buttons: links, examples: row.examples }, true);
          updated++;
        } catch (e) {
          problems.push(`${row.title}: ${e instanceof WaUserError ? e.userMessage : "הכפתורים לא עודכנו"}`);
        }
        continue;
      }
    }
    if (connected && row.status === "DRAFT") {
      try {
        await saveTemplate(by, row.id, { title: row.title, category: row.category, headerKind: row.headerKind, header: row.header ?? "", body: row.body, footer: row.footer ?? "", buttons: row.buttons, examples: row.examples }, true);
        submitted++;
      } catch (e) {
        problems.push(`${row.title}: ${e instanceof WaUserError ? e.userMessage : "לא הוגשה"}`);
      }
    }
  }
  return { ids, created, submitted, updated, problems };
}

export async function deleteTemplate(id: string): Promise<void> {
  const t = await prisma.waTemplate.findUnique({ where: { id }, include: { _count: { select: { broadcasts: true } } } });
  if (!t) return;
  const busy = await prisma.broadcast.count({ where: { templateId: id, status: { in: ["SCHEDULED", "SENDING", "PAUSED"] } } });
  if (busy) throw new WaUserError("יש דיוור פעיל עם התבנית הזו. אפשר למחוק אותה אחרי שהדיוור יסתיים או יבוטל");
  if (t.metaId) {
    const cfg = requireConfig();
    try {
      await apiDeleteTemplate(cfg, t.name, t.metaId);
    } catch (e) {
      // already gone at Meta is fine
      if (!(e instanceof WaApiError && e.code === 100)) throw new WaUserError(metaFailure(e));
    }
  }
  if (t._count.broadcasts) await prisma.waTemplate.update({ where: { id }, data: { status: "DELETED" } });
  else await prisma.waTemplate.delete({ where: { id } });
}
