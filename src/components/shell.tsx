"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { Toaster } from "./forms";
import { ThemeToggle } from "./theme-toggle";

export type NavItem = { href: string; label: string; icon: IconName; count?: number; exact?: boolean };
export type NavGroup = { label?: string; items: NavItem[] };

const cleanHref = (href: string) => href.split("?")[0].split("#")[0];

export function Shell({ groups, user, children, topRight, logout, banner, bottomNav }: {
  groups: NavGroup[]; user: { name: string; sub: string; initials: string }; children: ReactNode; topRight?: ReactNode; logout: ReactNode; banner?: ReactNode;
  /** Up to 5 items shown as a bottom tab bar on phones. */
  bottomNav?: NavItem[];
}) {
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  useEffect(() => {
    setOpen(false);
    setPendingPath(null);
  }, [path]);
  const current = pendingPath ?? path;
  const active = (i: NavItem) => {
    const target = cleanHref(i.href);
    return i.exact ? current === target : current === target || current.startsWith(`${target}/`);
  };
  const onNavClick = (href: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const target = cleanHref(href);
    if (target !== path) setPendingPath(target);
    setOpen(false);
  };
  const warm = (href: string) => () => {
    try { router.prefetch(href); } catch { /* ignore */ }
  };
  return (
    <div className="app" data-nav-open={open} data-bottom-nav={bottomNav?.length ? "true" : undefined}>
      {pendingPath && <div className="nav-progress" aria-hidden="true" />}
      <a href="#main" className="skip-link">Skip to content</a>
      <aside className="sidebar" aria-label="Main navigation">
        <Link href="/" prefetch={false} className="brand">
          <span className="brand-mark" aria-hidden="true">∞</span>
          <span><span className="brand-name">Infinity Web &amp; Apps</span><br /><span className="brand-sub">Project Portal</span></span>
        </Link>
        {groups.map((g, gi) => (
          <nav className="nav" key={gi} aria-label={g.label ?? "Navigation"}>
            {g.label && <div className="nav-label">{g.label}</div>}
            {g.items.map((i) => (
              <Link key={i.href} href={i.href} prefetch={false} onMouseEnter={warm(i.href)} onTouchStart={warm(i.href)} onClick={onNavClick(i.href)} aria-current={active(i) ? "page" : undefined}>
                <Icon name={i.icon} />{i.label}{i.count ? <span className="count" aria-label={`${i.count} unread`}>{i.count}</span> : null}
              </Link>
            ))}
          </nav>
        ))}
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">{user.initials}</span>
            <div style={{ minWidth: 0 }}>
              <div className="small truncate" style={{ fontWeight: 500 }}>{user.name}</div>
              <div className="tiny faint truncate">{user.sub}</div>
            </div>
          </div>
          <ThemeToggle />
          {logout}
        </div>
      </aside>
      {open && <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 40, background: "rgba(0,0,0,.5)" }} aria-hidden="true" />}
      <div className="main">
        {banner}
        <header className="topbar">
          <button className="btn btn-ghost icon-btn menu-toggle" onClick={() => setOpen((v) => !v)} aria-label="Open menu" aria-expanded={open}>
            <Icon name="menu" />
          </button>
          <div className="spacer" />
          <span className="hide-lg"><ThemeToggle compact /></span>
          {topRight}
        </header>
        <main id="main" className="content"><div key={path} className="page-anim">{children}</div></main>
        {bottomNav?.length ? (
          <nav className="bottom-nav" aria-label="Quick navigation">
            {bottomNav.slice(0, 5).map((i) => (
              <Link key={i.href} href={i.href} prefetch={false} onMouseEnter={warm(i.href)} onTouchStart={warm(i.href)} onClick={onNavClick(i.href)} aria-current={active(i) ? "page" : undefined}>
                <span className="bottom-nav-icon"><Icon name={i.icon} />{i.count ? <span className="dot" aria-hidden="true" /> : null}</span>
                <span>{i.label}</span>{i.count ? <span className="sr-only">{`, ${i.count} new`}</span> : null}
              </Link>
            ))}
          </nav>
        ) : null}
        <Toaster />
      </div>
    </div>
  );
}
