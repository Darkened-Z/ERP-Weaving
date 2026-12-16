import { db } from "@/db";
import { sql } from "drizzle-orm";
import { after } from "next/server";
import type { MuseBlock } from "@/lib/muse/answer";

/**
 * Muse usage log (owner 2026-12-16): every message typed, how Muse read it,
 * what it answered, every task confirmed through it, each briefing it opened
 * by itself and each morning push. Admins read it at Settings → Muse Log.
 * Written after the response is sent, so logging never slows a reply.
 */

export type MuseLogKind = "ask" | "task" | "briefing_shown" | "push";
type Who = { userId: number; login: string; fullName: string };

let ready: Promise<void> | null = null;
export function ensureMuseLog(): Promise<void> {
  ready ??= db
    .run(sql`CREATE TABLE IF NOT EXISTS muse_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id INTEGER, login TEXT, user_name TEXT,
      kind TEXT NOT NULL, text TEXT, intent TEXT, reply TEXT, ok INTEGER NOT NULL DEFAULT 1, ms INTEGER, path TEXT)`)
    .then(() => db.run(sql`CREATE INDEX IF NOT EXISTS ix_muse_log_at ON muse_log(at)`))
    .then(() => undefined)
    .catch((e) => { ready = null; throw e; });
  return ready;
}

/** A readable one-paragraph summary of what Muse answered. */
export function summariseReply(blocks: MuseBlock[]): string {
  const parts = blocks.map((b) => {
    switch (b.t) {
      case "text": return b.text;
      case "table": return `[table: ${b.rows.length} row${b.rows.length === 1 ? "" : "s"} — ${b.head.join(", ")}]`;
      case "links": return `[links: ${b.links.map((l) => l.label).join(", ")}]`;
      case "choices": return `[did you mean: ${b.items.map((c) => c.label).join(", ")}]`;
      case "brief": return `[briefing: ${b.b.groups.map((g) => `${g.items.length} ${g.title.toLowerCase()}`).join("; ") || "all clear"}${b.b.tasks.overdue.length ? `; ${b.b.tasks.overdue.length} overdue tasks` : ""}]`;
      case "task_create": return `[task card to confirm: “${b.title}” → ${b.assignees.map((a) => a.name).join(", ")}]`;
      case "task_update": return `[task update to confirm: ${b.taskNo}${b.status ? ` → ${b.status}` : ""}${b.comment ? `, comment “${b.comment}”` : ""}]`;
      case "draft": return `[${b.vtype} draft: ${b.amount} ${b.vtype === "CP" ? "to" : "from"} ${b.accountName}]`;
    }
  });
  return parts.join(" ").slice(0, 2000);
}

/** Muse could not place the message (worth reading: what people expect it to know). */
export const isMiss = (blocks: MuseBlock[]) => blocks.length === 1 && blocks[0].t === "text" && /^I didn't understand|^No account (matches|is called)|^Nothing on today's list matches/.test(blocks[0].text);

export function logMuse(who: Who | null, e: { kind: MuseLogKind; text?: string | null; intent?: string | null; reply?: string | null; ok?: boolean; ms?: number | null; path?: string | null }) {
  const row = {
    at: new Date().toISOString(),
    userId: who?.userId ?? null, login: who?.login ?? null, name: who?.fullName ?? null,
    text: e.text?.slice(0, 500) ?? null, intent: e.intent ?? null, reply: e.reply?.slice(0, 2000) ?? null,
    ok: e.ok === false ? 0 : 1, ms: e.ms == null ? null : Math.round(e.ms), path: e.path?.slice(0, 200) ?? null,
  };
  const write = async () => {
    try {
      await ensureMuseLog();
      await db.run(sql`INSERT INTO muse_log (at, user_id, login, user_name, kind, text, intent, reply, ok, ms, path)
        VALUES (${row.at}, ${row.userId}, ${row.login}, ${row.name}, ${e.kind}, ${row.text}, ${row.intent}, ${row.reply}, ${row.ok}, ${row.ms}, ${row.path})`);
    } catch (err) {
      console.error("muse log failed", err);
    }
  };
  try { after(write); } catch { void write(); }
}
