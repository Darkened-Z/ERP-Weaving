import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

const database = join(mkdtempSync(join(tmpdir(), "weaving-approval-")), "test.db");
copyFileSync("demo/demo.db", database);
Object.assign(process.env, { NODE_ENV: "test", TURSO_DATABASE_URL: "", TURSO_AUTH_TOKEN: "", DEMO_DB: "", LOCAL_DB_PATH: database });
const { db, schema } = await import("../src/db/index");
const { ensureTaskTables, isOverdue } = await import("../src/lib/tasks");
const { movesFor, setTaskStatus, tasksToCheck } = await import("../src/lib/task-actions");
process.env.DEMO_DB = "1"; // no phone pushes
await ensureTaskTables();

const user = async (login: string, roleName: string) => {
  const [u] = await db.insert(schema.users).values({ login, password: "x", fullName: login, roleName }).returning({ id: schema.users.id });
  return { userId: u.id, fullName: login, roleName };
};
const giver = await user("t-giver", "ACCOUNTANT");
const worker = await user("t-worker", "ADMIN");
const admin = await user("t-admin", "ADMIN");
let n = 0;
async function task(by: { userId: number }, to: { userId: number }[]) {
  const now = "2026-01-01T00:00:00.000Z";
  const [t] = await db.insert(schema.tasks).values({ taskNo: `T-${++n}`, title: "t", creatorUserId: by.userId, startDate: "2026-01-01", createdAt: now, updatedAt: now }).returning({ id: schema.tasks.id });
  if (to.length) await db.insert(schema.taskUsers).values(to.map((u) => ({ taskId: t.id, userId: u.userId, role: "ASSIGNEE" })));
  return t.id;
}
const row = async (id: number) => (await db.select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0];

test("only the person assigned reports work done, and only the giver approves it", async () => {
  const id = await task(giver, [worker]);
  for (const who of [giver, admin]) {
    assert.equal(await setTaskStatus(id, who, "DONE"), "forbidden");
    assert.deepEqual((await movesFor(id, who))!.moves, []);
  }
  assert.equal(await setTaskStatus(id, worker, "DONE"), "ok");
  const sent = await row(id);
  assert.equal(sent.status, "REVIEW");
  assert.equal(isOverdue(sent), false);
  assert.deepEqual((await tasksToCheck(giver)).map((t) => [t.id, t.by]), [[id, "t-worker"]]);
  assert.deepEqual(await tasksToCheck(admin), []);
  for (const who of [worker, admin]) assert.equal(await setTaskStatus(id, who, "DONE"), "forbidden");

  assert.equal(await setTaskStatus(id, giver, "IN_PROGRESS"), "ok");
  assert.equal((await row(id)).doneAt, null);
  assert.equal(await setTaskStatus(id, worker, "DONE"), "ok");
  const { doneAt } = await row(id);
  assert.equal(await setTaskStatus(id, giver, "DONE"), "ok");
  const done = await row(id);
  assert.equal(done.status, "DONE");
  assert.equal(done.doneAt, doneAt);
  assert.deepEqual(await tasksToCheck(giver), []);
});

test("own tasks finish at once and a disabled giver's checks go to admins", async () => {
  const own = await task(giver, [giver]);
  assert.equal(await setTaskStatus(own, giver, "DONE"), "ok");
  assert.equal((await row(own)).status, "DONE");
  const nobody = await task(giver, []);
  assert.equal(await setTaskStatus(nobody, giver, "DONE"), "ok");
  assert.equal((await row(nobody)).status, "DONE");

  const id = await task(giver, [worker]);
  await setTaskStatus(id, worker, "DONE");
  await db.update(schema.users).set({ status: "D" }).where(eq(schema.users.id, giver.userId));
  assert.deepEqual((await tasksToCheck(admin)).map((t) => t.id), [id]);
  assert.equal(await setTaskStatus(id, admin, "DONE"), "ok");
});
