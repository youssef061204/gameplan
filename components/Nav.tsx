"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

const LINKS: { href: string; label: string; live?: boolean }[] = [
  { href: "/livemode", label: "Live Mode", live: true },
  { href: "/gameplan", label: "GamePlan AI" },
  { href: "/live", label: "Live Lab" },
  { href: "/matchups", label: "Matchups" },
  { href: "/styles", label: "Styles" },
  { href: "/teams", label: "Teams" },
  { href: "/playbooks", label: "Playbooks" },
  { href: "/lab", label: "Model Lab" },
];

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/80 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 font-display text-lg font-bold tracking-tight">
          <Logo />
          <span>Game<span className="text-accent">Plan</span></span>
        </Link>
        <nav className="hidden gap-1 md:flex">
          {LINKS.map((l) => {
            const active = path === l.href || path.startsWith(l.href + "/");
            return (
              <Link key={l.href} href={l.href}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition ${active ? "bg-panel2 text-text" : "text-muted hover:text-text"}`}>
                {l.live && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-bad" />}
                {l.label}
              </Link>
            );
          })}
        </nav>
        <button className="md:hidden rounded-lg border border-line px-3 py-1.5 text-sm" onClick={() => setOpen(!open)} aria-expanded={open}>Menu</button>
      </div>
      {open && (
        <nav className="md:hidden border-t border-line px-4 py-2 grid grid-cols-1 gap-1">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-sm text-muted hover:bg-panel2 hover:text-text">{l.label}</Link>
          ))}
        </nav>
      )}
    </header>
  );
}

export function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
      <rect x="2" y="5" width="28" height="22" rx="4" fill="none" stroke="var(--accent)" strokeWidth="2" />
      <line x1="16" y1="5" x2="16" y2="27" stroke="var(--accent)" strokeWidth="1.5" />
      <circle cx="16" cy="16" r="4" fill="none" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M6 21 L11 13 L19 18 L26 9" fill="none" stroke="var(--text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
