"use client";

import { AuthProvider, useAuth } from "./AuthProvider";
import { LoginForm } from "./LoginForm";
import { AppShell } from "./AppShell";
import { WorkspaceProvider } from "./WorkspaceProvider";

function Gate() {
  const { state } = useAuth();
  switch (state.status) {
    case "loading":
      return <main className="grid min-h-dvh place-items-center text-ink-soft" aria-busy="true">Opening…</main>;
    case "unconfigured":
      return (
        <main className="mx-auto w-[min(100%-1.5rem,28rem)] py-3">
          <div className="paper min-h-[calc(100dvh-1.5rem)]">
            <div className="paper-body">
              <h1 className="m-0 text-[28px] font-bold leading-[56px]">Setup needed</h1>
              <p className="m-0 text-[15px]">
                Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.example), then restart.
              </p>
            </div>
          </div>
        </main>
      );
    case "signed_out":
      return <LoginForm />;
    case "signed_in":
      return (
        <WorkspaceProvider key={state.userId} userId={state.userId} email={state.email} offlineOnly={state.offlineOnly}>
          <AppShell />
        </WorkspaceProvider>
      );
  }
}

export function AppRoot() {
  return (
    <AuthProvider>
      <div id="app-root">
        <Gate />
      </div>
    </AuthProvider>
  );
}
