import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Muse reads a disposable copy of the fabricated demo database — never live data.
const directory = mkdtempSync(join(tmpdir(), "weaving-muse-"));
const database = join(directory, "test.db");
copyFileSync("demo/demo.db", database);
Object.assign(process.env, { NODE_ENV: "test" });
process.env.TURSO_DATABASE_URL = "";
process.env.TURSO_AUTH_TOKEN = "";
process.env.DEMO_DB = "";
process.env.LOCAL_DB_PATH = database;
const { answer, searchMenu } = await import("../src/lib/muse/answer");
const { db, schema } = await import("../src/db/index");
const { ensureTaskTables } = await import("../src/lib/tasks");

const T = "2026-10-20";
const admin = { userId: 1, login: "demo", fullName: "Demo Admin", roleName: "ADMIN" };
// A production clerk: daily production and their own tasks only.
const clerk = { userId: 2, login: "clerk", fullName: "Clerk", roleName: "PRODUCTION", allowedModules: ["muse", "production", "my-tasks"] };

const kinds = (b: { t: string }[]) => b.map((x) => x.t);
const flat = (b: unknown) => JSON.stringify(b);

test("balance finds the party and shows Dr/Cr", async () => {
  const b = await answer(admin, "balance noor", T);
  assert.equal(b[0].t, "table");
  assert.match(flat(b), /NOOR CONVERSION/);
  assert.match(flat(b), /\/ledger\?account=1\.01\.01\.01\.0002/);
});

test("ambiguous ledger asks which account, with ready-made follow-ups", async () => {
  const b = await answer(admin, "ledger yarn", T);
  const choice = b.find((x) => x.t === "choices") as { items: { ask: string }[] } | undefined;
  assert.ok(choice, flat(b));
  assert.match(choice.items[0].ask, /^ledger \d/);
  const again = await answer(admin, choice.items[0].ask, T);
  assert.ok(kinds(again).includes("links"));
});

test("yarn stock and production read the demo data", async () => {
  const y = await answer(admin, "yarn stock", T);
  assert.equal(y[0].t, "table");
  const p = await answer(admin, "production 2026-10-01 to 2026-10-20", T);
  assert.match((p[0] as { text: string }).text, /thans/);
});

test("a voucher by number", async () => {
  const b = await answer(admin, "CR 1", T);
  assert.match(flat(b), /CR-1/);
  assert.match(flat(b), /\/finance\/cr\?id=\d+/);
});

test("restricted users only get what their menu allows", async () => {
  assert.match(flat(await answer(clerk, "balance noor", T)), /don't have access/);
  assert.match(flat(await answer(clerk, "CR 1", T)), /don't have access/);
  assert.match(flat(await answer(clerk, "pay 500 to noor", T)), /don't have access/);
  assert.equal((await answer(clerk, "production yesterday", T))[0].t, "text");
  assert.ok(searchMenu(clerk, "trial balance").every((i) => i.key !== "trial-balance"));
  assert.ok(searchMenu(admin, "trial balance").some((i) => i.key === "trial-balance"));
});

test("tasks: only admins get a create card; nothing is written by asking", async () => {
  await ensureTaskTables();
  const before = (await db.select().from(schema.tasks)).length;
  const card = await answer(admin, "assign demo admin: check loom 7 tomorrow urgent", T);
  assert.deepEqual(card, [{ t: "task_create", title: "check loom 7", date: "2026-10-21", priority: "URGENT", assignees: [{ id: 1, name: "Demo Admin" }] }]);
  assert.match(flat(await answer(clerk, "assign demo admin: check loom 7", T)), /Only an admin/);
  assert.match(flat(await answer(admin, "assign nobody: x", T)), /No user called/);
  assert.equal((await db.select().from(schema.tasks)).length, before);
});

test("drafts are never saved", async () => {
  const count = async () => (await db.select().from(schema.transMain)).length;
  const before = await count();
  const b = await answer(admin, "pay 5000 to noor for freight", T);
  assert.equal(b[0].t, "draft");
  assert.equal(await count(), before);
});

test("unknown text falls back to the menu or help", async () => {
  assert.match(flat(await answer(admin, "open cash book", T)), /cash-book/);
  assert.match(flat(await answer(admin, "zzqq", T)), /help/);
});

test("typos: misspelt names get 'did you mean' buttons, pages still win", async () => {
  const nur = await answer(admin, "nur ka baqaya", T);
  const c = nur.find((x) => x.t === "choices") as { items: { ask: string }[] } | undefined;
  assert.ok(c, flat(nur));
  assert.equal(c.items[0].ask, "balance 1.01.01.01.0002");
  assert.match(flat(await answer(admin, "balnce noor", T)), /Reading “balnce” as “balance”.*NOOR CONVERSION/);
  assert.match(flat(await answer(admin, "trial blance", T)), /trial-balance|Trial Balance/);
  assert.match(flat(await answer(admin, "noor", T)), /NOOR CONVERSION/);
  assert.match(flat(await answer(admin, "assign demo admn: check loom 5", T)), /Did you mean.*assign Demo Admin: check loom 5/);
  assert.match(flat(await answer(clerk, "balnce noor", T)), /don't have access/);
});
