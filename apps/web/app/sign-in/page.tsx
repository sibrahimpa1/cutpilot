"use client";

import { useState } from "react";
import { Mark } from "@/components/Mark";

export default function SignIn() {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <main style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 16 }}>
      <form
        className="form"
        style={{ width: "100%", maxWidth: 320 }}
        onSubmit={async (e) => {
          e.preventDefault();
          const res = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }).catch(() => null);
          if (res?.ok) window.location.href = "/";
          else setError((await res?.json().catch(() => null))?.error ?? "The server does not answer.");
        }}
      >
        <h1 className="mark"><Mark /> CutPilot</h1>
        <label>Access token<input className="field" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} aria-invalid={!!error} autoFocus /></label>
        {error && <p role="alert" className="bad small">{error}</p>}
        <button className="btn go" disabled={!token}>Sign in</button>
      </form>
    </main>
  );
}
