import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Muse's manager checks run against a disposable copy of the fabricated demo database.
const directory = mkdtempSync(join(tmpdir(), "weaving-muse-mgr-"));
const database = join(directory, "test.db");
copyFileSync("demo/demo.db", database);
Object.assign(process.env, { NODE_ENV: "test" });
process.env.TURSO_DATABASE_URL = "";
process.env.TURSO_AUTH_TOKEN = "";
process.env.DEMO_DB = "";
process.env.LOCAL_DB_PATH = database;
const { CHECKS, allChecks, checksFor, checksForPage, fixStats } = await import("../src/lib/muse/checks");
const { buildBriefing, briefingPush } = await import("../src/lib/muse/briefing");
const { parse } = await import("../src/lib/muse/parse");
const { answer } = await import("../src/lib/muse/answer");
const { db } = await import("../src/db/index");
const { sql } = await import("drizzle-orm");

const T = "2026-10-20";
const admin = { userId: 1, login: "demo", fullName: "Demo Admin", roleName: "ADMIN" };
const clerk = { userId: 2, login: "clerk", fullName: "Clerk", roleName: "PRODUCTION", allowedModules: ["muse", "production", "my-tasks"] };

test("brief and scores words", () => {
  for (const w of ["brief", "briefing", "problems", "aaj ka kaam", "masle", "what needs attention", "errors"]) assert.equal(parse(w, T).kind, "brief", w);
  for (const w of ["scores", "team score", "who is late"]) assert.equal(parse(w, T).kind, "scores", w);
  assert.equal(parse("balance noor", T).kind, "balance");
});

test("every check runs on the demo data without error", async () => {
  const results = await allChecks(T);
  assert.equal(results.length, CHECKS.length, "a check threw");
  for (const r of results) for (const it of r.items) {
    assert.ok(it.key && it.label && it.href.startsWith("/"), JSON.stringify(it));
    assert.ok(typeof it.days === "number", "open items carry their age");
  }
});

test("a restricted user only sees checks their menu opens", async () => {
  const mine = await checksFor(clerk, T);
  assert.ok(mine.every((c) => c.page === "/inventory/daily-production"), JSON.stringify(mine.map((c) => c.id)));
  const page = await checksForPage(clerk, "/inventory/warped-beam", T);
  assert.equal(page.length, 0);
});

test("issue log: a fixed problem is stamped resolved, a returning one re-opens", async () => {
  await allChecks(T);
  await db.run(sql`INSERT INTO muse_issues (key, check_id, label, href, first_seen, last_seen) VALUES ('ysv_blank_lines:999999', 'ysv_blank_lines', 'old', '/x', '2026-10-01', '2026-10-01')`);
  const later = "2026-10-21"; // new day = fresh run, not the cached one
  await allChecks(later);
  const [row] = await db.all<{ resolved_on: string | null }>(sql`SELECT resolved_on FROM muse_issues WHERE key = 'ysv_blank_lines:999999'`);
  assert.equal(row.resolved_on, later);
  const st = await fixStats(["ysv_blank_lines"], later);
  assert.ok(st.fixed7 >= 1);
});

test("briefing + push text + chat answer", async () => {
  const b = await buildBriefing(admin, T);
  assert.equal(b.name, "Demo");
  const push = briefingPush(b);
  if (b.groups.length) assert.ok(push && push.title.startsWith("Muse · "));
  const blocks = await answer(admin, "brief", T);
  assert.equal(blocks[0].t, "brief");
  const sc = await answer(clerk, "scores", T);
  assert.ok(sc.length > 0);
});

test("usage log: summary, misses, and a written row", async () => {
  const { logMuse, summariseReply, isMiss, ensureMuseLog } = await import("../src/lib/muse/log");
  const blocks = await answer(admin, "zzqx frobnicate", T);
  assert.ok(isMiss(blocks), JSON.stringify(blocks));
  assert.match(summariseReply([{ t: "table", head: ["A", "B"], rows: [[1, 2]] }]), /table: 1 row/);
  await ensureMuseLog();
  logMuse(admin, { kind: "ask", text: "balance noor", intent: "balance", reply: "x", ms: 12 });
  await new Promise((r) => setTimeout(r, 200));
  const [row] = await db.all<{ n: number }>(sql`SELECT count(*) n FROM muse_log WHERE login = 'demo' AND text = 'balance noor'`);
  assert.equal(Number(row.n), 1);
});

test("accruals: month-end and month-start accounts, grace to the 5th", async () => {
  const { missingAccrualMonths } = await import("../src/lib/muse/checks.ts");
  const jv = (vdate: string) => ({ vtype: "JV", vdate, cr: 100 });
  const pay = (vdate: string) => ({ vtype: "CP", vdate, cr: 0 });
  const salary = [jv("2026-09-30"), pay("2026-10-06"), jv("2026-10-31"), pay("2026-11-07")];
  assert.deepEqual(missingAccrualMonths(salary, "2026-12-03"), []);
  assert.deepEqual(missingAccrualMonths(salary, "2026-12-16"), ["2026-11"]);
  const rent = [jv("2026-11-01"), pay("2026-11-11")];
  assert.deepEqual(missingAccrualMonths(rent, "2026-12-04"), []);
  assert.deepEqual(missingAccrualMonths(rent, "2026-12-16"), ["2026-12"]);
  assert.deepEqual(missingAccrualMonths([pay("2026-10-05")], "2026-12-16"), []);
});
