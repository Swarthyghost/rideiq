"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

const POLL_MS = 20_000;

/**
 * Keeps the dashboard's "Waiting for your approval" card current without a reload. It polls a tiny
 * endpoint and only re-renders the page when the list of waiting reports actually changes, so an
 * open dashboard costs a few database reads a minute instead of re-reading every payment.
 */
export function PendingWatcher({ signature }: { signature: string }) {
  const router = useRouter();
  const known = useRef(signature);

  useEffect(() => {
    known.current = signature;
  }, [signature]);

  useEffect(() => {
    let stopped = false;

    async function check() {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch("/api/pending-reports", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { signature: string };
        if (stopped || data.signature === known.current) return;
        // Remember it first, so a mismatch that a refresh can't resolve never turns into a refresh loop.
        known.current = data.signature;
        router.refresh();
      } catch {
        // Offline or a hiccup: try again on the next tick.
      }
    }

    const timer = setInterval(check, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  return null;
}
