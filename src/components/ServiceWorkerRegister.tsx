"use client";

import { useEffect } from "react";

/** Registers the app-shell service worker in production builds only (it would fight hot reload in dev). */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {
      /* Offline loading is a progressive enhancement; the app still works online without it. */
    });
  }, []);
  return null;
}
