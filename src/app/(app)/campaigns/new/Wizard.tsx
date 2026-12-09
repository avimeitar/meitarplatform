"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildCampaignAction, pageDetailsAction, searchCitiesAction, videoStateAction } from "@/app/actions/campaigns";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/ui/Overlays";
import type { AdPage, City, PageDetails } from "@/lib/metaAds";
import { CITY_MAX_RADIUS_KM, CITY_MIN_RADIUS_KM, CTA_LABELS, CTA_TYPES, GOAL_LABELS, money, SPECIAL_LABELS, SPECIAL_MIN_RADIUS_KM, suggestName, toMinor, type Cta, type Goal, type Special } from "@/lib/metaAdsSpec";

type Account = { id: string; name: string; currency: string; usable: boolean };
type Project = { id: string; name: string };

type Media = { kind: "image"; hash: string; url: string | null } | { kind: "video"; videoId: string; thumb: string | null; ready: boolean; failed?: boolean };
type Ad = { key: string; media: Media | null; text: string; title: string; description: string; preview?: string; uploading?: boolean; error?: string };
type Question = { label: string; options: string };
type State = {
  accountId: string;
  projectId: string;
  pageId: string;
  name: string;
  nameTouched: boolean;
  form: {
    mode: "new" | "existing";
    formId: string;
    name: string;
    introTitle: string;
    introPoints: string;
    email: boolean;
    city: boolean;
    questions: Question[];
    quality: boolean;
    privacyUrl: string;
    privacyText: string;
    thanksTitle: string;
    thanksBody: string;
    website: string;
  };
  audience: { kind: "country" | "cities"; cities: { key: string; name: string; radius: number }[]; ageMin: number; ageMax: number; gender: "all" | "men" | "women"; advantage: boolean; special: Special };
  budget: { daily: string; startNow: boolean; start: string; endOn: boolean; end: string; goal: Goal };
  ads: Ad[];
  cta: Cta;
};

