"use client";

import { useEffect, useState } from "react";

// A screen left open while a new version goes up can no longer save: the server does not know its buttons any more.
// So every screen asks now and then (and when it comes back to the front) which version the server runs. When it
// changed: if nobody is typing, the screen refreshes itself; if someone is, a bar asks to refresh, so nothing typed
// is lost. useRunner asks too, right after a save fails.
const MINE = process.env.APP_BUILD ?? "";
const EVERY = 2 * 60_000;
export const VERSION_CHECK = "meitar:version-check";

let known: boolean | null = null; // the last answer: true = a new version is up

export async function newVersionUp(): Promise<boolean> {
  try {
    const r = await fetch("/api/version", { cache: "no-store" });
    if (!r.ok) return known ?? false;
    const { build } = (await r.json()) as { build?: string };
    known = !!build && !!MINE && build !== MINE;
  } catch {
    // no connection: nothing to say yet
  }
  return known ?? false;
}

/** Someone is in the middle of something: a field with text in it, or a drawer open. */
function busy(): boolean {
  const a = document.activeElement;
  if (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit"].includes(a.type))) return true;
  if (document.querySelector(".drawer.open, .sheet.open, [role=dialog][aria-modal=true]")) return true;
  return [...document.querySelectorAll("textarea")].some((t) => t.value.trim().length > 0);
}

export function VersionWatch() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!MINE) return;
    let stop = false;
    const check = async () => {
      if (stop || !(await newVersionUp())) return;
      if (!busy() || document.visibilityState === "hidden") location.reload();
      else setStale(true);
    };
    const onVisible = () => document.visibilityState === "visible" && check();
    const id = setInterval(check, EVERY);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(VERSION_CHECK, check);
    return () => {
      stop = true;
      clearInterval(id);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(VERSION_CHECK, check);
    };
  }, []);
  if (!stale) return null;
  return (
    <div className="ver-bar" role="alert">
      <span>יש גרסה חדשה של המערכת. כדי שהשמירה תעבוד צריך לרענן. מה שכתבתם בתיאור הפגישה נשמר, ושאר הטקסט כדאי להעתיק לפני.</span>
      <button type="button" onClick={() => location.reload()}>
        לרענן עכשיו
      </button>
    </div>
  );
}
