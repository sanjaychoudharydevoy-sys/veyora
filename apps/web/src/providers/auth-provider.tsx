"use client";

import * as React from "react";
import { useAuthStore } from "@/stores/auth-store";
import { apiClient } from "@/lib/api/api-client";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const setStatus = useAuthStore((s) => s.setStatus);
  const initRef = React.useRef(false);

  React.useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;

    async function restoreSession() {
      const currentStatus = useAuthStore.getState().status;
      if (currentStatus === "authenticated") {
        return;
      }

      setStatus("initializing");
      // Uses ApiClient's single-flight refresh mutex so concurrent 401 retries
      // never trigger a duplicate /auth/refresh rotation race.
      await apiClient.refreshSession();
    }

    restoreSession();

    // Multi-tab synchronization via BroadcastChannel
    if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel("veyora_web_auth");
      channel.onmessage = (event) => {
        if (event.data?.type === "LOGOUT") {
          useAuthStore.getState().clearAuth();
        } else if (event.data?.type === "SESSION_SYNC") {
          const status = useAuthStore.getState().status;
          if (status !== "authenticated") {
            restoreSession();
          }
        }
      };
      return () => {
        channel.close();
      };
    }
  }, [setStatus]);

  return <>{children}</>;
}
