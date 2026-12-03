"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";

export function PreviewViewer({ previewId, url, embedBlocked, recordVisit }: { previewId?: string; url: string; embedBlocked: boolean; recordVisit?: boolean }) {
  const [device, setDevice] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!previewId || !recordVisit) return;
    const match = /(?:^|;\s*)iwa_seen_preview=([^;]*)/.exec(document.cookie);
    const prev = match ? decodeURIComponent(match[1]).split(",").filter(Boolean) : [];
    if (!prev.includes(previewId)) {
      const next = [previewId, ...prev].slice(0, 12).join(",");
      document.cookie = `iwa_seen_preview=${encodeURIComponent(next)}; path=/portal; max-age=2592000; SameSite=Lax`;
    }
  }, [previewId, recordVisit]);
  const fullscreen = () => { const el = wrap.current; if (!el) return; if (document.fullscreenElement) void document.exitFullscreen(); else void el.requestFullscreen?.(); };
  if (embedBlocked) {
    return (
      <div className="glass panel">
        <div className="empty">
          <div className="icon"><Icon name="external" /></div>
          <h3>This preview opens in a new tab</h3>
          <p>The website&apos;s security settings do not allow it to be shown inside the portal.</p>
          <div style={{ marginTop: 16 }}><a className="btn btn-primary" href={url} target="_blank" rel="noopener noreferrer"><Icon name="external" /> Open preview</a></div>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      <div className="row-between">
        <div className="seg" role="group" aria-label="Preview size">
          {(["desktop", "tablet", "mobile"] as const).map((d) => (
            <button key={d} type="button" aria-pressed={device === d} onClick={() => setDevice(d)}>
              <span className="row" style={{ gap: 6 }}><Icon name={d === "desktop" ? "monitor" : d === "tablet" ? "tablet" : "phone"} />{d[0].toUpperCase() + d.slice(1)}</span>
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <span className="tiny faint hide-sm">If the preview stays blank, use “Open in new tab”.</span>
          <button type="button" className="btn btn-sm" onClick={fullscreen}><Icon name="monitor" /> Full screen</button>
        </div>
      </div>
      <div className="frame-wrap" ref={wrap}>
        <iframe className="frame" data-device={device} src={url} title="Website preview"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" loading="lazy" />
      </div>
    </div>
  );
}
