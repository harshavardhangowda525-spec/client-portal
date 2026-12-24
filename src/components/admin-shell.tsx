import type { ReactNode } from "react";
import Link from "next/link";
import { Shell } from "./shell";
import { initials } from "./ui";
import { Icon } from "./icons";
import { logoutAction } from "@/app/actions/auth";
import { getAdminShellSummary } from "@/server/dashboards";
import { smsPendingCount } from "@/server/growth-engine";
import type { Actor } from "@/lib/db";

export async function AdminShell({ actor, children }: { actor: Actor; children: ReactNode }) {
  const [{ unread, resolveCount }, smsCount] = await Promise.all([getAdminShellSummary(actor), smsPendingCount(actor).catch(() => 0)]);
  return (
    <Shell
      groups={[
        { label: "Workspace", items: [
          { href: "/admin", label: "Dashboard", icon: "grid", exact: true },
          { href: "/admin/proposals", label: "Proposals", icon: "file" },
          { href: "/admin/projects", label: "Projects", icon: "briefcase" },
          { href: "/admin/clients", label: "Clients", icon: "users" },
          { href: "/admin/maintenance", label: "Maintenance", icon: "wrench" },
          { href: "/admin/resolve", label: "Infinity Resolve", icon: "sparkle", count: resolveCount },
          { href: "/admin/referrals", label: "Referrals & leads", icon: "users" },
        ] },
        { label: "Growth", items: [
          { href: "/admin/growth-engine", label: "Growth engine", icon: "sparkle", exact: true },
          { href: "/admin/growth-engine/inbound", label: "Get more clients", icon: "trend" },
          { href: "/admin/growth-engine/campaigns", label: "Offers & credits setup", icon: "gift" },
          { href: "/admin/growth-engine/sms", label: "Text offers", icon: "chat", count: smsCount },
          { href: "/admin/growth", label: "Revenue & growth", icon: "trend" },
          { href: "/admin/services", label: "Services & upgrades", icon: "store" },
          { href: "/admin/showcase", label: "Showcase", icon: "star" },
        ] },
        { label: "Account", items: [
          { href: "/admin/notifications", label: "Notifications", icon: "bell", count: unread },
          { href: "/admin/settings", label: "Settings", icon: "settings", exact: true },
          { href: "/admin/settings/pricing", label: "Pricing configuration", icon: "wallet" },
          { href: "/admin/settings/maintenance", label: "Maintenance & payments", icon: "qr" },
        ] },
      ]}
      user={{ name: actor.name, sub: "Administrator", initials: initials(actor.name) }}
      logout={<form action={logoutAction}><button className="btn btn-ghost btn-sm btn-block" style={{ justifyContent: "flex-start" }}><Icon name="logout" /> Sign out</button></form>}
      topRight={
        <>
          <Link href="/admin/clients/new" className="btn btn-sm btn-primary"><Icon name="plus" /> New client</Link>
          <Link href="/admin/notifications" className="btn btn-ghost icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} style={{ position: "relative" }}>
            <Icon name="bell" />
            {unread > 0 && <span style={{ position: "absolute", top: 4, right: 4, width: 8, height: 8, borderRadius: 99, background: "var(--blue)" }} />}
          </Link>
        </>
      }
    >
      {children}
    </Shell>
  );
}
