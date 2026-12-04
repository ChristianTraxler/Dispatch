"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

// Backstop refresh intervals while the page is visible. The live channel is
// the main signal; these only catch events it missed.
const POLL_HEALTHY_MS = 60_000;
const POLL_UNHEALTHY_MS = 10_000;
const RESUBSCRIBE_DELAY_MS = 3_000;
const REFRESH_DEBOUNCE_MS = 300;

/**
 * Subscribe to any postgres_changes event on `table` and call
 * router.refresh() — re-runs the server component, re-fetches data,
 * and re-renders without a full page reload.
 *
 * Use this on list pages where the data backing the list lives in a
 * single table the viewer is allowed to SELECT (RLS still applies).
 *
 * The channel can drop silently (app in the background, Mac asleep,
 * network change, expired access token), and Realtime does not replay
 * missed events. So this also:
 * - resubscribes with a fresh token when the channel errors or closes,
 *   and refreshes once it is back to pick up anything missed;
 * - refreshes when the page becomes visible, gains focus, or goes online;
 * - refreshes on a slow timer while visible (faster if the channel is down).
 *
 * Note: this calls setAuth before subscribe, so RLS sees an authed
 * connection and admin policies actually pass through events. (Same
 * gotcha as use-ticket-channel.)
 */
export function useRealtimeRefresh({
  table,
  filter,
}: {
  table: string;
  filter?: string;
}) {
  const router = useRouter();

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    let disposed = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let healthy = false;
    let hadFailure = false;
    let generation = 0;
    let resubscribeTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const refresh = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        if (!disposed) router.refresh();
      }, REFRESH_DEBOUNCE_MS);
    };

    const schedulePoll = () => {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(
        () => {
          if (disposed) return;
          if (document.visibilityState === "visible") refresh();
          schedulePoll();
        },
        healthy ? POLL_HEALTHY_MS : POLL_UNHEALTHY_MS,
      );
    };

    const scheduleResubscribe = () => {
      if (disposed || resubscribeTimer) return;
      resubscribeTimer = setTimeout(() => {
        resubscribeTimer = undefined;
        void subscribe();
      }, RESUBSCRIBE_DELAY_MS);
    };

    async function subscribe() {
      const gen = ++generation;
      if (channel) {
        const old = channel;
        channel = null;
        await supabase.removeChannel(old);
      }
      // getSession refreshes an expired access token, so a resubscribe
      // after the token lapsed gets a working one.
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (disposed || gen !== generation) return;
      if (session) supabase.realtime.setAuth(session.access_token);

      const ch = supabase
        .channel(`refresh:${table}:${filter ?? "all"}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table,
            ...(filter ? { filter } : {}),
          },
          () => refresh(),
        );
      channel = ch;
      ch.subscribe((status) => {
        if (disposed || channel !== ch) return;
        if (status === "SUBSCRIBED") {
          const recovered = hadFailure;
          healthy = true;
          hadFailure = false;
          schedulePoll();
          if (recovered) refresh();
        } else if (
          status === "CHANNEL_ERROR" ||
          status === "TIMED_OUT" ||
          status === "CLOSED"
        ) {
          healthy = false;
          hadFailure = true;
          schedulePoll();
          scheduleResubscribe();
        }
      });
    }

    const onWake = () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      if (hadFailure && !healthy) {
        clearTimeout(resubscribeTimer);
        resubscribeTimer = undefined;
        void subscribe();
      }
    };

    void subscribe();
    schedulePoll();
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);

    return () => {
      disposed = true;
      clearTimeout(resubscribeTimer);
      clearTimeout(refreshTimer);
      clearTimeout(pollTimer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [table, filter, router]);
}
