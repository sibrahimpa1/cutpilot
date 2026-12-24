"use client";

import { useState } from "react";
import { DEMO, logUrl } from "@/lib/client";
import type { ProjectState } from "@/lib/types";

const WHO = { ai: "Assistant", user: "Person", system: "System" } as const;

export function LogView({ state }: { state: ProjectState }) {
  const [who, setWho] = useState<keyof typeof WHO | "">("");
  const rows = state.events.filter((e) => !who || e.actor === who).reverse();
  return (
    <main className="page">
      <div className="in" style={{ gap: 16 }}>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <h1 style={{ flex: 1 }}>Log</h1>
          <select className="field" style={{ width: 140 }} aria-label="Who" value={who} onChange={(e) => setWho(e.target.value as typeof who)}>
            <option value="">Everyone</option>
            {Object.entries(WHO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {!DEMO && <a className="btn" href={logUrl(state.project.id)}>Download</a>}
        </div>
        {rows.length ? (
          <div className="scrollx" role="region" aria-label="Log entries" tabIndex={0}>
            <table>
              <thead><tr><th>Time</th><th>Who</th><th>Tool</th><th>Action</th><th>Detail</th><th className="num">Took</th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td style={{ whiteSpace: "nowrap" }}>{new Date(e.ts).toLocaleTimeString(undefined, { hour12: false })}</td>
                    <td>{WHO[e.actor]}</td>
                    <td>{e.tool === "heuristic" ? "Built-in rules" : e.tool}</td>
                    <td>{e.action}</td>
                    <td className="dim" style={{ minWidth: 280, overflowWrap: "anywhere" }}>{e.detail}</td>
                    <td className="num" style={{ whiteSpace: "nowrap" }}>{e.durationMs != null ? `${(e.durationMs / 1000).toFixed(1)} s` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="dim">Nothing yet.</p>}
      </div>
    </main>
  );
}
