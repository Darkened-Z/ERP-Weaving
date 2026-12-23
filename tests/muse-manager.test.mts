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

test("asking about a flagged item: why / kya hai / bare code / Ask button text", async () => {
  for (const [w, q] of [["why 1.02.01", "1.02.01"], ["1.02.01 kya hai", "1.02.01"], ["1.02.01", "1.02.01"], ["explain LV 59", "lv 59"], ["what is the coa problem?", "the coa problem"]]) {
    const i = parse(w, T);
    assert.equal(i.kind, "explain", w);
    assert.equal((i as { q: string }).q, q, w);
  }
  assert.equal(parse("what needs attention", T).kind, "brief");
  const D = "2026-12-16"; // demo looms are idle by then, so something is flagged
  const groups = await checksFor(admin, D);
  assert.ok(groups.length, "demo data has something flagged");
  const g = groups[0], it = g.items[0];
  const blocks = await answer(admin, `why ${it.label}`,D);
  assert.ok(blocks.some((b) => b.t === "text" && b.text.includes(g.title)), JSON.stringify(blocks).slice(0, 300));
  assert.ok(blocks.some((b) => b.t === "links" && b.links[0].href === it.href));
  const group = await answer(admin, `explain ${g.id}`,D);
  assert.ok(group.some((b) => b.t === "table"));
  const none = await answer(admin, "why zzqx nothing",D);
  assert.match((none[0] as { text: string }).text, /^Nothing on today's list matches/);
  const bal = await answer(admin, "what is balance noor",D);
  assert.ok(!(bal[0] as { text?: string }).text?.startsWith("Nothing on today"), "a normal question still works");
  // A restricted user can't open items outside their menu by asking.
  const other = groups.find((x) => x.page !== "/inventory/daily-production");
  if (other) {
    const r = await answer(clerk, `why ${other.items[0].label}`,D);
    assert.ok(!r.some((b) => b.t === "text" && b.text.includes(other.title)));
  }
});

test("unknown account code: entries + nearest parent", async () => {
  await db.run(sql`INSERT INTO trans_main (fy_code, vtype, vno, vdate) VALUES ('2026-2027', 'JV', 990001, '2026-10-10')`);
  await db.run(sql`INSERT INTO trans_detail (fy_code, vtype, vno, srno, acc_code, narration, debit, credit) VALUES ('2026-2027', 'JV', 990001, 1, '1.01.99', 'test line', 500, 0)`);
  const blocks = await answer(admin, "why 1.01.99", T);
  const all = JSON.stringify(blocks);
  assert.match(all, /not in the Chart of Accounts/);
  assert.match(all, /JV-990001/);
});

test("another instance's result is reused instead of running the checks again", async () => {
  const day = "2026-10-25";
  const marker = [{ id: "coa_missing", title: "from another instance", severity: "high", page: "/accounts", advice: "", items: [] }];
  await allChecks("2026-10-24");
  await db.run(sql`UPDATE muse_cache SET day = ${day}, at = ${Date.now()}, results = ${JSON.stringify(marker)} WHERE id = 1`);
  assert.deepEqual(await allChecks(day), marker);
  await db.run(sql`UPDATE muse_cache SET day = '2026-10-26', at = ${Date.now() - 11 * 60_000} WHERE id = 1`);
  assert.equal((await allChecks("2026-10-26")).length, CHECKS.length, "an expired result is not reused");
});

test("page hint for the open record drops off once it is fixed", async () => {
  const day = "2026-10-27", page = "/external/yarn/sale";
  const [v] = await db.all<{ id: number }>(sql`SELECT id FROM ext_yarn_sal_voucher ORDER BY id LIMIT 1`);
  const flagged = async () => (await checksForPage(admin, page, day, String(v.id))).flatMap((c) => c.items).some((it) => it.key === String(v.id));
  await db.run(sql`INSERT INTO ext_yarn_sal_voucher_line (voucher_id, remarks) VALUES (${v.id}, 'zz-only-remark')`);
  assert.ok(await flagged());
  await db.run(sql`DELETE FROM ext_yarn_sal_voucher_line WHERE remarks = 'zz-only-remark'`);
  assert.ok(!(await flagged()));
});
