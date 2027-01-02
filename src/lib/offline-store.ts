"use client";

import type { OfflineEntry, OfflineType } from "./offline-entry";
import type { SyncResult } from "./offline-vouchers";

/**
 * WAITING: only on this PC, can still be changed.
 * SENT: handed to the server but no answer came back. It may already be posted,
 * so it cannot be changed, only sent again (the server answers from its ID).
 */
export type LocalStatus = "WAITING" | "SENT" | "POSTED" | "REVIEW" | "DISCARDED";
export type LocalEntry = OfflineEntry & { userName: string; status: LocalStatus; note: string | null; vno: number | null; mainId: number | null; syncedAt: string | null };
export type OfflineData = {
  user: { id: number; name: string };
  types: OfflineType[];
  accounts: { code: string; name: string }[];
  cashAcc: string;
  at: string;
};

const KEEP_DAYS = 30;
const ON = "offline-on";
const MANUAL = "offline-manual";
const CHANGED = "offline:changed";

const flag = (k: string) => typeof localStorage !== "undefined" && localStorage.getItem(k) === "1";
export const isOfflineOn = () => flag(ON);
export const isManualOffline = () => flag(MANUAL);

export function onOfflineChange(fn: () => void) {
  const ch = new BroadcastChannel(CHANGED);
  ch.onmessage = fn;
  window.addEventListener(CHANGED, fn);
  return () => {
    ch.close();
    window.removeEventListener(CHANGED, fn);
  };
}
function changed() {
  window.dispatchEvent(new Event(CHANGED));
  const ch = new BroadcastChannel(CHANGED);
  ch.postMessage(1);
  ch.close();
}

function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open("weaving-offline", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("entries", { keyPath: "uid" });
      r.result.createObjectStore("meta");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}

/** Resolves only once the browser has committed, so "saved" is never claimed early. */
async function run<T>(store: "entries" | "meta", mode: IDBTransactionMode, work: (s: IDBObjectStore, done: (v: T) => void) => void): Promise<T> {
  const idb = await open();
  try {
    return await new Promise<T>((ok, no) => {
      const tx = idb.transaction(store, mode, { durability: "strict" });
      let value: T;
      tx.oncomplete = () => ok(value);
      tx.onerror = () => no(tx.error);
      tx.onabort = () => no(tx.error ?? new Error("Not saved"));
      work(tx.objectStore(store), (v) => { value = v; });
    });
  } finally {
    idb.close();
  }
}

export const listEntries = () =>
  run<LocalEntry[]>("entries", "readonly", (s, done) => {
    const r = s.getAll();
    r.onsuccess = () => done((r.result as LocalEntry[]).sort((a, b) => a.enteredAt.localeCompare(b.enteredAt)));
  });

const unsynced = (e: LocalEntry) => e.status === "WAITING" || e.status === "SENT";
export const waitingCount = async () => (await listEntries()).filter(unsynced).length;

/** False when the entry was sent to the server meanwhile, from another tab. */
async function changeWaiting(uid: string, write: (s: IDBObjectStore) => void): Promise<boolean> {
  const ok = await run<boolean>("entries", "readwrite", (s, done) => {
    const r = s.get(uid);
    r.onsuccess = () => {
      const old = r.result as LocalEntry | undefined;
      const free = !old || old.status === "WAITING";
      if (free) write(s);
      done(free);
    };
  });
  changed();
  return ok;
}
export const saveEntry = (e: OfflineEntry, userName: string) =>
  changeWaiting(e.uid, (s) => s.put({ ...e, userName, status: "WAITING", note: null, vno: null, mainId: null, syncedAt: null } satisfies LocalEntry));
export const deleteEntry = (uid: string) => changeWaiting(uid, (s) => s.delete(uid));

const patch = (uids: string[], fn: (e: LocalEntry) => LocalEntry) =>
  run<LocalEntry[]>("entries", "readwrite", (s, done) => {
    const out: LocalEntry[] = [];
    done(out);
    for (const uid of uids) {
      const r = s.get(uid);
      r.onsuccess = () => {
        if (!r.result) return;
        const next = fn(r.result as LocalEntry);
        out.push(next);
        s.put(next);
      };
    }
  });

export type SyncOutcome = { posted: number; review: number; left: number; error: "signed_out" | "wrong_password" | "no_connection" | "failed" | null };

