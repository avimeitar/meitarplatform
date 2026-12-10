"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { readChatAction, sendTemplateAction, sendTextAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useMessages, type SheetLead } from "@/components/crm/Sheets";
import { useToast } from "@/components/ui/Overlays";
import { CatChip, untilText } from "./ui";

export type ComposerTemplate = { id: string; title: string; category: string; body: string; header: string | null; footer: string | null; buttons: string[]; fields: string[]; off: string | null };

/** New messages show up by themselves: the screen asks for them every few seconds while it is in view. */
export function LiveRefresh({ every = 5000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, every);
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [router, every]);
  return null;
}

/** The messages, kept scrolled to the newest; opening the conversation marks it read. */
export function MsgScroller({ count, unread, chatId, children }: { count: number; unread: number; chatId: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const seen = useRef({ chatId: "", count: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = seen.current.chatId !== chatId;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (first || (count > seen.current.count && nearBottom)) el.scrollTop = el.scrollHeight;
    seen.current = { chatId, count };
  }, [chatId, count]);
  useEffect(() => {
    if (unread > 0) void readChatAction(chatId).then(() => router.refresh());
  }, [chatId, unread, router]);
  return (
    <div className="wa-msgs" ref={ref}>
      {children}
    </div>
  );
}

function fillPreview(body: string, values: Record<string, string>) {
  return body.replace(/\{([^{}\n]{1,30})\}/g, (all, raw: string) => values[raw.trim()] || all);
}

export function Composer({ chatId, open, endsAt, templates, own, firstName, lead }: { chatId: string; open: boolean; endsAt: string | null; templates: ComposerTemplate[]; own: Record<string, string>; firstName: string; lead: SheetLead | null }) {
  const router = useRouter();
  const toast = useToast();
  const messages = useMessages();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [tplMode, setTplMode] = useState(!open);
  const [picked, setPicked] = useState<string | null>(() => templates.find((t) => !t.off)?.id ?? null);
  const [custom, setCustom] = useState<Record<string, string>>({});
  const area = useRef<HTMLTextAreaElement>(null);
  const quick = useMemo(() => (lead ? messages.ready(lead) : []), [lead, messages]);

  useEffect(() => setTplMode(!open), [open, chatId]);
  useEffect(() => {
    setText("");
    setCustom({});
  }, [chatId]);
  // the box grows with the text, up to a few lines
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 160) + "px";
  }, [text]);

  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    const r = await sendTextAction(chatId, t);
    setBusy(false);
    if (r.ok) {
      setText("");
      router.refresh();
    } else toast(r.error, { error: true });
  };

  const tpl = templates.find((t) => t.id === picked && !t.off) ?? null;
  const values: Record<string, string> = { ...own };
  for (const [k, v] of Object.entries(custom)) if (v.trim()) values[k] = v.trim();
  const fallbacks: Record<string, string> = { "מנהל הלקוח": "הצוות שלנו", פרויקט: "הפרויקטים שלנו" };
  for (const f of tpl?.fields ?? []) if (!values[f] && fallbacks[f]) values[f] = fallbacks[f];
  const needs = (tpl?.fields ?? []).filter((f) => !own[f]?.trim() && !fallbacks[f]);
  const ready = !!tpl && needs.every((f) => custom[f]?.trim());

  const sendTpl = async () => {
    if (!tpl || !ready || busy) return;
    setBusy(true);
    const r = await sendTemplateAction(chatId, tpl.id, custom);
    setBusy(false);
    if (r.ok) {
      setCustom({});
      router.refresh();
    } else toast(r.error, { error: true });
  };

  if (tplMode)
    return (
      <div className="wa-compose">
        <div className="wa-tplpick">
          {!open ? (
            <p className="warn-line">
              <Icon name="clock" />
              <span>{endsAt ? "עברו 24 שעות מההודעה האחרונה של הלקוח, אז אפשר לשלוח רק תבנית מאושרת. כשהלקוח יענה, אפשר לכתוב שוב בחופשיות." : "הלקוח עוד לא כתב למספר העסקי, אז ההודעה הראשונה יוצאת כתבנית מאושרת. כשהלקוח יענה, אפשר לכתוב בחופשיות."}</span>
            </p>
          ) : (
            <p className="row-between">
              <b className="bc-h3">שליחת תבנית</b>
              <button type="button" className="link" onClick={() => setTplMode(false)}>
                חזרה לכתיבה חופשית
              </button>
            </p>
          )}
          {templates.length ? (
            <div className="wa-tplopts" role="radiogroup" aria-label="תבנית">
              {templates.map((t) =>
                t.off ? (
                  <span key={t.id} className="wa-tplopt off" aria-disabled="true">
                    <b>
                      {t.title} <CatChip category={t.category} />
                    </b>
                    <small>{t.off}</small>
                  </span>
                ) : (
                  <button key={t.id} type="button" role="radio" aria-checked={t.id === picked} className={"wa-tplopt" + (t.id === picked ? " on" : "")} onClick={() => setPicked(t.id)}>
                    <b>
                      {t.title} <CatChip category={t.category} />
                    </b>
                    <small>{t.body.replace(/\s+/g, " ").slice(0, 70)}…</small>
                  </button>
                ),
              )}
            </div>
          ) : (
            <p className="muted">
              עוד אין תבניות ש-Meta אישרה. <Link className="link" href="/whatsapp/templates/new">יצירת תבנית</Link>
            </p>
          )}
          {tpl && (
            <div className="wa-fill">
              <div>
                {needs.map((f) => (
                  <label key={f} className="fld">
                    <span>{f}</span>
                    <input value={custom[f] ?? ""} maxLength={200} onChange={(e) => setCustom({ ...custom, [f]: e.target.value })} />
                  </label>
                ))}
                <div className="wa-preview">
                  {tpl.header && <b className="wa-tpl-h">{tpl.header}</b>}
                  {fillPreview(tpl.body, values)}
                  {tpl.footer && <span className="wa-tpl-f">{tpl.footer}</span>}
                </div>
              </div>
              <div className="wa-send">
                <button type="button" className="btn wa" disabled={!ready || busy} onClick={sendTpl}>
                  <Icon name="send" />
                  שליחת התבנית
                </button>
                <small className="muted">{needs.length && !ready ? "צריך למלא את השדות שמעל ההודעה." : `כך ההודעה תיראה אצל ${firstName}. השדות מולאו מכרטיס הלקוח.`}</small>
              </div>
            </div>
          )}
        </div>
      </div>
    );

  return (
    <div className="wa-compose">
      <div className="wa-quick">
        {quick.map(([title, body]) => (
          <button key={title} type="button" className="tpl" onClick={() => setText(body)}>
            {title}
          </button>
        ))}
        {templates.length > 0 && (
          <button type="button" className="tpl" onClick={() => setTplMode(true)}>
            <Icon name="note" />
            תבנית מאושרת
          </button>
        )}
      </div>
      <div className="wa-input">
        <textarea
          ref={area}
          rows={1}
          placeholder="כתבו הודעה"
          aria-label="הודעה"
          value={text}
          maxLength={4000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia("(pointer: coarse)").matches) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="button" className="btn wa" disabled={busy || !text.trim()} onClick={send}>
          <Icon name="send" />
          שליחה
        </button>
      </div>
      <div className="wa-hint">
        {endsAt && (
          <span className="window" suppressHydrationWarning>
            <i></i>אפשר לכתוב בחופשיות {untilText(new Date(endsAt))}
          </span>
        )}
        <span>ההודעה יוצאת מהמספר העסקי ונשמרת בכרטיס הלקוח.</span>
      </div>
    </div>
  );
}
