"use client";

import { useState, type FormEvent } from "react";
import { useAuth } from "./AuthProvider";

export function LoginForm() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const message = await signIn(email, password);
    if (message) setError(message);
    setBusy(false);
  }

  return (
    <main className="mx-auto w-[min(100%-1.5rem,28rem)] py-3">
      <form onSubmit={onSubmit} className="paper min-h-[calc(100dvh-1.5rem)]" aria-labelledby="signin-title">
        <div className="paper-body">
          <h1 id="signin-title" className="m-0 text-[28px] font-bold leading-[56px]">Notepad</h1>
          <label htmlFor="email" className="block text-[15px] text-ink-soft">Email</label>
          <input id="email" className="field" type="email" inputMode="email" autoComplete="username"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={email}
            onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="password" className="block text-[15px] text-ink-soft">Password</label>
          <input id="password" className="field" type="password" autoComplete="current-password" required
            value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="h-[var(--line)]" />
          <button className="btn" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          <p role="alert" className="m-0 mt-[var(--line)] min-h-[calc(var(--line)*2)] text-[15px] text-danger">
            {error}
          </p>
        </div>
      </form>
    </main>
  );
}
