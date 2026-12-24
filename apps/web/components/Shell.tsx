import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { DEMO, resetDemo } from "@/lib/client";
import { Mark } from "./Mark";

export type NavItem = { href: string; label: string; icon: LucideIcon; image?: string | null; current?: boolean; count?: number; onClick?: () => void };

/** The frame of every page: navigation on the left, at the bottom on phones. */
export function Shell({ nav, label, demo = DEMO, children }: { nav: NavItem[]; label: string; demo?: boolean; children: React.ReactNode }) {
  const foot = (
    <>
      {DEMO && <button onClick={resetDemo}>Reset</button>}
      <a href="https://github.com/sibrahimpa1/cutpilot" target="_blank" rel="noreferrer" title="Source on GitHub">{demo ? "Demo data" : "GitHub"}</a>
    </>
  );
  return (
    <div className="app">
      <aside className="side">
        <Link href="/" className="mark" aria-label="CutPilot, all projects" title="All projects"><Mark /></Link>
        <nav className="nav" aria-label={label}>
          {nav.map((n) => {
            const inner = (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <span className="ico">{n.image ? <img src={n.image} alt="" /> : <n.icon size={18} aria-hidden />}</span>
                <span className="name cut">{n.label}</span>
                {n.count ? <span className="count">{n.count}<span className="sr"> to review</span></span> : null}
              </>
            );
            const current = n.current ? "page" : undefined;
            return n.onClick ? (
              <a key={n.href} href={n.href} aria-current={current} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); n.onClick!(); }}>{inner}</a>
            ) : (
              <Link key={n.href} href={n.href} aria-current={current}>{inner}</Link>
            );
          })}
        </nav>
        <div className="side-foot">{foot}</div>
      </aside>
      <main className="main">{children}<div className="phone-foot">{foot}</div></main>
    </div>
  );
}

export const Chip = ({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) => (
  <h2 className="chip"><span className="ico"><Icon size={13} aria-hidden /></span>{children}</h2>
);

export const Empty = ({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) => (
  <div className="empty"><span className="coin accent"><Icon size={22} aria-hidden /></span>{children}</div>
);

/** A choice between a few options, all visible. */
export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, React.ReactNode][]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => v !== value && onChange(v)}>{l}</button>)}
    </div>
  );
}
