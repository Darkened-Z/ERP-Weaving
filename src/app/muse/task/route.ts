import { NextResponse } from "next/server";
import { db, schema } from "@/db";
import { eq } from "drizzle-orm";
import { canAccess } from "@/lib/nav";
import { museRequest } from "@/lib/muse/gate";
import { ensureTaskTables, isTaskAdmin, statusLabel, visibleTaskIds } from "@/lib/tasks";
import { addTaskComment, createTask, setTaskStatus } from "@/lib/task-actions";
import { logMuse } from "@/lib/muse/log";
import type { Session } from "@/lib/session-token";

export const dynamic = "force-dynamic";

const reply = (ok: boolean, message: string, href?: string, status = 200) => NextResponse.json({ ok, message, href }, { status });
const what = (b: Record<string, unknown> | null) =>
  b?.action === "create" ? `create “${String(b.title ?? "")}”` : b?.action === "update" ? `update task #${String(b.taskId ?? "")}${b.status ? ` → ${String(b.status)}` : ""}${b.comment ? ` comment “${String(b.comment)}”` : ""}` : "unknown";

/**
 * The only writes Muse makes, and only after the user pressed Confirm on its
 * card. Nothing from the card is trusted: the shared task actions re-check the
 * user, the task and every value, exactly as the Tasks pages and phone app do.
 */
export async function POST(req: Request) {
  const s = await museRequest(req);
  if (s instanceof NextResponse) return s;
  if (!canAccess(s, "/tasks") && !canAccess(s, "/my-tasks")) return reply(false, "You don't have access to tasks.", undefined, 403);
  await ensureTaskTables();
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const res = await act(s, b);
  const j = (await res.clone().json().catch(() => ({}))) as { ok?: boolean; message?: string };
  logMuse(s, { kind: "task", text: what(b), intent: String(b?.action ?? ""), reply: j.message ?? "", ok: !!j.ok });
  return res;
}

async function act(s: Session, b: Record<string, unknown> | null): Promise<NextResponse> {

  if (b?.action === "create") {
    const r = await createTask(s, {
      title: b.title,
      startDate: b.date,
      priority: b.priority,
      assignees: b.assignees,
      description: "Assigned through Muse.",
    });
    if ("error" in r) return reply(false, r.error, undefined, r.status);
    const [t] = await db.select({ no: schema.tasks.taskNo }).from(schema.tasks).where(eq(schema.tasks.id, r.id));
    return reply(true, `${t?.no ?? "Task"} assigned.`, `/tasks/${r.id}`);
  }

  if (b?.action === "update") {
    const taskId = Number(b.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) return reply(false, "Unknown task.", undefined, 400);
    if (!isTaskAdmin(s.roleName) && !(await visibleTaskIds(s.userId)).has(taskId)) return reply(false, "You can't see that task.", undefined, 403);
    const done: string[] = [];
    if (typeof b.status === "string" && b.status) {
      const r = await setTaskStatus(taskId, s, b.status);
      if (r === "forbidden") return reply(false, "Only the person assigned can mark this task done, and only the person who assigned it can approve it.", undefined, 403);
      if (r === "invalid") return reply(false, "That status is not valid.", undefined, 400);
      const [now] = await db.select({ status: schema.tasks.status }).from(schema.tasks).where(eq(schema.tasks.id, taskId));
      done.push(r === "same" ? `already ${statusLabel(b.status)}` : now.status === "REVIEW" ? "sent to the person who assigned it to check" : `marked ${statusLabel(now.status)}`);
    }
    if (typeof b.comment === "string" && b.comment.trim()) {
      if ((await addTaskComment(taskId, s, b.comment)) !== "ok") return reply(false, "The comment was empty.", undefined, 400);
      done.push("comment added");
    }
    if (!done.length) return reply(false, "Nothing to change.", undefined, 400);
    return reply(true, done.join(", ") + ".", `/tasks/${taskId}`);
  }

  return reply(false, "Unknown action.", undefined, 400);
}
