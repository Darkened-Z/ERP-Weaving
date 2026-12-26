import { db, schema } from "@/db";
import { and, eq, sql } from "drizzle-orm";
import { TASK_PRIORITIES, TASK_STATUSES, WORK_OVER, ensureTaskTables, isTaskAdmin, loadTaskCategories, nextTaskNo, statusLabel, taskMoves } from "@/lib/tasks";
import { pushToUsers } from "@/lib/task-push";

/**
 * Task changes shared by the web pages and the phone app, so both write the
 * same history and send the same pushes.
 */

type Actor = { userId: number; fullName: string; roleName: string };

/** Who may tick the checklist: assignees, the creator and admins. Status changes follow `taskMoves`. */
export async function canActOnTask(taskId: number, actor: Actor) {
  if (isTaskAdmin(actor.roleName)) return true;
  const [t] = await db.select({ c: schema.tasks.creatorUserId }).from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t) return false;
  if (t.c === actor.userId) return true;
  const [a] = await db.select().from(schema.taskUsers).where(and(eq(schema.taskUsers.taskId, taskId), eq(schema.taskUsers.userId, actor.userId), eq(schema.taskUsers.role, "ASSIGNEE")));
  return !!a;
}

/** Everyone on a task: creator, assignees and (optionally) the loop. */
async function audience(taskId: number, withLoop: boolean) {
  const [t] = await db.select({ creator: schema.tasks.creatorUserId, taskNo: schema.tasks.taskNo, title: schema.tasks.title }).from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t) return null;
  const links = await db.select().from(schema.taskUsers).where(eq(schema.taskUsers.taskId, taskId));
  const users = [t.creator, ...links.filter((l) => withLoop || l.role === "ASSIGNEE").map((l) => l.userId)];
  return { ...t, users };
}

/** This person's part in a task and the status changes open to them now. */
export async function movesFor(taskId: number, actor: Actor) {
  const [t] = await db.select({ status: schema.tasks.status, creator: schema.tasks.creatorUserId, creatorStatus: schema.users.status, creatorName: schema.users.fullName })
    .from(schema.tasks).leftJoin(schema.users, eq(schema.users.id, schema.tasks.creatorUserId)).where(eq(schema.tasks.id, taskId));
  if (!t) return null;
  const assignees = (await db.select().from(schema.taskUsers).where(and(eq(schema.taskUsers.taskId, taskId), eq(schema.taskUsers.role, "ASSIGNEE")))).map((l) => l.userId);
  // A task nobody is on is its creator's own; a disabled creator's tasks fall to the admins.
  const worker = assignees.length ? assignees.includes(actor.userId) : t.creator === actor.userId;
  const giver = t.creator === actor.userId || (t.creatorStatus !== "A" && isTaskAdmin(actor.roleName));
  return { status: t.status, giver, giverName: t.creatorName ?? "", moves: taskMoves(t.status, { worker, giver }) };
}

/**
 * "ok" | "invalid" | "forbidden" | "same". When the person assigned marks a
 * task done it goes to its giver to check (REVIEW); it is DONE once the giver
 * approves. `doneAt` stays the day the work was reported, so a slow check never
 * makes the worker late.
 */
export async function setTaskStatus(taskId: number, actor: Actor, asked: string) {
  if (!TASK_STATUSES.some((x) => x.value === asked)) return "invalid";
  const cur = await movesFor(taskId, actor);
  if (!cur) return "invalid";
  if (cur.status === asked) return "same";
  if (!cur.moves.some((m) => m.to === asked)) return "forbidden";
  const to = asked === "DONE" && !cur.giver ? "REVIEW" : asked;
  const now = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx.update(schema.tasks).set({
      status: to, updatedAt: now,
      ...(cur.status === "REVIEW" && to === "DONE" ? {} : { doneAt: WORK_OVER.includes(to) ? now : null }),
    }).where(eq(schema.tasks.id, taskId));
    await tx.insert(schema.taskHistory).values({ taskId, actorUserId: actor.userId, action: "STATUS", fromValue: cur.status, toValue: to, createdAt: now });
  });
  const a = await audience(taskId, false);
  if (a) {
    const others = (to === "REVIEW" ? [a.creator] : a.users).filter((u) => u !== actor.userId);
    const what = to === "REVIEW" ? "ready to check" : cur.status === "REVIEW" && to === "DONE" ? "approved" : cur.status === "REVIEW" && cur.giver ? "sent back" : statusLabel(to);
    pushToUsers(others, { title: `${a.taskNo} · ${what}`, body: `${actor.fullName}: ${a.title}`, taskId });
  }
  return "ok";
}

/** Finished work waiting for this person's check, newest first. */
export async function tasksToCheck(who: { userId: number; roleName: string }) {
  await ensureTaskTables();
  return db.all<{ id: number; taskNo: string; title: string; by: string; sentAt: string }>(sql`
    SELECT t.id, t.task_no taskNo, t.title, COALESCE(t.done_at, t.updated_at) sentAt,
      COALESCE((SELECT u.full_name FROM task_history h JOIN users u ON u.id = h.actor_user_id
        WHERE h.task_id = t.id AND h.action = 'STATUS' AND h.to_value = 'REVIEW' ORDER BY h.id DESC LIMIT 1), '') "by"
    FROM tasks t LEFT JOIN users c ON c.id = t.creator_user_id
    WHERE t.status = 'REVIEW' AND (t.creator_user_id = ${who.userId} OR (${isTaskAdmin(who.roleName) ? 1 : 0} = 1 AND COALESCE(c.status, '') <> 'A'))
    ORDER BY sentAt DESC LIMIT 50`);
}

