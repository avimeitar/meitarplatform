import type { ReactNode } from "react";
import { Icon } from "@/components/Icon";
import { BUTTON_LABEL, orderButtons, type TplButton } from "@/lib/whatsapp/templates";

export type PhoneMessage = { headerKind: string; header: string | null; body: string; footer: string | null; buttons: TplButton[] };

/**
 * How a template looks on the client's phone. Each field shows what `value` gives for it, marked; a field with
 * nothing to show is marked red, with its name.
 */
export function PhonePreview({ t, value }: { t: PhoneMessage; value: (field: string) => string | null }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of t.body.matchAll(/\{([^{}\n]{1,30})\}/g)) {
    parts.push(t.body.slice(last, m.index));
    const k = m[1].trim();
    const v = value(k);
    parts.push(
      v ? (
        <mark key={`${m.index}`}>{v}</mark>
      ) : (
        <mark key={`${m.index}`} className="miss">
          {`{${k}}`}
        </mark>
      ),
    );
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(t.body.slice(last));
  return (
    <div className="wa-phone">
      <div className="scr">
        <div className="bar">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/mark-blue.webp" alt="" />
          <div>
            <b>מיתר נדל״ן והשקעות</b>
            <small>חשבון עסקי</small>
          </div>
        </div>
        <div className="pmsgs">
          <div className="pbub">
            {t.headerKind === "text" && t.header && <span className="ph-h">{t.header}</span>}
            {parts}
            {t.footer && <span className="ph-f">{t.footer}</span>}
            <time>10:00</time>
          </div>
          {orderButtons(t.buttons).map((b, i) => (
            <span key={i} className="pbtn">
              {b.kind === "url" && <Icon name="link" />}
              {b.kind === "phone" && <Icon name="phone" />}
              {b.text || BUTTON_LABEL[b.kind]}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
