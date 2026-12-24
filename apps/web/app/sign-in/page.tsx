"use client";

import { useState } from "react";
import { api } from "@/lib/client";

export default function SignIn() {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form
        className="panel w-full max-w-sm space-y-3 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api("/api/session", { method: "POST", json: { token } });
            window.location.href = "/";
          } catch (err: any) {
            setError(err.message);
          }
        }}
      >
        <h1 className="text-lg font-semibold">CutPilot</h1>
        <label className="block text-sm" htmlFor="token">
          Access token
        </label>
        <input id="token" className="field" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={!token}>
          Sign in
        </button>
      </form>
    </main>
  );
}
