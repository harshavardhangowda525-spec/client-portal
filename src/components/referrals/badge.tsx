"use client";

import { useState } from "react";
import { CopyButton } from "../forms";
import { badgeHtml } from "@/lib/badge";

/** Preview and copy the footer badge for a client's website. */
export function BadgeSnippet({ url, company }: { url: string; company: string }) {
  const [dark, setDark] = useState(false);
  const html = badgeHtml(url, company, dark);
  return (
    <div className="stack-sm">
      <div style={{ padding: 14, borderRadius: 12, background: dark ? "#111529" : "#f4f6fb" }} dangerouslySetInnerHTML={{ __html: html }} />
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <label className="check small"><input type="checkbox" checked={dark} onChange={(e) => setDark(e.target.checked)} /> <span>Dark footer</span></label>
        <CopyButton text={html} label="Copy badge code" />
      </div>
    </div>
  );
}
