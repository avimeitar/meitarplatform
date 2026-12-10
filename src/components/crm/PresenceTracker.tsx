"use client";

import { useEffect } from "react";

const MIN = 60_000;
const EVENTS = ["keydown", "pointerdown", "wheel", "touchstart", "input"] as const;

/**
 * Notes each minute in which this tab was touched (a key, a tap, a click, scrolling) and sends the minutes
 * once a minute, and right away when the tab is hidden or closed. Moving the mouse alone doesn't count.
 */
export function PresenceTracker() {
  useEffect(() => {
    const pending = new Set<number>();
    const touch = () => pending.add(Math.floor(Date.now() / MIN) * MIN);
    const flush = (leaving: boolean) => {
      if (!pending.size) return;
      const body = JSON.stringify({ m: [...pending] });
      pending.clear();
      if (leaving && navigator.sendBeacon) navigator.sendBeacon("/api/presence", new Blob([body], { type: "application/json" }));
      else void fetch("/api/presence", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
    };
    for (const e of EVENTS) window.addEventListener(e, touch, { capture: true, passive: true });
    const timer = window.setInterval(() => flush(false), MIN);
    const onHide = () => document.visibilityState === "hidden" && flush(true);
    const onLeave = () => flush(true);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onLeave);
    return () => {
      for (const e of EVENTS) window.removeEventListener(e, touch, { capture: true });
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onLeave);
      flush(true);
    };
  }, []);
  return null;
}