/** Sends this user's waiting entries. Anything without a clear answer stays on the PC. */
export async function syncEntries(userId: number, password: string): Promise<SyncOutcome> {
  const out: SyncOutcome = { posted: 0, review: 0, left: 0, error: null };
  const mine = (await listEntries()).filter((e) => e.userId === userId && unsynced(e));
  for (let i = 0; i < mine.length && !out.error; i += 50) {
    const batch = mine.slice(i, i + 50);
    const fresh = new Set(batch.filter((e) => e.status === "WAITING").map((e) => e.uid));
    const sent = await patch(batch.map((e) => e.uid), (e) => (unsynced(e) ? { ...e, status: "SENT" } : e));
    const notTaken = () => patch([...fresh], (e) => (e.status === "SENT" ? { ...e, status: "WAITING" } : e));
    let res: Response;
    try {
      res = await fetch("/api/offline/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, entries: sent.filter((e) => e.status === "SENT") }),
      });
    } catch {
      out.error = "no_connection";
      break;
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (body?.error) await notTaken();
      out.error = res.status === 401 ? "signed_out" : body?.error === "wrong_password" ? "wrong_password" : "failed";
      break;
    }
    const body = (await res.json().catch(() => null)) as { results?: (Omit<SyncResult, "status"> & { status: string })[] } | null;
    if (!body?.results) {
      out.error = "no_connection";
      break;
    }
    const byUid = new Map(body.results.map((r) => [r.uid, r]));
    await patch(sent.map((e) => e.uid), (e) => {
      const r = byUid.get(e.uid);
      if (!r) return e;
      if (r.status === "REJECTED") return { ...e, status: "WAITING", note: r.reason };
      if (r.status === "FAILED") return { ...e, note: r.reason };
      if (r.status === "POSTED") out.posted++;
      if (r.status === "REVIEW") out.review++;
      return { ...e, status: r.status as LocalStatus, note: r.reason, vno: r.vno, mainId: r.mainId, syncedAt: new Date().toISOString() };
    });
  }
  out.left = (await listEntries()).filter((e) => e.userId === userId && unsynced(e)).length;
  changed();
  return out;
}

/** Entries the server has answered for are only a local receipt; drop them after a month. */
export async function dropOldEntries() {
  const before = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
  const old = (await listEntries()).filter((e) => !unsynced(e) && e.syncedAt && e.syncedAt < before);
  if (old.length) await run<void>("entries", "readwrite", (s) => old.forEach((e) => s.delete(e.uid)));
}

export const readOfflineData = () =>
  run<OfflineData | null>("meta", "readonly", (s, done) => {
    const r = s.get("data");
    r.onsuccess = () => done((r.result as OfflineData) ?? null);
  });
/** On sign-out: account names leave the PC. Vouchers still waiting do not. */
export async function clearOfflineData() {
  if (!isOfflineOn()) return;
  await run<void>("meta", "readwrite", (s) => s.delete("data"));
  changed();
}
export async function refreshOfflineData(): Promise<OfflineData> {
  const res = await fetch("/api/offline/data", { cache: "no-store" });
  if (!res.ok) throw new Error(res.status === 401 ? "signed_out" : "failed");
  const data = (await res.json()) as OfflineData;
  await run<void>("meta", "readwrite", (s) => s.put(data, "data"));
  changed();
  return data;
}

export type Connection = { up: boolean; userId: number | null };
/** Asks the server itself: a PC can have Wi-Fi and still not reach it. */
export async function checkConnection(): Promise<Connection> {
  try {
    const res = await fetch("/api/offline/ping", { cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (res.status === 401 || res.status === 403) return { up: true, userId: null };
    const body = res.ok ? ((await res.json()) as { ok?: boolean; userId?: number | null }) : null;
    return { up: !!body?.ok, userId: body?.userId ?? null };
  } catch {
    return { up: false, userId: null };
  }
}

async function tellWorker(message: object): Promise<{ ok: boolean; error?: string }> {
  const reg = await navigator.serviceWorker.ready;
  return new Promise((ok) => {
    const { port1, port2 } = new MessageChannel();
    const t = setTimeout(() => ok({ ok: false, error: "The browser did not answer." }), 60_000);
    port1.onmessage = (e) => {
      clearTimeout(t);
      ok(e.data);
    };
    reg.active!.postMessage(message, [port2]);
  });
}

/** Downloads the latest offline screen and account list. Also the one-time set-up. */
export async function prepareOffline(): Promise<OfflineData> {
  if (!("serviceWorker" in navigator) || !("indexedDB" in window)) throw new Error("This browser cannot work offline. Use Chrome or Edge.");
  await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  const r = await tellWorker({ type: "prepare" });
  if (!r.ok) throw new Error(r.error ?? "The offline screen could not be downloaded.");
  const data = await refreshOfflineData();
  await navigator.storage?.persist?.().catch(() => false);
  localStorage.setItem(ON, "1");
  changed();
  return data;
}

export async function setManualOffline(on: boolean) {
  const r = await tellWorker({ type: "manual", on });
  if (!r.ok) throw new Error("The switch could not be changed.");
  localStorage.setItem(MANUAL, on ? "1" : "0");
  changed();
}
