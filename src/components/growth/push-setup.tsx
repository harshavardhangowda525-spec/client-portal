"use client";

import { useEffect, useState } from "react";
import { savePushAction, removePushAction, sendTestPushAction } from "@/app/actions/growth-engine";
import { pushToast } from "@/components/forms";
import { Icon } from "@/components/icons";

type State = "loading" | "unsupported" | "ios-install" | "denied" | "off" | "on" | "not-configured";

function b64ToBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

/** Turn phone/desktop notifications on for this device. On iPhone, guides the client to Add to Home Screen first (iOS 16.4+). */
export function PushSetup({ publicKey, compact }: { publicKey: string | null; compact?: boolean }) {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      if (!publicKey) return setState("not-configured");
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!supported) return setState(isIos() && !standalone() ? "ios-install" : "unsupported");
      if (Notification.permission === "denied") return setState("denied");
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      const sub = await reg.pushManager.getSubscription();
      setState(sub ? "on" : "off");
      if (sub) void savePushAction(sub.toJSON()); // keeps the server copy fresh (keys can rotate)
    })().catch(() => setState("unsupported"));
  }, [publicKey]);

  async function enable() {
    if (!publicKey) return;
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState(perm === "denied" ? "denied" : "off"); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
      const r = await savePushAction(sub.toJSON());
      if (r?.ok) { setState("on"); pushToast(r.message ?? "Notifications are on."); } else pushToast(r?.error ?? "Couldn't turn notifications on.", true);
    } catch { pushToast("Couldn't turn notifications on in this browser.", true); } finally { setBusy(false); }
  }
  async function disable() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await removePushAction(sub.endpoint); await sub.unsubscribe(); }
      setState("off");
    } finally { setBusy(false); }
  }
  async function test() {
    const r = await sendTestPushAction(null);
    pushToast(r?.error ?? r?.message ?? "Sent.", !!r?.error);
  }

  if (state === "loading" || state === "not-configured") return null;
  if (compact && state === "on") return null;
  return (
    <div className={`push-setup ${compact ? "compact" : ""}`} data-state={state}>
      <span className="push-icon" aria-hidden="true"><Icon name="bell" /></span>
      <div className="grow">
        {state === "on" && <><strong>Notifications are on</strong><div className="small muted">Offers, credits and project updates reach this device even when the portal is closed.</div></>}
        {state === "off" && <><strong>Get updates on your phone</strong><div className="small muted">Offers, credits and project updates, even when the portal is closed. You can turn this off any time.</div></>}
        {state === "denied" && <><strong>Notifications are blocked</strong><div className="small muted">Allow notifications for this site in your browser settings, then reload this page.</div></>}
        {state === "unsupported" && <><strong>This browser can't show notifications</strong><div className="small muted">Try Chrome on Android, or Safari on iPhone after adding the portal to your Home Screen. We'll also email you.</div></>}
        {state === "ios-install" && <>
          <strong>On iPhone: add the portal to your Home Screen first</strong>
          <ol className="ios-steps small">
            <li>Tap the <b>Share</b> button <span aria-hidden="true">(□↑)</span> in Safari.</li>
            <li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Open <b>Infinity</b> from your Home Screen and tap <b>Turn on notifications</b> here.</li>
          </ol>
          <div className="small muted">Needs iOS 16.4 or later.</div>
        </>}
      </div>
      <div className="row">
        {state === "off" && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={enable}>Turn on notifications</button>}
        {state === "on" && !compact && <><button type="button" className="btn btn-sm" onClick={test}>Send a test</button><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={disable}>Turn off</button></>}
      </div>
    </div>
  );
}
