import { timingSafeEqual } from "node:crypto";
import { db, schema } from "@/db";
import { eq, sql } from "drizzle-orm";
import { json } from "@/lib/mobile-api";
import { museAllowed } from "@/lib/muse/gate";
import { buildBriefing, briefingPush } from "@/lib/muse/briefing";
import { pushToUsers } from "@/lib/task-push";
import { logMuse } from "@/lib/muse/log";
import { ensureTaskTables } from "@/lib/tasks";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

function authorised(req: Request): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return secret.length >= 16 && got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Morning push (Vercel cron, 08:00 Karachi): every active user with a phone
 * and the Muse module gets their own briefing summary — only the problems
 * their menu can open, plus their overdue tasks. Nothing is sent when all clear.
 */
export async function GET(req: Request) {
  if (!authorised(req)) return json({ error: "Forbidden" }, 403);
  await ensureTaskTables();
  const withPhones = await db.all<{ user_id: number }>(sql`SELECT DISTINCT user_id FROM mobile_devices`);
  const ids = new Set(withPhones.map((r) => Number(r.user_id)));
  const users = (await db.select().from(schema.users).where(eq(schema.users.status, "A"))).filter((u) => ids.has(u.id));
  const day = today();
  let sent = 0;
  for (const u of users) {
    const who = {
      userId: u.id, login: u.login, fullName: u.fullName, roleName: u.roleName,
      allowedModules: u.allowedModules ? u.allowedModules.split(",").map((m) => m.trim()).filter(Boolean) : null,
    };
    if (!museAllowed(who)) continue;
    const msg = briefingPush(await buildBriefing(who, day));
    if (!msg) continue;
    pushToUsers([u.id], msg);
    logMuse(who, { kind: "push", text: msg.title, reply: msg.body });
    sent++;
  }
  return json({ ok: true, users: users.length, sent });
}
