import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { and, eq } from "drizzle-orm";

const database = join(mkdtempSync(join(tmpdir(), "weaving-offline-")), "test.db");
copyFileSync("demo/demo.db", database);
Object.assign(process.env, { NODE_ENV: "test", TURSO_DATABASE_URL: "", TURSO_AUTH_TOKEN: "", DEMO_DB: "", LOCAL_DB_PATH: database });
const { db, schema } = await import("../src/db/index");
const { OFFLINE_TYPES, readEntry } = await import("../src/lib/offline-entry");
const { discardOfflineEntry, ensureOfflineEntries, offlineDetails, offlineRow, offlineRows, receiveOfflineEntry } = await import("../src/lib/offline-vouchers");
const { mergeImages } = await import("../src/lib/attachments");
const { canAccess } = await import("../src/lib/nav");
type Entry = import("../src/lib/offline-entry").OfflineEntry;
type Session = import("../src/lib/session-token").Session;

await ensureOfflineEntries();
const level5 = (await db.select({ code: schema.chartOfAccounts.code }).from(schema.chartOfAccounts).where(eq(schema.chartOfAccounts.level, 5))).map((r) => r.code);
const [contra, a, b] = level5;
const admin: Session = { userId: 1, login: "t", fullName: "Test Admin", roleName: "ADMIN" };
let serial = 0;
const entry = (over: Partial<Entry> = {}): Entry => ({
  uid: randomUUID(), userId: 1, vtype: "CP", vdate: "2026-09-10", enteredAt: "2026-09-10T20:30:00.000Z", contraAcc: contra, trnType: "CASH", narration: null,
  lines: [{ accCode: a, narration: "first", chqNo: null, chqDate: null, amount: 1000 + ++serial }], ...over,
});
const ledger = (vtype: string, vno: number) => db.select().from(schema.transDetail).where(and(eq(schema.transDetail.fyCode, "2026"), eq(schema.transDetail.vtype, vtype), eq(schema.transDetail.vno, vno))).orderBy(schema.transDetail.srno);
const countMain = async () => (await db.select({ id: schema.transMain.id }).from(schema.transMain)).length;

