"use client";

import { useEffect, useState } from "react";
import { checkConnection, isOfflineOn, onOfflineChange, prepareOffline, readOfflineData, refreshOfflineData, waitingCount } from "@/lib/offline-store";

const CHECK_MS = 60_000;
const REFRESH_MS = 10 * 60_000;

/** Top-bar link to the offline screen: how many vouchers wait, and a clear bar when the server cannot be reached. */
export function OfflineStatus({ userId }: { userId: number }) {
  const [on, setOn] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [up, setUp] = useState(true);

  useEffect(() => {
    let live = true;
    const count = async () => {
      if (!isOfflineOn()) return;
      const n = await waitingCount().catch(() => 0);
      if (!live) return;
      setOn(true);
      setWaiting(n);
    };
    const check = async () => {
      if (!isOfflineOn() || document.visibilityState !== "visible") return;
      const c = await checkConnection();
      if (live) setUp(c.up);
    };
    const keepFresh = async () => {
      if (!isOfflineOn()) return;
      const data = await readOfflineData();
      if (data?.user.id !== userId) await refreshOfflineData();
      if (!data || Date.now() - Date.parse(data.at) > REFRESH_MS) await prepareOffline();
    };
    void count();
    void keepFresh().catch(() => check());
    const stop = onOfflineChange(count);
    const timer = setInterval(check, CHECK_MS);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      live = false;
      stop();
      clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, [userId]);

  return (
    <>
      <a
        href="/offline"
        className="mono text-[11px] uppercase tracking-[0.06em] border px-3 py-1.5 whitespace-nowrap"
        style={waiting || !up ? { borderColor: "var(--danger)", color: "var(--danger)", fontWeight: 700 } : { borderColor: "var(--border)", color: "var(--muted)" }}
        title={on ? "Enter cash and bank vouchers without internet" : "Set this PC up to work without internet"}
      >
        {waiting ? `${waiting} waiting to sync` : on ? "Offline ready" : "Offline mode"}
      </a>
      {on && !up && (
        <div className="fixed bottom-0 left-0 lg:left-56 right-0 z-[60] bg-[var(--danger)] text-white px-4 py-3 flex flex-wrap items-center justify-center gap-4 text-[13px] font-semibold no-print" role="alert">
          <span>No connection to the server. Nothing can be saved on this page right now.</span>
          <a href="/offline" target="_blank" rel="noreferrer" className="border border-white px-3 py-1 uppercase text-[11px] tracking-[0.06em]">
            Work offline
          </a>
        </div>
      )}
    </>
  );
}
