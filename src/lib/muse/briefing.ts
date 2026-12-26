import { db } from "@/db";
import { sql } from "drizzle-orm";
import { canAccess } from "@/lib/nav";
import { ensureTaskTables, isTaskAdmin } from "@/lib/tasks";
import { checksFor, fixStats, type CheckResult, type FixStats, type Severity } from "@/lib/muse/checks";

/**
 * The daily briefing: what this user should look at today, built from the
 * checks their menu can open plus their own tasks. Same data on the Muse
 * panel, the dashboard card and the phone push.
 */

export type BriefTask = { id: number; no: string; title: string; date: string | null; who?: string };
export type Briefing = {
  name: string;
  greeting: string;
  groups: CheckResult[];
  counts: Record<Severity, number>;
  tasks: { overdue: BriefTask[]; today: BriefTask[]; teamOverdue: number | null; scope: "mine" | "mill" };
  stats: FixStats;
};

type Who = { userId: number; fullName: string; roleName: string; allowedModules?: string[] | null };

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

function greetingAt(now = new Date()): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Karachi" }).format(now));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

async function taskSide(who: Who, today: string): Promise<Briefing["tasks"]> {
  const empty: Briefing["tasks"] = { overdue: [], today: [], teamOverdue: null, scope: "mine" };
  if (!canAccess(who, "/tasks") && !canAccess(who, "/my-tasks")) return empty;
  await ensureTaskTables();
  const rows = await db.all<{ id: number; no: string; title: string; date: string | null }>(sql`
    SELECT DISTINCT t.id, t.task_no no, t.title, t.start_date date FROM tasks t JOIN task_users u ON u.task_id = t.id
    WHERE u.user_id = ${who.userId} AND u.role = 'ASSIGNEE' AND t.status NOT IN ('REVIEW','DONE','CLOSED') AND t.start_date IS NOT NULL AND t.start_date <= ${today}
    ORDER BY t.start_date, t.id LIMIT 60`);
  const out: Briefing["tasks"] = {
    overdue: rows.filter((r) => s(r.date) < today),
    today: rows.filter((r) => r.date === today),
    teamOverdue: null,
    scope: "mine",
  };
  if (isTaskAdmin(who.roleName)) {
    const [row] = await db.all<{ n: number }>(sql`SELECT count(*) n FROM tasks WHERE status NOT IN ('REVIEW','DONE','CLOSED') AND start_date IS NOT NULL AND start_date < ${today}`);
    out.teamOverdue = Number(row?.n ?? 0);
    out.scope = "mill";
  }
  return out;
}
const s = (v: unknown) => String(v ?? "");

export async function buildBriefing(who: Who, today: string): Promise<Briefing> {
  const groups = (await checksFor(who, today)).sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.items.length - a.items.length);
  const counts: Record<Severity, number> = { high: 0, medium: 0, low: 0 };
  for (const g of groups) counts[g.severity] += g.items.length;
  const [tasks, stats] = await Promise.all([
    taskSide(who, today).catch(() => ({ overdue: [], today: [], teamOverdue: null, scope: "mine" as const })),
    fixStats(groups.map((g) => g.id), today),
  ]);
  return { name: who.fullName.split(/\s+/)[0] || who.fullName, greeting: greetingAt(), groups, counts, tasks, stats };
}

/** Number shown on the Muse button: open problems plus the user's overdue tasks. */
export const briefingCount = (b: Briefing) => b.counts.high + b.counts.medium + b.counts.low + b.tasks.overdue.length;

/** One-paragraph summary for a phone push. */
export function briefingPush(b: Briefing): { title: string; body: string } | null {
  const total = briefingCount(b);
  if (!total) return null;
  const parts: string[] = [];
  for (const g of b.groups.slice(0, 3)) parts.push(`${g.items.length} ${g.title.toLowerCase()}`);
  if (b.tasks.overdue.length) parts.push(`${b.tasks.overdue.length} overdue task${b.tasks.overdue.length > 1 ? "s" : ""} of yours`);
  return { title: `Muse · ${total} thing${total > 1 ? "s" : ""} need attention`, body: parts.join(" · ").slice(0, 230) };
}
