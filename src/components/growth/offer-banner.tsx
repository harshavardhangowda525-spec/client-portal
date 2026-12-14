"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Icon } from "@/components/icons";
import { markOffersSeenAction } from "@/app/actions/growth-engine";

/** "New offer" strip shown on every portal page until the client opens their offers or dismisses it. */
export function OfferBanner({ offer, count }: { offer: { title: string; body: string | null; link: string; type: string }; count: number }) {
  const path = usePathname();
  const [hidden, setHidden] = useState(false);
  if (hidden || path === "/portal/offers" || path === offer.link) return null;
  const more = count > 1 ? ` +${count - 1} more` : "";
  return (
    <div className="offer-banner" role="status">
      <span className="offer-banner-ic" aria-hidden="true"><Icon name="gift" /></span>
      <span className="offer-banner-text"><strong>{offer.title}</strong>{offer.body ? <span className="offer-banner-body"> {offer.body}</span> : null}{more && <span className="faint">{more}</span>}</span>
      <Link href={offer.type === "referral_offer" ? "/portal/referrals" : "/portal/offers"} className="btn btn-sm btn-primary" onClick={() => void markOffersSeenAction()}>
        {offer.type === "referral_offer" ? "Share my link" : "See offer"}</Link>
      <button type="button" className="btn btn-ghost btn-sm icon-btn" aria-label="Dismiss" onClick={() => { setHidden(true); void markOffersSeenAction(); }}><Icon name="x" /></button>
    </div>
  );
}