function pageRows(type: string, e: Entry, vno: number) {
  const file = `src/app/finance/${type.toLowerCase()}/page.tsx`;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let hit = "";
  const visit = (n: ts.Node) => {
    if (!hit && ts.isVariableDeclaration(n) && n.name.getText() === "buildDetails") hit = n.initializer!.getText();
    ts.forEachChild(n, visit);
  };
  visit(source);
  assert.ok(hit, file);
  const lines = e.lines.map((l) => ({ ...l, narr: l.narration, ccCode: null, yarn: null, yarnCount: null, img: null }));
  const deps = {
    rows: lines, postable: lines, cashCode: e.contraAcc, bankAcc: e.contraAcc, VTYPE: type, splitting: "N", mergeImages,
    IS_RECEIPT: /const IS_RECEIPT = true/.test(source.text), CONTRA_BASE: Number(/const CONTRA_BASE = (\d+)/.exec(source.text)?.[1]),
    total: lines.reduce((s, l) => s + l.amount, 0),
  };
  const js = ts.transpileModule(`const f = ${hit};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const build = new Function(...Object.keys(deps), `${js}\nreturn f;`)(...Object.values(deps));
  return type === "CR" || type === "CP" ? build(vno, "2026") : build("2026", vno);
}

await test("an offline voucher writes the same ledger rows as its own page", async () => {
  for (const vtype of OFFLINE_TYPES) {
    const e = entry({ vtype, lines: [
      { accCode: a, narration: "with cheque", chqNo: `T-${vtype}`, chqDate: "2026-09-12", amount: 1500.5 },
      { accCode: b, narration: null, chqNo: null, chqDate: null, amount: 250 },
      { accCode: b, narration: null, chqNo: `U-${vtype}`, chqDate: null, amount: 10.01 },
    ] });
    assert.deepEqual(offlineDetails(e, "2026", 7), pageRows(vtype, e, 7), vtype);

    const r = await receiveOfflineEntry(admin, e);
    assert.equal(r.status, "POSTED", `${vtype} ${r.reason}`);
    const rows = await ledger(vtype, r.vno!);
    assert.equal(rows.length, 6);
    assert.equal(rows.reduce((s, x) => s + Math.round((x.debit - x.credit) * 100), 0), 0);
    const [main] = await db.select().from(schema.transMain).where(eq(schema.transMain.id, r.mainId!));
    assert.equal(main.vtime, "01:30");
    assert.equal(main.balanceAmount, 1760.51);
    assert.equal(main.utCode, 1);
  }
});

await test("sending the same entry again never posts it twice", async () => {
  const e = entry();
  const first = await receiveOfflineEntry(admin, e);
  const before = await countMain();
  assert.deepEqual(await receiveOfflineEntry(admin, e), first);
  const changed = { ...e, lines: [{ ...e.lines[0], amount: 9 }] };
  assert.deepEqual(await receiveOfflineEntry(admin, changed), first);
  assert.equal(await countMain(), before);

  const twin = entry();
  const both = await Promise.all([receiveOfflineEntry(admin, twin), receiveOfflineEntry(admin, twin), receiveOfflineEntry(admin, twin)]);
  assert.deepEqual(new Set(both.map((r) => r.mainId)).size, 1);
  assert.equal(await countMain(), before + 1);
});

await test("PCs syncing together each get their own number", async () => {
  const before = await countMain();
  const all = await Promise.all(Array.from({ length: 6 }, () => receiveOfflineEntry(admin, entry({ vtype: "CR" }))));
  assert.ok(all.every((r) => r.status === "POSTED"));
  assert.equal(new Set(all.map((r) => r.vno)).size, 6);
  assert.equal(await countMain(), before + 6);
});

await test("what cannot be posted waits for review and touches no books", async () => {
  await db.insert(schema.periodLocks).values({ fyCode: "2026", module: "FINANCE", lockedThrough: "2026-07-31", lockedAt: "2026-08-01" });
  const cheque = entry({ vtype: "BP", lines: [{ accCode: a, narration: null, chqNo: "DUP-1", chqDate: null, amount: 77 }] });
  const taken = await receiveOfflineEntry(admin, cheque);
  const before = await countMain();
  const limited: Session = { ...admin, roleName: "ACCOUNTANT", allowedModules: ["fin-cr"] };
  const cases: [Entry, RegExp, Session?][] = [
    [entry({ vdate: "2026-07-15" }), /locked through 2026-07-31/],
    [entry({ contraAcc: "9.99.99" }), /no longer in the Chart of Accounts: 9\.99\.99/],
    [entry({ vdate: "2099-01-01" }), /future/],
    [entry({ vtype: "BP", lines: [{ accCode: a, narration: null, chqNo: "DUP-1", chqDate: null, amount: 88 }] }), new RegExp(`already used for this party in BP-${taken.vno}`)],
    [entry(), /does not have access to Cash Payment/, limited],
  ];
  for (const [e, reason, who] of cases) {
    const r = await receiveOfflineEntry(who ?? admin, e);
    assert.equal(r.status, "REVIEW");
    assert.match(r.reason!, reason);
    assert.equal(r.vno, null);
  }
  assert.equal(await countMain(), before);
  assert.equal((await offlineRows()).review.length, cases.length);

  const fixed = { ...cases[0][0], vdate: "2026-08-01" };
  assert.equal((await receiveOfflineEntry(admin, fixed)).status, "REVIEW");
  const posted = await receiveOfflineEntry(admin, fixed, { force: false });
  assert.equal(posted.status, "POSTED");
  const row = (await offlineRow(fixed.uid))!;
  assert.equal(row.resolved_by, "Test Admin");
  assert.equal(JSON.parse(row.original).vdate, "2026-07-15");
  assert.equal(await countMain(), before + 1);

  assert.equal((await receiveOfflineEntry(admin, cases[1][0], { force: true })).status, "REVIEW");
  assert.equal(await discardOfflineEntry(cases[1][0].uid, "Test Admin"), true);
  assert.equal((await receiveOfflineEntry(admin, cases[1][0])).status, "DISCARDED");
  assert.equal(await discardOfflineEntry(fixed.uid, "Test Admin"), false);
});

await test("a voucher that looks already entered is held until someone confirms it", async () => {
  const e = entry();
  const first = await receiveOfflineEntry(admin, e);
  const again = { ...e, uid: randomUUID() };
  const held = await receiveOfflineEntry(admin, again);
  assert.equal(held.status, "REVIEW");
  assert.match(held.reason!, new RegExp(`CP-${first.vno} has the same date, account and amount`));
  assert.equal((await receiveOfflineEntry(admin, again, { force: false })).status, "REVIEW");
  assert.equal((await receiveOfflineEntry(admin, again, { force: true })).status, "POSTED");
});

await test("entries are checked before anything is saved", () => {
  const good = entry();
  assert.ok("entry" in readEntry(good));
  for (const bad of [
    { uid: "x" }, { userId: "1" }, { vtype: "JV" }, { vdate: "2026-02-31" }, { contraAcc: " " }, { lines: [] }, { lines: [null] },
    { lines: [{ ...good.lines[0], amount: 0 }] }, { lines: [{ ...good.lines[0], amount: "5" }] }, { lines: [{ ...good.lines[0], accCode: "" }] },
    { lines: Array(41).fill(good.lines[0]) },
  ]) assert.ok("error" in readEntry({ ...good, ...bad }), JSON.stringify(bad).slice(0, 80));
  assert.ok("error" in readEntry(null));
});

await test("only users with a cash or bank voucher module reach the offline screen", () => {
  const user = (...allowedModules: string[]) => ({ roleName: "STORE", allowedModules });
  for (const path of ["/offline", "/api/offline/data", "/api/offline/sync"]) {
    assert.equal(canAccess(user("fin-bp"), path), true);
    assert.equal(canAccess(user("production"), path), false);
  }
  assert.equal(canAccess(user("fin-bp"), "/finance/offline"), false);
  assert.equal(canAccess(user("fin-offline"), "/finance/offline"), true);
});