export async function toggleChecklistItem(taskId: number, actor: Actor, itemId: number) {
  if (!(await canActOnTask(taskId, actor))) return "forbidden";
  const [it] = await db.select().from(schema.taskChecklist).where(and(eq(schema.taskChecklist.id, itemId), eq(schema.taskChecklist.taskId, taskId)));
  if (!it) return "invalid";
  const now = new Date().toISOString();
  await db.update(schema.taskChecklist).set(it.done ? { done: 0, doneBy: null, doneAt: null } : { done: 1, doneBy: actor.userId, doneAt: now }).where(eq(schema.taskChecklist.id, itemId));
  await db.insert(schema.taskHistory).values({ taskId, actorUserId: actor.userId, action: it.done ? "UNCHECKED" : "CHECKED", toValue: it.text, createdAt: now });
  return "ok";
}

export async function addTaskComment(taskId: number, actor: Actor, body: string) {
  const text = body.trim().slice(0, 4000);
  if (!text) return "invalid";
  await db.insert(schema.taskComments).values({ taskId, authorUserId: actor.userId, body: text, createdAt: new Date().toISOString() });
  const a = await audience(taskId, true);
  if (a) pushToUsers(a.users.filter((u) => u !== actor.userId), { title: `${a.taskNo} · comment`, body: `${actor.fullName}: ${text.slice(0, 140)}`, taskId });
  return "ok";
}

const isIso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * A plain task (no repeats, photos or voice), assigned by an admin. Shared by
 * the phone app and Muse so both validate and record a new task the same way.
 */
export async function createTask(actor: Actor, b: Record<string, unknown> | null): Promise<{ id: number } | { error: string; status: number }> {
  if (!isTaskAdmin(actor.roleName)) return { error: "Only an admin can assign tasks", status: 403 };
  const title = String(b?.title ?? "").trim().slice(0, 300);
  if (!title) return { error: "Title is required", status: 400 };

  const active = new Set((await db.select({ id: schema.users.id, status: schema.users.status, role: schema.users.roleName }).from(schema.users))
    .filter((u) => u.status === "A" && u.role !== "superadmin").map((u) => u.id));
  const ids = (v: unknown) => Array.from(new Set((Array.isArray(v) ? v : []).map(Number))).filter((n) => active.has(n));
  const assignees = ids(b?.assignees);
  if (!assignees.length) return { error: "Pick at least one user", status: 400 };
  const loop = ids(b?.loop).filter((n) => !assignees.includes(n));
  const checklist = (Array.isArray(b?.checklist) ? b.checklist : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
  const startDate = isIso(b?.startDate) ? b.startDate : null;
  const startTime = typeof b?.startTime === "string" && /^\d{2}:\d{2}$/.test(b.startTime) ? b.startTime : null;
  const remindBefore = Number(b?.remindMinutesBefore);
  const now = new Date().toISOString();

  const cats = await loadTaskCategories();
  const taskId = await db.transaction(async (tx) => {
    const [row] = await tx.insert(schema.tasks).values({
      taskNo: await nextTaskNo(tx),
      title,
      description: String(b?.description ?? "").trim().slice(0, 4000) || null,
      category: cats.some((c) => !c.hidden && c.value === b?.category) ? String(b!.category) : "GENERAL",
      priority: TASK_PRIORITIES.some((p) => p.value === b?.priority) ? String(b!.priority) : "NORMAL",
      status: "OPEN", creatorUserId: actor.userId, startDate, startTime, createdAt: now, updatedAt: now,
    }).returning({ id: schema.tasks.id });
    await tx.insert(schema.taskUsers).values([
      ...assignees.map((userId) => ({ taskId: row.id, userId, role: "ASSIGNEE" })),
      ...loop.map((userId) => ({ taskId: row.id, userId, role: "LOOP" })),
    ]);
    if (checklist.length) await tx.insert(schema.taskChecklist).values(checklist.map((text, i) => ({ taskId: row.id, srno: i + 1, text })));
    if (startDate && b?.remindMinutesBefore != null && Number.isFinite(remindBefore) && remindBefore >= 0 && remindBefore <= 7 * 1440) {
      await tx.insert(schema.taskReminders).values({ taskId: row.id, channel: "APP", amount: Math.floor(remindBefore), unit: "minutes", timing: "BEFORE" });
    }
    await tx.insert(schema.taskHistory).values({ taskId: row.id, actorUserId: actor.userId, action: "CREATED", toValue: "OPEN", createdAt: now });
    return row.id;
  });
  await announceNewTask(taskId, actor);
  return { id: taskId };
}

/** Tell the people on a new task. */
export async function announceNewTask(taskId: number, actor: Actor) {
  const a = await audience(taskId, true);
  if (a) pushToUsers(a.users.filter((u) => u !== actor.userId), { title: `New task ${a.taskNo}`, body: `${a.title} — from ${actor.fullName}`, taskId });
}
