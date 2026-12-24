"use client";

import { Bot, Cog, Download, ScrollText, Timer, User } from "lucide-react";
import { useState } from "react";
import { DEMO, logUrl } from "@/lib/client";
import type { ProjectState } from "@/lib/types";
import { Chip, Empty, Seg } from "./Shell";

const WHO = { ai: ["Assistant", Bot, "accent"], user: ["Person", User, "good"], system: ["System", Cog, ""] } as const;
type Who = keyof typeof WHO;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export function LogView({ state }: { state: ProjectState }) {
  const [who, setWho] = useState<Who | "all">("all");
  const rows = state.events.filter((e) => who === "all" || e.actor === who).reverse();
  const spent = new Map<string, number>();
  for (const e of state.events) if (e.durationMs && e.durationMs >= 50) spent.set(e.action, (spent.get(e.action) ?? 0) + e.durationMs);
  const top = [...spent].sort((a, b) => b[1] - a[1]).slice(0, 6);
  return (
    <div className="grid g-side">
      <section className="card flush">
        <div className="card-head">
          <Chip icon={ScrollText}>Log</Chip>
          <div className="push"><Seg<Who | "all"> label="Who" value={who} options={[["all", "Everyone"], ...(Object.keys(WHO) as Who[]).map((k): [Who, string] => [k, WHO[k][0]])]} onChange={setWho} /></div>
          {!DEMO && <a className="btn sm" href={logUrl(state.project.id)}><Download size={15} aria-hidden />Download</a>}
        </div>
        {rows.length ? (
          <div className="scrollx" role="region" aria-label="Log entries" tabIndex={0}>
            <table className="log">
              <thead><tr><th>Action</th><th>Detail</th><th className="num">Took</th><th className="num">Time</th></tr></thead>
              <tbody>
                {rows.map((e) => {
                  const [name, Icon, tone] = WHO[e.actor];
                  return (
                    <tr key={e.id}>
                      <td><div className="row"><span className={`coin ${tone}`}><Icon size={16} aria-hidden /></span><div><div style={{ fontWeight: 600 }}>{e.action}</div><div className="meta">{name}, {e.tool === "heuristic" ? "Built-in rules" : e.tool}</div></div></div></td>
                      <td className="dim small wide" style={{ overflowWrap: "anywhere" }}>{e.detail}</td>
                      <td className="num took" style={{ whiteSpace: "nowrap" }}>{e.durationMs && e.durationMs >= 50 ? secs(e.durationMs) : ""}</td>
                      <td className="num dim at" style={{ whiteSpace: "nowrap" }}>{new Date(e.ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty icon={ScrollText}><p>Nothing yet.</p></Empty>}
      </section>
      {top.length > 0 && (
        <section className="card">
          <div className="card-head"><Chip icon={Timer}>Working time</Chip><span className="meta num push">{secs([...spent.values()].reduce((a, b) => a + b))}</span></div>
          <div className="bars">
            {top.map(([name, ms]) => (
              <div key={name}>
                <div className="row small" style={{ marginBottom: 6 }}><span className="grow cut">{name}</span><span className="num" style={{ fontWeight: 600 }}>{secs(ms)}</span></div>
                <div className="gauge"><i style={{ width: `${Math.max(1.5, (ms / top[0][1]) * 100)}%` }} /></div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