const STEPS = ["בסיס", "טופס לידים", "קהל", "תקציב", "מודעות", "סיכום"];
const SAVE_KEY = "cp-wizard";
const AGES = Array.from({ length: 48 }, (_, i) => 18 + i);
/** Around a city: Meta takes 17 to 80 km. */
const RADII = [CITY_MIN_RADIUS_KM, 25, 40, 60, CITY_MAX_RADIUS_KM];
const newKey = () => Math.random().toString(36).slice(2, 10);
const lines = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
const isUrl = (s: string) => /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s.trim());
/** "2026-12-10T09:00" in the browser's time (Israel) → an ISO time Meta reads. */
const iso = (local: string) => new Date(local).toISOString();
const localNow = (plusHours = 0) => {
  const d = new Date(Date.now() + plusHours * 3600_000);
  d.setMinutes(0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`;
};

function initial(accounts: Account[], privacyUrl: string): State {
  return {
    accountId: (accounts.find((a) => a.usable) ?? accounts[0])?.id ?? "",
    projectId: "",
    pageId: "",
    name: "",
    nameTouched: false,
    form: {
      mode: "new",
      formId: "",
      name: "",
      introTitle: "",
      introPoints: "",
      email: false,
      city: false,
      questions: [],
      quality: false,
      privacyUrl,
      privacyText: "מדיניות הפרטיות של קבוצת מיתר",
      thanksTitle: "תודה! קיבלנו את הפרטים",
      thanksBody: "נציג שלנו יחזור אליך בהקדם.",
      website: "",
    },
    audience: { kind: "country", cities: [], ageMin: 25, ageMax: 65, gender: "all", advantage: true, special: "NONE" },
    budget: { daily: "100", startNow: true, start: localNow(24), endOn: false, end: localNow(24 * 31), goal: "LEAD_GENERATION" },
    ads: [{ key: newKey(), media: null, text: "", title: "", description: "" }],
    cta: "SIGN_UP",
  };
}

/** The wizard's choices as the server checks them (wizardSchema in metaAdsSpec.ts). */
function payload(s: State) {
  const f = s.form;
  return {
    accountId: s.accountId,
    projectId: s.projectId,
    pageId: s.pageId,
    name: s.name.trim(),
    form:
      f.mode === "existing"
        ? { mode: "existing" as const, formId: f.formId }
        : {
            mode: "new" as const,
            name: f.name.trim(),
            introTitle: f.introTitle.trim(),
            introPoints: lines(f.introPoints).slice(0, 5),
            email: f.email,
            city: f.city,
            questions: f.questions.filter((q) => q.label.trim()).map((q) => ({ label: q.label.trim(), options: lines(q.options).slice(0, 10) })),
            quality: f.quality,
            privacyUrl: f.privacyUrl.trim(),
            privacyText: f.privacyText.trim(),
            thanksTitle: f.thanksTitle.trim(),
            thanksBody: f.thanksBody.trim(),
            website: f.website.trim() || null,
          },
    audience: {
      where: s.audience.kind === "country" ? { kind: "country" as const } : { kind: "cities" as const, cities: s.audience.cities },
      ageMin: s.audience.ageMin,
      ageMax: s.audience.ageMax,
      gender: s.audience.gender,
      advantage: s.audience.advantage,
      special: s.audience.special,
    },
    budget: {
      daily: Number(s.budget.daily),
      start: s.budget.startNow ? null : iso(s.budget.start),
      end: s.budget.endOn ? iso(s.budget.end) : null,
      goal: s.budget.goal,
    },
    ads: s.ads.map((a) => ({
      media: a.media?.kind === "video" ? { kind: "video" as const, videoId: a.media.videoId, thumb: a.media.thumb } : { kind: "image" as const, hash: a.media?.hash ?? "", url: a.media?.url ?? null },
      text: a.text.trim(),
      title: a.title.trim(),
      description: a.description.trim(),
    })),
    cta: s.cta,
  };
}

/** What still keeps a step from being done, in words. */
function problem(step: number, s: State, details: PageDetails | null): string | null {
  if (step === 0) {
    if (!s.accountId) return "צריך לבחור חשבון מודעות";
    if (!s.projectId) return "צריך לבחור פרויקט";
    if (!s.pageId) return "צריך לבחור עמוד";
    if (s.name.trim().length < 2) return "צריך לתת שם לקמפיין";
  }
  if (step === 1) {
    const f = s.form;
    if (f.mode === "existing") return f.formId ? null : "צריך לבחור טופס";
    if (details?.tos === false) return "צריך קודם לאשר בפייסבוק את התנאים לטופסי לידים (הקישור למעלה)";
    if (f.name.trim().length < 2) return "צריך לתת שם לטופס";
    if (!isUrl(f.privacyUrl)) return "הכתובת של מדיניות הפרטיות לא תקינה";
    if (f.privacyText.trim().length < 2) return "צריך את שם הקישור למדיניות הפרטיות";
    if (f.thanksTitle.trim().length < 2) return "צריך כותרת למסך התודה";
    if (f.website.trim() && !isUrl(f.website)) return "כתובת האתר לא תקינה";
    if (f.questions.some((q) => q.label.trim().length < 2)) return "לכל שאלה צריך לכתוב את השאלה";
    if (lines(f.introPoints).some((p) => p.length > 80)) return "כל שורה בפתיחה: עד 80 תווים";
  }
  if (step === 2) {
    if (s.audience.kind === "cities" && !s.audience.cities.length) return "צריך לבחור לפחות עיר אחת";
    if (s.audience.ageMin > s.audience.ageMax) return "הגיל המינימלי גדול מהמקסימלי";
  }
  if (step === 3) {
    const daily = Number(s.budget.daily);
    if (!Number.isFinite(daily) || daily < 1) return "צריך תקציב יומי";
    const start = s.budget.startNow ? Date.now() : new Date(s.budget.start).getTime();
    if (!s.budget.startNow && (!s.budget.start || Number.isNaN(start))) return "צריך לבחור מתי להתחיל";
    if (!s.budget.startNow && start < Date.now() - 600_000) return "מועד ההתחלה כבר עבר. אפשר לבחור ״מיד כשמפרסמים״";
    const end = new Date(s.budget.end).getTime();
    if (s.budget.endOn && (!s.budget.end || Number.isNaN(end) || end <= start + 3600_000)) return "תאריך הסיום צריך להיות לפחות שעה אחרי ההתחלה";
  }
  if (step === 4) {
    for (const [i, a] of s.ads.entries()) {
      const n = s.ads.length > 1 ? ` במודעה ${i + 1}` : "";
      if (a.uploading) return `הקובץ${n} עוד עולה לפייסבוק`;
      if (!a.media) return `צריך תמונה או סרטון${n}`;
      if (a.media.kind === "video" && a.media.failed) return `פייסבוק לא הצליחו לעבד את הסרטון${n}. כדאי להעלות אותו שוב`;
      if (a.media.kind === "video" && !a.media.thumb) return `הסרטון${n} עוד בעיבוד אצל פייסבוק. זה לוקח בדרך כלל דקה או שתיים`;
      if (!a.text.trim()) return `צריך טקסט${n}`;
      if (!a.title.trim()) return `צריך כותרת${n}`;
    }
  }
  return null;
}

export function Wizard({ accounts, projects, pages, capiReady, privacyUrl }: { accounts: Account[]; projects: Project[]; pages: AdPage[]; capiReady: boolean; privacyUrl: string }) {
  const router = useRouter();
  const toast = useToast();
  const [s, setS] = useState<State>(() => initial(accounts, privacyUrl));
  const [step, setStep] = useState(0);
  const [details, setDetails] = useState<PageDetails | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [err, setErr] = useState("");
  const [building, setBuilding] = useState(false);
  const loaded = useRef(false);
  const account = accounts.find((a) => a.id === s.accountId) ?? null;
  const currency = account?.currency ?? "ILS";
  const symbol = currency === "ILS" ? "₪" : currency;
  const page = pages.find((p) => p.id === s.pageId) ?? null;
  const project = projects.find((p) => p.id === s.projectId) ?? null;

  // a refresh keeps what was filled in (the pictures already on Facebook included)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SAVE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as { s: State; step: number };
        if (saved?.s?.accountId && accounts.some((a) => a.id === saved.s.accountId)) {
          const radius = (r: number) => Math.min(CITY_MAX_RADIUS_KM, Math.max(CITY_MIN_RADIUS_KM, r));
          setS({
            ...saved.s,
            audience: { ...saved.s.audience, cities: saved.s.audience.cities.map((c) => ({ ...c, radius: radius(c.radius) })) },
            ads: saved.s.ads.map((a) => ({ ...a, uploading: false, preview: undefined })),
          });
          setStep(Math.min(saved.step ?? 0, 4));
        }
      }
    } catch {
      // nothing saved, or from an older version
    }
    loaded.current = true;
  }, [accounts]);
  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => {
      try {
        sessionStorage.setItem(SAVE_KEY, JSON.stringify({ s: { ...s, ads: s.ads.map((a) => ({ ...a, preview: undefined })) }, step }));
      } catch {
        // storage full or blocked: the wizard still works
      }
    }, 400);
    return () => clearTimeout(t);
  }, [s, step]);

  // the chosen page's forms, its Instagram account, and whether its lead terms were accepted
  useEffect(() => {
    if (!s.pageId) {
      setDetails(null);
      return;
    }
    let live = true;
    setLoadingPage(true);
    pageDetailsAction(s.pageId).then((r) => {
      if (!live) return;
      setLoadingPage(false);
      if (r.ok && r.data) setDetails(r.data);
      else {
        setDetails(null);
        if (!r.ok) toast(r.error, { error: true });
      }
    });
    return () => {
      live = false;
    };
  }, [s.pageId, toast]);

  // videos: Meta processes them for a minute or two; their picture comes when they are ready
  const waiting = s.ads.filter((a) => a.media?.kind === "video" && !a.media.thumb && !a.media.failed).map((a) => (a.media as Extract<Media, { kind: "video" }>).videoId);
  const waitingKey = waiting.join(",");
  useEffect(() => {
    if (!waitingKey) return;
    const t = setInterval(async () => {
      for (const id of waitingKey.split(",")) {
        const r = await videoStateAction(id);
        if (!r.ok || !r.data) continue;
        const v = r.data;
        if (!v.thumb && !v.failed) continue;
        setS((x) => ({ ...x, ads: x.ads.map((a) => (a.media?.kind === "video" && a.media.videoId === id ? { ...a, media: { ...a.media, thumb: v.thumb, ready: v.ready, failed: v.failed } } : a)) }));
      }
    }, 5000);
    return () => clearInterval(t);
  }, [waitingKey]);

  const set = (patch: Partial<State>) => setS((x) => ({ ...x, ...patch }));
  const setForm = (patch: Partial<State["form"]>) => setS((x) => ({ ...x, form: { ...x.form, ...patch } }));
  const setAud = (patch: Partial<State["audience"]>) => setS((x) => ({ ...x, audience: { ...x.audience, ...patch } }));
  const setBudget = (patch: Partial<State["budget"]>) => setS((x) => ({ ...x, budget: { ...x.budget, ...patch } }));
  const setAd = (key: string, patch: Partial<Ad>) => setS((x) => ({ ...x, ads: x.ads.map((a) => (a.key === key ? { ...a, ...patch } : a)) }));

  function next() {
    const p = problem(step, s, details);
    if (p) return setErr(p);
    setErr("");
    setStep((n) => Math.min(n + 1, STEPS.length - 1));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function back() {
    setErr("");
    setStep((n) => Math.max(n - 1, 0));
  }
  function goTo(i: number) {
    // only back, or forward over steps that are done
    for (let k = 0; k < i; k++) {
      const p = problem(k, s, details);
      if (p) {
        setStep(k);
        return setErr(p);
      }
    }
    setErr("");
    setStep(i);
  }

  async function upload(key: string, file: File) {
    const image = ["image/jpeg", "image/png"].includes(file.type);
    const video = ["video/mp4", "video/quicktime"].includes(file.type);
    if (!image && !video) return setAd(key, { error: "אפשר להעלות תמונה (JPG או PNG) או סרטון (MP4 או MOV)" });
    if (image && file.size > 30 * 1024 * 1024) return setAd(key, { error: "התמונה גדולה מדי (עד 30MB)" });
    if (video && file.size > 200 * 1024 * 1024) return setAd(key, { error: "הסרטון גדול מדי (עד 200MB)" });
    const preview = URL.createObjectURL(file);
    setAd(key, { uploading: true, error: undefined, media: null, preview });
    const fd = new FormData();
    fd.set("accountId", s.accountId);
    fd.set("file", file);
    try {
      const res = await fetch("/api/meta/ads/media", { method: "POST", body: fd });
      const j = (await res.json().catch(() => null)) as { ok: boolean; error?: string; kind?: string; hash?: string; url?: string | null; videoId?: string } | null;
      if (!j?.ok) return setAd(key, { uploading: false, error: j?.error ?? "ההעלאה לא הצליחה. אפשר לנסות שוב" });
      if (j.kind === "image" && j.hash) setAd(key, { uploading: false, media: { kind: "image", hash: j.hash, url: j.url ?? null } });
      else if (j.kind === "video" && j.videoId) setAd(key, { uploading: false, media: { kind: "video", videoId: j.videoId, thumb: null, ready: false } });
      else setAd(key, { uploading: false, error: "ההעלאה לא הצליחה. אפשר לנסות שוב" });
    } catch {
      setAd(key, { uploading: false, error: "אין חיבור לשרת. אפשר לנסות שוב" });
    }
  }

  async function build() {
    for (let k = 0; k < 5; k++) {
      const p = problem(k, s, details);
      if (p) {
        setStep(k);
        return setErr(p);
      }
    }
    setErr("");
    setBuilding(true);
    const r = await buildCampaignAction(payload(s));
    setBuilding(false);
    if (!r.ok) return setErr(r.error);
    try {
      sessionStorage.removeItem(SAVE_KEY);
    } catch {
      // nothing to clear
    }
    toast(r.message ?? "הקמפיין נבנה");
    const w = r.data?.warnings?.length ? `?w=${encodeURIComponent(r.data.warnings.join("\n"))}` : "";
    router.push(`/campaigns/${r.data?.id}${w}`);
  }

  return (
    <div className="cp-wiz">
      <ol className="steps cp-wsteps">
        {STEPS.map((label, i) => (
          <li key={label} className={i < step ? "done" : i === step ? "current" : undefined}>
            <button type="button" className="cp-steplink" onClick={() => goTo(i)} aria-current={i === step ? "step" : undefined}>
              {label}
            </button>
          </li>
        ))}
      </ol>

      <div className="panel cp-wpanel">
        {step === 0 && (
          <Step title="בסיס" hint="איפה הקמפיין נבנה, לאיזה פרויקט הלידים שלו נכנסים, ומאיזה עמוד המודעות יוצאות.">
            {accounts.length > 1 ? (
              <label className="fld">
                <span className="req">חשבון מודעות</span>
                <select
                  value={s.accountId}
                  onChange={(e) => {
                    const hadMedia = s.ads.some((a) => a.media);
                    set({ accountId: e.target.value, ads: s.ads.map((a) => ({ ...a, media: null, preview: undefined })) });
                    if (hadMedia) toast("התמונות והסרטונים שייכים לחשבון המודעות, ולכן צריך להעלות אותם שוב");
                  }}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id} disabled={!a.usable}>
                      {a.name}
                      {a.usable ? "" : " (לא פעיל)"}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="muted">חשבון המודעות: {account?.name}</p>
            )}
            <label className="fld">
              <span className="req">פרויקט</span>
              <select
                value={s.projectId}
                onChange={(e) => {
                  const p = projects.find((x) => x.id === e.target.value);
                  set({ projectId: e.target.value, ...(p && !s.nameTouched ? { name: suggestName(p.name) } : {}), form: { ...s.form, name: s.form.name || (p ? `${p.name} | טופס לידים` : "") } });
                }}
              >
                <option value="">בחירה…</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <small>כל הלידים מהקמפיין נכנסים לפרויקט הזה.</small>
            </label>
            <label className="fld">
              <span className="req">עמוד הפייסבוק</span>
              <select value={s.pageId} onChange={(e) => set({ pageId: e.target.value, form: { ...s.form, formId: "" } })}>
                <option value="">בחירה…</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {!pages.length && <small className="warn-text">החיבור לא מגיע לאף עמוד. צריך לשייך את העמוד למשתמש המערכת ב-Business Manager.</small>}
            </label>
            {loadingPage && <p className="muted">בודקים את העמוד בפייסבוק…</p>}
            {details && !loadingPage && (
              <div className="cp-pageinfo">
                {details.tos === false && (
                  <p className="warn-line">
                    <Icon name="alert" />
                    <span>
                      לעמוד הזה עוד לא אושרו התנאים של פייסבוק לטופסי לידים. מאשרים פעם אחת{" "}
                      <a className="link" href={`https://www.facebook.com/ads/leadgen/tos?page_id=${encodeURIComponent(details.id)}`} target="_blank" rel="noopener noreferrer">
                        בקישור הזה
                      </a>{" "}
                      (עם משתמש שמנהל את העמוד), וממשיכים.
                    </span>
                  </p>
                )}
                <p className="muted">
                  {details.instagram ? `המודעות יופיעו גם באינסטגרם, בשם ${details.instagram}.` : "לעמוד אין חשבון אינסטגרם מחובר: באינסטגרם המודעות יופיעו בשם ובתמונה של עמוד הפייסבוק."}{" "}
                  {details.leads ? "הלידים מהעמוד כבר נכנסים למערכת." : "העמוד יחובר לקליטת לידים כשהקמפיין ייבנה."}
                </p>
              </div>
            )}
            <label className="fld">
              <span className="req">שם הקמפיין</span>
              <input value={s.name} maxLength={200} onChange={(e) => set({ name: e.target.value, nameTouched: true })} placeholder={project ? suggestName(project.name) : "למשל: מטרו רעננה | לידים"} />
              <small>השם שמופיע במנהל המודעות. הלקוחות לא רואים אותו.</small>
            </label>
          </Step>
        )}

        {step === 1 && (
          <Step title="טופס לידים" hint="הטופס שנפתח כשלוחצים על המודעה. הלידים ממנו נכנסים למערכת תוך שניות, עם שם הקמפיין והמודעה.">
            <div className="cp-choice" role="radiogroup" aria-label="איזה טופס">
              <Choice on={s.form.mode === "new"} onClick={() => setForm({ mode: "new" })} title="טופס חדש" text="נבנה כאן: שם, טלפון, ושאלות שבוחרים" />
              <Choice
                on={s.form.mode === "existing"}
                disabled={!details?.forms.length}
                onClick={() => setForm({ mode: "existing", formId: s.form.formId || details?.forms[0]?.id || "" })}
                title="טופס קיים"
                text={details?.forms.length ? `${details.forms.length} טפסים פעילים בעמוד` : "אין בעמוד טפסים פעילים"}
              />
            </div>
            {s.form.mode === "existing" ? (
              <label className="fld">
                <span className="req">הטופס</span>
                <select value={s.form.formId} onChange={(e) => setForm({ formId: e.target.value })}>
                  {(details?.forms ?? []).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <NewFormFields s={s} setForm={setForm} />
            )}
          </Step>
        )}

        {step === 2 && (
          <Step title="קהל" hint="מי יראה את המודעות. פייסבוק מוצאים בתוך הקהל את מי שהכי סביר שישאיר פרטים.">
            <div className="cp-choice" role="radiogroup" aria-label="איפה">
              <Choice on={s.audience.kind === "country"} onClick={() => setAud({ kind: "country" })} title="כל הארץ" text="כל ישראל" />
              <Choice on={s.audience.kind === "cities"} onClick={() => setAud({ kind: "cities" })} title="ערים מסוימות" text="עיר ורדיוס סביבה" />
            </div>
            {s.audience.kind === "cities" && <Cities s={s} setAud={setAud} />}
            <div className="frow">
              <label className="fld">
                <span>מגיל</span>
                <select value={s.audience.ageMin} onChange={(e) => setAud({ ageMin: Number(e.target.value) })} disabled={s.audience.special !== "NONE"}>
                  {AGES.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>
              <label className="fld">
                <span>עד גיל</span>
                <select value={s.audience.ageMax} onChange={(e) => setAud({ ageMax: Number(e.target.value) })} disabled={s.audience.special !== "NONE"}>
                  {AGES.map((a) => (
                    <option key={a} value={a}>
                      {a === 65 ? "65 ומעלה" : a}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="fld">
              <span>מגדר</span>
              <div className="seg" role="group" aria-label="מגדר">
                {(
                  [
                    ["all", "כולם"],
                    ["women", "נשים"],
                    ["men", "גברים"],
                  ] as const
                ).map(([k, l]) => (
                  <button key={k} type="button" className={s.audience.gender === k ? "on" : ""} aria-pressed={s.audience.gender === k} disabled={s.audience.special !== "NONE"} onClick={() => setAud({ gender: k })}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <label className="sw">
              <input type="checkbox" checked={s.audience.advantage} disabled={s.audience.special !== "NONE"} onChange={(e) => setAud({ advantage: e.target.checked })} />
              <span className="knob" />
              <span>
                קהל Advantage+ (מומלץ)
                <small className="cp-sub">הגיל והמגדר הם המלצה: פייסבוק יכולים לחרוג מהם כשזה מביא לידים טובים יותר. הגיל המינימלי כאן הוא לכל היותר 25.</small>
              </span>
            </label>
            <label className="fld">
              <span>קטגוריה מיוחדת של פייסבוק</span>
              <select value={s.audience.special} onChange={(e) => setAud({ special: e.target.value as Special })}>
                {(Object.keys(SPECIAL_LABELS) as Special[]).map((k) => (
                  <option key={k} value={k}>
                    {SPECIAL_LABELS[k]}
                  </option>
                ))}
              </select>
              <small>
                בישראל לא חובה לסמן דיור. עם קטגוריה, פייסבוק לא מאפשרים לבחור גיל ומגדר, והרדיוס סביב עיר הוא לפחות {SPECIAL_MIN_RADIUS_KM} ק״מ.
              </small>
            </label>
          </Step>
        )}

        {step === 3 && (
          <Step title="תקציב" hint="כמה להוציא ביום, ממתי ועד מתי, ועל מה פייסבוק יעבדו.">
            <label className="fld cp-money">
              <span className="req">תקציב יומי ({symbol})</span>
              <input inputMode="decimal" value={s.budget.daily} onChange={(e) => setBudget({ daily: e.target.value.replace(/[^\d.]/g, "") })} />
              {Number(s.budget.daily) > 0 && <small>בערך {money(toMinor(Number(s.budget.daily) * 30.4, currency), currency)} בחודש. ביום מסוים ההוצאה יכולה להיות עד 75% יותר, ובממוצע השבועי לא יותר מהתקציב.</small>}
            </label>
            <div className="frow">
              <div className="fld">
                <span>התחלה</span>
                <label className="check">
                  <input type="checkbox" checked={s.budget.startNow} onChange={(e) => setBudget({ startNow: e.target.checked })} />
                  מיד כשמפרסמים
                </label>
                {!s.budget.startNow && <input type="datetime-local" value={s.budget.start} onChange={(e) => setBudget({ start: e.target.value })} />}
              </div>
              <div className="fld">
                <span>סיום</span>
                <label className="check">
                  <input type="checkbox" checked={s.budget.endOn} onChange={(e) => setBudget({ endOn: e.target.checked })} />
                  עד תאריך
                </label>
                {s.budget.endOn && <input type="datetime-local" value={s.budget.end} onChange={(e) => setBudget({ end: e.target.value })} />}
              </div>
            </div>
            <div className="fld">
              <span>על מה פייסבוק עובדים</span>
              <div className="cp-choice" role="radiogroup" aria-label="מטרה">
                <Choice on={s.budget.goal === "LEAD_GENERATION"} onClick={() => setBudget({ goal: "LEAD_GENERATION" })} title={GOAL_LABELS.LEAD_GENERATION} text="הכי הרבה טפסים שמולאו בתקציב" />
                <Choice
                  on={s.budget.goal === "QUALITY_LEAD"}
                  disabled={!capiReady}
                  onClick={() => setBudget({ goal: "QUALITY_LEAD" })}
                  title={GOAL_LABELS.QUALITY_LEAD}
                  text={capiReady ? "לפי מה שקרה ללידים אצלנו: פייסבוק מחפשים אנשים שמגיעים לפגישות" : "קודם מפעילים בהגדרות את שליחת תוצאות הטיפול לפייסבוק"}
                />
              </div>
              {capiReady && s.budget.goal === "QUALITY_LEAD" && <small>עובד הכי טוב אחרי שנשלחו לפייסבוק כמה מאות לידים עם התוצאות שלהם, ושבחרתם במנהל האירועים את השלב שאליו מכוונים.</small>}
            </div>
          </Step>
        )}

        {step === 4 && (
          <Step title="מודעות" hint="עד 6 מודעות. פייסבוק מראים יותר את מה שעובד, אז כדאי כמה תמונות או טקסטים שונים.">
            <label className="fld cp-cta">
              <span>הכפתור במודעות</span>
              <select value={s.cta} onChange={(e) => set({ cta: e.target.value as Cta })}>
                {CTA_TYPES.map((c) => (
                  <option key={c} value={c}>
                    {CTA_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
            {s.ads.map((a, i) => (
              <AdEditor
                key={a.key}
                ad={a}
                n={s.ads.length > 1 ? i + 1 : null}
                pageName={page?.name ?? ""}
                cta={CTA_LABELS[s.cta]}
                onChange={(patch) => setAd(a.key, patch)}
                onFile={(f) => upload(a.key, f)}
                onRemove={s.ads.length > 1 ? () => set({ ads: s.ads.filter((x) => x.key !== a.key) }) : undefined}
              />
            ))}
            {s.ads.length < 6 && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const last = s.ads[s.ads.length - 1];
                  set({ ads: [...s.ads, { key: newKey(), media: null, text: last?.text ?? "", title: last?.title ?? "", description: last?.description ?? "" }] });
                }}
              >
                <Icon name="plus" />
                עוד מודעה
              </button>
            )}
          </Step>
        )}

        {step === 5 && (
          <Step title="סיכום" hint="כך הקמפיין ייבנה בפייסבוק. הוא נשמר מושהה: שום דבר לא רץ ולא עולה כסף עד שמפרסמים אותו מהמסך שלו.">
            <dl className="cp-kv cp-summary">
              <dt>קמפיין</dt>
              <dd>{s.name}</dd>
              <dt>פרויקט</dt>
              <dd>{project?.name}</dd>
              <dt>עמוד</dt>
              <dd>
                {page?.name}
                {details?.instagram ? ` (ואינסטגרם ${details.instagram})` : ""}
              </dd>
              <dt>טופס</dt>
              <dd>
                {s.form.mode === "existing"
                  ? `קיים: ${details?.forms.find((f) => f.id === s.form.formId)?.name ?? s.form.formId}`
                  : `חדש: ${s.form.name}. שם וטלפון${s.form.email ? ", מייל" : ""}${s.form.city ? ", עיר" : ""}${s.form.questions.length ? `, ${s.form.questions.length} שאלות` : ""}${s.form.quality ? ", עם שלב אישור" : ""}`}
              </dd>
              <dt>קהל</dt>
              <dd>
                {s.audience.kind === "country" ? "כל הארץ" : s.audience.cities.map((c) => `${c.name} (+${c.radius} ק״מ)`).join(", ")}
                {s.audience.special === "NONE"
                  ? `, גילאי ${s.audience.ageMin}–${s.audience.ageMax === 65 ? "65+" : s.audience.ageMax}${s.audience.gender === "all" ? "" : s.audience.gender === "men" ? ", גברים" : ", נשים"}${s.audience.advantage ? " (Advantage+)" : ""}`
                  : `, ${SPECIAL_LABELS[s.audience.special]}`}
              </dd>
              <dt>תקציב</dt>
              <dd>
                {money(toMinor(Number(s.budget.daily), currency), currency)} ליום · {s.budget.startNow ? "מהפרסום" : `מ-${new Date(s.budget.start).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}`}
                {s.budget.endOn ? ` עד ${new Date(s.budget.end).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}` : ", בלי תאריך סיום"}
              </dd>
              <dt>מטרה</dt>
              <dd>{GOAL_LABELS[s.budget.goal]}</dd>
              <dt>מודעות</dt>
              <dd>
                {s.ads.length} · כפתור ״{CTA_LABELS[s.cta]}״
              </dd>
            </dl>
            <div className="cp-thumbs">
              {s.ads.map((a) => {
                const src = a.preview ?? (a.media?.kind === "image" ? a.media.url : a.media?.kind === "video" ? a.media.thumb : null);
                return src ? (
                  <img key={a.key} src={src} alt="" className="cp-thumbsm" referrerPolicy="no-referrer" />
                ) : (
                  <span key={a.key} className="cp-thumbsm cp-nothumb" />
                );
              })}
            </div>
          </Step>
        )}

        {err && (
          <p className="form-error" role="alert">
            {err}
          </p>
        )}
        <div className="cp-wfoot">
          {step > 0 && (
            <button type="button" className="btn" onClick={back} disabled={building}>
              חזרה
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button type="button" className="btn primary" onClick={next}>
              המשך
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={build} disabled={building}>
              {building ? "בונים בפייסבוק… זה לוקח עד דקה" : "בניית הקמפיין"}
            </button>
          )}
          <button
            type="button"
            className="btn ghost cp-reset"
            disabled={building}
            onClick={() => {
              if (!window.confirm("להתחיל מחדש? כל מה שמולא יימחק")) return;
              setS(initial(accounts, privacyUrl));
              setStep(0);
              setErr("");
            }}
          >
            להתחיל מחדש
          </button>
        </div>
      </div>
    </div>
  );
}

function Step({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="cp-step">
      <h2 className="h-sm">{title}</h2>
      <p className="muted cp-hint">{hint}</p>
      <div className="cp-fields">{children}</div>
    </div>
  );
}

function Choice({ on, onClick, title, text, disabled }: { on: boolean; onClick: () => void; title: string; text: string; disabled?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={on} className={"cp-opt" + (on ? " on" : "")} onClick={onClick} disabled={disabled}>
      <b>{title}</b>
      <small>{text}</small>
    </button>
  );
}

function NewFormFields({ s, setForm }: { s: State; setForm: (p: Partial<State["form"]>) => void }) {
  const f = s.form;
  const setQ = (i: number, patch: Partial<Question>) => setForm({ questions: f.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) });
  return (
    <>
      <label className="fld">
        <span className="req">שם הטופס</span>
        <input value={f.name} maxLength={120} onChange={(e) => setForm({ name: e.target.value })} />
        <small>מופיע רק אצלנו ובמנהל המודעות.</small>
      </label>
      <label className="fld">
        <span>כותרת פתיחה (לא חובה)</span>
        <input value={f.introTitle} maxLength={60} onChange={(e) => setForm({ introTitle: e.target.value })} placeholder="למשל: דירות 4-5 חדרים ברעננה" />
      </label>
      {f.introTitle && (
        <label className="fld">
          <span>שורות בפתיחה (לא חובה, עד 5)</span>
          <textarea rows={3} value={f.introPoints} onChange={(e) => setForm({ introPoints: e.target.value })} placeholder={"שורה בכל שורה\nלמשל: מפרט עשיר"} />
        </label>
      )}
      <div className="fld">
        <span>השאלות בטופס</span>
        <p className="cp-fixed">
          <span className="chip">שם מלא</span>
          <span className="chip">טלפון</span>
          <small className="muted">תמיד. פייסבוק ממלאים אותם מראש מהפרופיל.</small>
        </p>
        <label className="check">
          <input type="checkbox" checked={f.email} onChange={(e) => setForm({ email: e.target.checked })} />
          מייל
        </label>
        <label className="check">
          <input type="checkbox" checked={f.city} onChange={(e) => setForm({ city: e.target.checked })} />
          עיר מגורים
        </label>
      </div>
      {f.questions.map((q, i) => (
        <div key={i} className="cp-q">
          <label className="fld">
            <span className="req">שאלה {i + 1}</span>
            <input value={q.label} maxLength={80} onChange={(e) => setQ(i, { label: e.target.value })} placeholder="למשל: כמה חדרים מחפשים?" />
          </label>
          <label className="fld">
            <span>תשובות לבחירה (שורה לכל תשובה; ריק: תשובה חופשית)</span>
            <textarea rows={3} value={q.options} onChange={(e) => setQ(i, { options: e.target.value })} placeholder={"3 חדרים\n4 חדרים\n5 חדרים"} />
          </label>
          <button type="button" className="btn sm ghost" onClick={() => setForm({ questions: f.questions.filter((_, j) => j !== i) })}>
            הסרת השאלה
          </button>
        </div>
      ))}
      {f.questions.length < 3 && (
        <button type="button" className="btn sm" onClick={() => setForm({ questions: [...f.questions, { label: "", options: "" }] })}>
          <Icon name="plus" />
          שאלה משלכם
        </button>
      )}
      <label className="check">
        <input type="checkbox" checked={f.quality} onChange={(e) => setForm({ quality: e.target.checked })} />
        <span>
          שלב אישור לפני השליחה (״כוונה גבוהה יותר״)
          <small className="cp-sub">פחות לידים, אבל רציניים יותר: הפונה רואה את הפרטים שלו ומאשר אותם.</small>
        </span>
      </label>
      <div className="frow">
        <label className="fld">
          <span className="req">קישור למדיניות הפרטיות</span>
          <input value={f.privacyUrl} onChange={(e) => setForm({ privacyUrl: e.target.value })} dir="ltr" />
        </label>
        <label className="fld">
          <span className="req">שם הקישור</span>
          <input value={f.privacyText} maxLength={70} onChange={(e) => setForm({ privacyText: e.target.value })} />
        </label>
      </div>
      <label className="fld">
        <span className="req">כותרת מסך התודה</span>
        <input value={f.thanksTitle} maxLength={60} onChange={(e) => setForm({ thanksTitle: e.target.value })} />
      </label>
      <label className="fld">
        <span>טקסט מסך התודה</span>
        <input value={f.thanksBody} maxLength={160} onChange={(e) => setForm({ thanksBody: e.target.value })} />
      </label>
      <label className="fld">
        <span>אתר לכפתור במסך התודה (לא חובה)</span>
        <input value={f.website} onChange={(e) => setForm({ website: e.target.value })} dir="ltr" placeholder="https://" />
      </label>
    </>
  );
}

function Cities({ s, setAud }: { s: State; setAud: (p: Partial<State["audience"]>) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<City[]>([]);
  const [busy, setBusy] = useState(false);
  const special = s.audience.special !== "NONE";
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setFound([]);
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      setBusy(true);
      const r = await searchCitiesAction(term);
      if (!live) return;
      setBusy(false);
      setFound(r.ok && r.data ? r.data : []);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  const chosen = useMemo(() => new Set(s.audience.cities.map((c) => c.key)), [s.audience.cities]);
  return (
    <div className="cp-cities">
      <label className="fld">
        <span>חיפוש עיר</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="למשל: רעננה" autoComplete="off" />
      </label>
      {busy && <p className="muted">מחפשים…</p>}
      {found.length > 0 && (
        <ul className="cp-found">
          {found.map((c) => (
            <li key={c.key}>
              <button
                type="button"
                disabled={chosen.has(c.key) || s.audience.cities.length >= 25}
                onClick={() => {
                  setAud({ cities: [...s.audience.cities, { key: c.key, name: c.name, radius: special ? SPECIAL_MIN_RADIUS_KM : CITY_MIN_RADIUS_KM }] });
                  setQ("");
                  setFound([]);
                }}
              >
                {c.name}
                {c.region && <small>{c.region}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {s.audience.cities.length > 0 && (
        <ul className="cp-chosen">
          {s.audience.cities.map((c) => (
            <li key={c.key}>
              <b>{c.name}</b>
              <label className="sel">
                <span className="sr">רדיוס סביב {c.name}</span>
                <select value={c.radius} onChange={(e) => setAud({ cities: s.audience.cities.map((x) => (x.key === c.key ? { ...x, radius: Number(e.target.value) } : x)) })}>
                  {RADII.filter((r) => !special || r >= SPECIAL_MIN_RADIUS_KM).map((r) => (
                    <option key={r} value={r}>
                      +{r} ק״מ
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="ib" aria-label={`הסרת ${c.name}`} onClick={() => setAud({ cities: s.audience.cities.filter((x) => x.key !== c.key) })}>
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {s.audience.cities.length > 0 && (
        <small className="muted">
          סביב עיר פייסבוק מאפשרים רדיוס של {special ? SPECIAL_MIN_RADIUS_KM : CITY_MIN_RADIUS_KM} עד {CITY_MAX_RADIUS_KM} ק״מ.
        </small>
      )}
    </div>
  );
}

function AdEditor({
  ad,
  n,
  pageName,
  cta,
  onChange,
  onFile,
  onRemove,
}: {
  ad: Ad;
  n: number | null;
  pageName: string;
  cta: string;
  onChange: (p: Partial<Ad>) => void;
  onFile: (f: File) => void;
  onRemove?: () => void;
}) {
  const src = ad.preview ?? (ad.media?.kind === "image" ? ad.media.url : ad.media?.kind === "video" ? ad.media.thumb : null);
  const video = ad.media?.kind === "video";
  return (
    <div className="cp-ad-edit">
      <div className="cp-ad-fields">
        <div className="cp-ad-top">
          <h3>{n ? `מודעה ${n}` : "המודעה"}</h3>
          {onRemove && (
            <button type="button" className="btn sm ghost" onClick={onRemove}>
              הסרה
            </button>
          )}
        </div>
        <label className="upload cp-upload">
          <input
            type="file"
            accept="image/jpeg,image/png,video/mp4,video/quicktime"
            className="sr"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
              e.target.value = "";
            }}
          />
          <span className="btn">
            <Icon name="upload" />
            {ad.uploading ? "מעלים לפייסבוק…" : ad.media ? "החלפת התמונה או הסרטון" : "תמונה או סרטון"}
          </span>
          <small className="muted">תמונה ריבועית (1080×1080) או 4:5 עובדת הכי טוב גם בפיד וגם באינסטגרם. סרטון: MP4 עד 200MB.</small>
        </label>
        {ad.error && <p className="form-error">{ad.error}</p>}
        {video && ad.media?.kind === "video" && !ad.media.thumb && !ad.media.failed && <p className="muted">הסרטון עלה. פייסבוק מעבדים אותו, וזה לוקח בדרך כלל דקה או שתיים…</p>}
        <label className="fld">
          <span className="req">טקסט</span>
          <textarea rows={4} value={ad.text} maxLength={2000} onChange={(e) => onChange({ text: e.target.value })} placeholder="מה מציעים, למי, ולמה עכשיו. השורה הראשונה היא החשובה." />
        </label>
        <label className="fld">
          <span className="req">כותרת</span>
          <input value={ad.title} maxLength={120} onChange={(e) => onChange({ title: e.target.value })} placeholder="למשל: 4 חדרים ברעננה, מ-2.9 מיליון" />
        </label>
        <label className="fld">
          <span>תיאור (לא חובה)</span>
          <input value={ad.description} maxLength={120} onChange={(e) => onChange({ description: e.target.value })} />
        </label>
      </div>
      <div className="cp-preview" aria-label="כך המודעה תיראה בערך">
        <div className="cp-pv-head">
          <span className="cp-pv-av" aria-hidden="true">
            {pageName.slice(0, 1)}
          </span>
          <span>
            <b>{pageName || "העמוד"}</b>
            <small>ממומן</small>
          </span>
        </div>
        <p className="cp-pv-text">{ad.text || "הטקסט של המודעה"}</p>
        <div className="cp-pv-media">
          {src ? (
            <img src={src} alt="" referrerPolicy="no-referrer" />
          ) : (
            <span className="cp-nothumb" aria-hidden="true">
              <Icon name={video ? "monitor" : "upload"} />
            </span>
          )}
        </div>
        <div className="cp-pv-foot">
          <span>
            <b>{ad.title || "כותרת"}</b>
            {ad.description && <small>{ad.description}</small>}
          </span>
          <span className="cp-pv-cta">{cta}</span>
        </div>
      </div>
    </div>
  );
}
