import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { and, eq, inArray, sql } from "drizzle-orm";
import { num } from "../src/lib/form";

// Every mutation is against a disposable copy of the fabricated demo database.
const directory = mkdtempSync(join(tmpdir(), "weaving-integrity-"));
const database = join(directory, "test.db");
copyFileSync("demo/demo.db", database);
Object.assign(process.env, { NODE_ENV: "test" });
process.env.TURSO_DATABASE_URL = "";
process.env.TURSO_AUTH_TOKEN = "";
process.env.DEMO_DB = "";
process.env.LOCAL_DB_PATH = database;
const { db, schema } = await import("../src/db/index");
const { assertYarnPurchaseStock, PurchaseStockError } = await import("../src/lib/yarn-purchase-stock");
const { assertYarnSaleStock, YarnStockError } = await import("../src/lib/yarn-sale-stock");
const { assertLoomAvailable, LoomTakenError, recomputeBeamStatus, canKnotBeam, canNewlyKnotBeam, releaseOtherLooms } = await import("../src/lib/beam-cycle");
const { captureVoucher, recordVoucherChange } = await import("../src/lib/change-history");
const actor = { userId: 1, login: "regression", fullName: "Regression", roleName: "ADMIN" };
const { clearVoucher } = await import("../src/lib/gl-post");
const { activeSession } = await import("../src/lib/active-session");
const { createToken, SESSION_LONG_TTL } = await import("../src/lib/session-token");
const { proxy } = await import("../src/proxy");
const { NextRequest } = await import("next/server");
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type SaleLine = { batchNo: string | null; count: string | null; lbs: number; qty: number };

// Exercise the actual inline server-action transactions, without rendering a page
// or supplying real credentials. The source is parsed, never copied into the test.
function extract(file: string, predicate: (node: ts.Node) => boolean): string {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let hit: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (!hit && predicate(node)) hit = node;
    if (!hit) ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(hit, `Source expression not found in ${file}`);
  return hit.getText(source);
}
function transaction(file: string, marker: string): string {
  const source = extract(file, node => ts.isCallExpression(node) && node.expression.getText() === "db.transaction" && !!node.arguments[0]?.getText().includes(marker));
  const parsed = ts.createSourceFile("transaction.ts", source, ts.ScriptTarget.Latest, true);
  const statement = parsed.statements[0];
  assert.ok(ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression));
  return statement.expression.arguments[0].getText(parsed);
}
function compile<T>(expression: string, deps: Record<string, unknown>): T {
  const js = ts.transpileModule(`const selected = ${expression};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  return new Function(...Object.keys(deps), `${js}\nreturn selected;`)(...Object.values(deps)) as T;
}
class Redirect extends Error { constructor(readonly url: string) { super(url); } }
const redirect = (url: string): never => { throw new Redirect(url); };
const shared = { assertYarnPurchaseStock, PurchaseStockError, actor, captureVoucher, recordVoucherChange, db, schema, eq, and, inArray, sql, assertYarnSaleStock, clearVoucher, recomputeBeamStatus };
const saleCreate = transaction("src/app/external/yarn/sale/page.tsx", "const existingRows");
const saleEdit = transaction("src/app/external/yarn/sale/page.tsx", "assertYarnSaleStock(tx, validLines, id)");
let serial = 0;
async function purchase(count: string, lbs: number) {
  const name = `REG-PUR-${++serial}`;
  const [header] = await db.insert(schema.extYarnPurVoucher).values({ vNo: name, vDate: "2026-10-28" }).returning();
  const batch = `${name}/A`;
  await db.insert(schema.extYarnPurVoucherLine).values({ voucherId: header.id, batchNo: batch, count, qty: lbs / 100, lbs });
  return batch;
}
function saveSale(validLines: SaleLine[], id?: number, connection = db) {
  const fields = Object.fromEntries(["type", "loomType", "party", "broker", "term", "dueDate", "img", "cont", "pur", "bal", "stockBag", "stockCon", "stockLbs", "ratePv", "amtPv", "pl", "avgRate", "remarks", "pendingFinance"].map(k => [k, null]));
  const callback = compile<(tx: Tx) => Promise<number | void>>(id ? saleEdit : saleCreate, {
    ...shared, ...fields, type: "SAL", term: "CASH", validLines, id, vDate: "2026-10-28", posting: "N", nowIso: "2026-10-28T01:00:00Z", doGl: false,
    providedVNo: `REG-SALE-${++serial}`,
  });
  return connection.transaction(callback);
}
const line = (batchNo: string | null, count: string, lbs: number): SaleLine => ({ batchNo, count, lbs, qty: lbs / 100 });

const saleLineLoop = extract("src/app/external/yarn/sale/page.tsx", n => ts.isForStatement(n) && n.getText().includes("validLines.push"));
function parseSaleRows(qtys: string[], lbss: string[], rates: string[] = [], batches: string[] = [], counts: string[] = []) {
  const empty = Object.fromEntries(["contNos", "dots", "partyCounts", "blds", "packs", "brands", "doNos", "bags", "conss", "units", "dspParties", "rmks"].map(k => [k, []]));
  return compile<() => { qty: number | null; lbs: number; rate: number | null; amt: number | null; batchNo: string | null; count: string | null }[]>(`() => { const validLines = []; ${saleLineLoop}; return validLines; }`, {
    ...empty, qtys, lbss, rates, batchNos: batches, counts, rowCount: Math.max(qtys.length, lbss.length, rates.length, batches.length, counts.length), num, id: 1, redirect, round2: (n: number) => Math.round(n * 100) / 100,
  })();
}

await test("sale form saves fractional actual pounds and prices the actual weight", async () => {
  const batch = await purchase("REG-SALE-MANUAL-LBS", 100.75);
  const [parsed] = parseSaleRows(["1.00"], ["100.75"], ["375"], [batch], ["REG-SALE-MANUAL-LBS"]);
  assert.equal(parsed.qty, 1);
  assert.equal(parsed.lbs, 100.75);
  assert.equal(parsed.amt, 37781.25);
  const id = await saveSale([parsed as SaleLine]);
  const [saved] = await db.select().from(schema.extYarnSalVoucherLine).where(eq(schema.extYarnSalVoucherLine.voucherId, id as number));
  assert.equal(saved.qty, 1);
  assert.equal(saved.lbs, 100.75);
  assert.equal(saved.amt, 37781.25);
  assert.equal(parseSaleRows([String(saved.qty)], [String(saved.lbs)], [String(saved.rate)], [saved.batchNo!], [saved.count!])[0].lbs, 100.75);
  await assert.rejects(saveSale([line(batch, "REG-SALE-MANUAL-LBS", 1)]), YarnStockError);
});
await test("sale weight defaults only when blank and spare rows stay empty", () => {
  assert.equal(parseSaleRows(["1.25"], [""])[0].lbs, 125);
  assert.equal(parseSaleRows(["1"], ["0"])[0].lbs, 0);
  assert.equal(parseSaleRows([""], ["0.25"])[0].lbs, 0.25);
  assert.equal(parseSaleRows(["", ""], ["", "0"]).length, 0);
});
await test("sale rejects invalid or negative actual weight", () => {
  for (const weight of ["-0.25", "Infinity", "oops", "12bad"]) {
    assert.throws(() => parseSaleRows(["1"], [weight]), (e: unknown) => e instanceof Redirect && e.url.includes("invalid_lbs"));
  }
});

await test("yarn sale transactions", async t => {
  await t.test("two simultaneous saves cannot both consume the same stock", async () => {
    const batch = await purchase("REG-RACE", 100);
    const other = drizzle(createClient({ url: `file:${database}` }), { schema });
    const attempts = await Promise.allSettled([saveSale([line(batch, "REG-RACE", 80)]), saveSale([line(batch, "REG-RACE", 80)], undefined, other)]);
    assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1, attempts.map(r => r.status === "rejected" ? String(r.reason) : "saved").join("; "));
    const [sum] = await db.select({ lbs: sql<number>`sum(${schema.extYarnSalVoucherLine.lbs})` }).from(schema.extYarnSalVoucherLine).where(eq(schema.extYarnSalVoucherLine.batchNo, batch));
    assert.equal(sum.lbs, 80);
    // Whether the other local SQLite writer waited or got SQLITE_BUSY, retry
    // must recheck committed stock rather than reuse a pre-transaction result.
    await assert.rejects(saveSale([line(batch, "REG-RACE", 80)]), YarnStockError);
  });
  await t.test("legacy count-only sales reduce availability of later batch sales", async () => {
    const batch = await purchase("REG-LEGACY", 100);
    await saveSale([line(null, "REG-LEGACY", 80)]);
    await assert.rejects(saveSale([line(batch, "REG-LEGACY", 100)]), (e: unknown) => e instanceof YarnStockError && e.available === 20);
    await saveSale([line(batch, "REG-LEGACY", 20)]);
  });
  await t.test("mixed batched/unbatched rows are checked together and rejected atomically", async () => {
    const batch = await purchase("REG-MIX", 100);
    await assert.rejects(saveSale([line(batch, "REG-MIX", 60), line(null, "REG-MIX", 60)]), YarnStockError);
    assert.equal((await db.select().from(schema.extYarnSalVoucherLine).where(eq(schema.extYarnSalVoucherLine.count, "REG-MIX"))).length, 0);
    await saveSale([line(batch, "REG-MIX", 60), line(null, "REG-MIX", 40)]);
  });
  await t.test("edits exclude their old quantity but still protect other sales", async () => {
    const batch = await purchase("REG-EDIT", 100);
    const id = await saveSale([line(batch, "REG-EDIT", 80)]);
    assert.equal(typeof id, "number");
    await saveSale([line(batch, "REG-EDIT", 90)], id as number);
    await assert.rejects(saveSale([line(batch, "REG-EDIT", 110)], id as number), YarnStockError);
    const [saved] = await db.select().from(schema.extYarnSalVoucherLine).where(eq(schema.extYarnSalVoucherLine.voucherId, id as number));
    assert.equal(saved.lbs, 90);
  });
});

await test("U mount action respects both occupancy records", async t => {
  await db.insert(schema.looms).values({ loomNo: 9001, shed: "REG", type: "AIRJET", statusWrk: "RUNNING", currentBeam: "REG-OTHER" });
  await db.insert(schema.beams).values([
    { beamNo: "REG-OTHER", type: "OWN", statusWrk: "RUNNING", loomNo: 9001, shed: "REG" },
    { beamNo: "REG-MOUNT", type: "OWN", statusWrk: "LOADED" },
  ]);
  const [kn] = await db.insert(schema.intKnottingSarning).values({ vNo: "REG-KN", vDate: "2026-10-28" }).returning();
  const [kl] = await db.insert(schema.intKnottingSarningLine).values({ knottingId: kn.id, srNo: 1, beamNo: "REG-MOUNT", lmHash: "9001", shdHash: "REG" }).returning();
  const mount = compile<(fd: FormData) => Promise<void>>(extract("src/app/inventory/knotting/page.tsx", n => ts.isFunctionDeclaration(n) && n.name?.text === "mountBeam"), {
    ...shared, assertLoomAvailable, LoomTakenError, canKnotBeam, getSession: async () => actor, intVal: Number, redirect, revalidatePath: () => {},
  });
  const form = new FormData(); form.set("mount_line_id", String(kl.id));
  const busy = (e: unknown) => e instanceof Redirect && e.url.includes("error=loom_busy");
  await t.test("occupied loom rejects the mount and preserves both beam states", async () => {
    await assert.rejects(mount(form), busy);
    const [b] = await db.select().from(schema.beams).where(eq(schema.beams.beamNo, "REG-MOUNT"));
    assert.equal(b.statusWrk, "LOADED");
    const [loom] = await db.select().from(schema.looms).where(eq(schema.looms.shed, "REG"));
    assert.equal(loom.currentBeam, "REG-OTHER");
  });
  await t.test("beam record alone blocks a mount even when loom pointer is missing", async () => {
    await db.update(schema.looms).set({ currentBeam: null }).where(eq(schema.looms.shed, "REG"));
    await assert.rejects(mount(form), busy);
  });
  await t.test("loom pointer alone blocks a mount even when beam location is missing", async () => {
    await db.update(schema.looms).set({ currentBeam: "REG-OTHER" }).where(eq(schema.looms.shed, "REG"));
    await db.update(schema.beams).set({ loomNo: null }).where(eq(schema.beams.beamNo, "REG-OTHER"));
    await assert.rejects(mount(form), busy);
  });
  await t.test("finished beam permits mounting and repeating U on the same mount", async () => {
    await db.update(schema.beams).set({ statusWrk: "EMPTY" }).where(eq(schema.beams.beamNo, "REG-OTHER"));
    const success = (e: unknown) => e instanceof Redirect && e.url === `/inventory/knotting?id=${kn.id}`;
    await assert.rejects(mount(form), success);
    await assert.rejects(mount(form), success);
    const [b] = await db.select().from(schema.beams).where(eq(schema.beams.beamNo, "REG-MOUNT"));
    assert.equal(b.statusWrk, "KNOTTING"); assert.equal(b.loomNo, 9001);
  });
});

await test("R-CUT beam is re-knotted only on its current loom", async () => {
  await db.insert(schema.looms).values([
    { loomNo: 9002, shed: "REG-RCUT", type: "AIRJET", statusWrk: "RUNNING", currentBeam: "REG-CUT-BEAM" },
    { loomNo: 9003, shed: "REG-RCUT", type: "AIRJET", statusWrk: "S" },
  ]);
  await db.insert(schema.beams).values({ beamNo: "REG-CUT-BEAM", type: "OWN", statusWrk: "R-CUT", loomNo: 9002, shed: "REG-RCUT", knVno: "REG-OLD-KN" });
  const [bill] = await db.insert(schema.intKnottingSarning).values({ vNo: "REG-NEW-KN", vDate: "2026-10-29" }).returning();
  const [line] = await db.insert(schema.intKnottingSarningLine).values({ knottingId: bill.id, srNo: 1, beamNo: "REG-CUT-BEAM", lmHash: "9003", shdHash: "REG-RCUT" }).returning();
  const mount = compile<(fd: FormData) => Promise<void>>(extract("src/app/inventory/knotting/page.tsx", n => ts.isFunctionDeclaration(n) && n.name?.text === "mountBeam"), {
    ...shared, assertLoomAvailable, LoomTakenError, canKnotBeam, getSession: async () => actor, intVal: Number, redirect, revalidatePath: () => {},
  });
  const form = new FormData(); form.set("mount_line_id", String(line.id));
  await assert.rejects(mount(form), (e: unknown) => e instanceof Redirect && e.url.includes("error=beam_not_loaded"));
  assert.equal((await db.select().from(schema.beams).where(eq(schema.beams.beamNo, "REG-CUT-BEAM")))[0].loomNo, 9002);
  await db.update(schema.intKnottingSarningLine).set({ lmHash: "9002" }).where(eq(schema.intKnottingSarningLine.id, line.id));
  await assert.rejects(mount(form), (e: unknown) => e instanceof Redirect && e.url === `/inventory/knotting?id=${bill.id}`);
  const [beam] = await db.select().from(schema.beams).where(eq(schema.beams.beamNo, "REG-CUT-BEAM"));
  const [loom] = await db.select().from(schema.looms).where(and(eq(schema.looms.shed, "REG-RCUT"), eq(schema.looms.loomNo, 9002)));
  assert.equal(beam.statusWrk, "KNOTTING");
  assert.equal(beam.loomNo, 9002);
  assert.equal(beam.knVno, "REG-NEW-KN");
  assert.equal(loom.currentBeam, "REG-CUT-BEAM");
});

await test("R-CUT beam moves to a free loom on a new knotting bill", async t => {
  const shed = "REG-MOVE";
  await db.insert(schema.looms).values([
    { loomNo: 9, shed, type: "SHUTTLE", statusWrk: "F", currentBeam: "REG-MV" },
    { loomNo: 10, shed, type: "SHUTTLE", statusWrk: "S" },
    { loomNo: 11, shed, type: "SHUTTLE", statusWrk: "RUNNING", currentBeam: "REG-MV-RUN" },
  ]);
  await db.insert(schema.beams).values([
    { beamNo: "REG-MV", type: "WARP", statusWrk: "R-CUT", loomNo: 9, shed, knVno: "REG-MV-OLD" },
    { beamNo: "REG-MV-RUN", type: "WARP", statusWrk: "RUNNING", loomNo: 11, shed },
  ]);
  const [oldBill] = await db.insert(schema.intKnottingSarning).values({ vNo: "REG-MV-OLD", vDate: "2026-12-15" }).returning();
  await db.insert(schema.intKnottingSarningLine).values({ knottingId: oldBill.id, srNo: 1, beamNo: "REG-MV", lmHash: "9", shdHash: shed });
  const file = "src/app/inventory/knotting/page.tsx";
  const save = (vNo: string, beamNo: string, loom: string, id?: number) => {
    const formData = new FormData(); formData.set("v_no", vNo);
    return db.transaction(compile<(tx: Tx) => Promise<number | void>>(transaction(file, id ? "onBillBefore" : "providedVNo"), {
      ...shared, assertLoomAvailable, canKnotBeam, canNewlyKnotBeam, releaseOtherLooms, formData, id,
      txt: (v: unknown) => (v ? String(v) : null), nextVNoFromRows: () => vNo, nowIso: "2026-12-28T10:00:00Z", canPostGl: false,
      header: { vDate: "2026-12-28" }, lines: [{ srNo: 1, beamNo, lmHash: loom, shdHash: shed }],
    }));
  };
  const beam = async (no: string) => (await db.select().from(schema.beams).where(eq(schema.beams.beamNo, no)))[0];
  const loom = async (no: number) => (await db.select().from(schema.looms).where(and(eq(schema.looms.shed, shed), eq(schema.looms.loomNo, no))))[0];
  await t.test("an occupied loom still refuses it", async () => {
    await assert.rejects(save("REG-MV-BUSY", "REG-MV", "11"), LoomTakenError);
    assert.equal((await beam("REG-MV")).loomNo, 9);
    assert.equal((await loom(9)).currentBeam, "REG-MV");
  });
  await t.test("a running beam is never moved", async () => {
    await save("REG-MV-RUNNING", "REG-MV-RUN", "10");
    assert.equal((await beam("REG-MV-RUN")).loomNo, 11);
    assert.equal((await loom(10)).currentBeam, null);
  });
  await t.test("the beam takes the new loom and frees the old one", async () => {
    await save("REG-MV-NEW", "REG-MV", "10");
    const b = await beam("REG-MV");
    assert.deepEqual([b.statusWrk, b.loomNo, b.knVno], ["KNOTTING", 10, "REG-MV-NEW"]);
    assert.equal((await loom(10)).currentBeam, "REG-MV");
    assert.deepEqual([(await loom(9)).currentBeam, (await loom(9)).statusWrk], [null, "S"]);
  });
  await t.test("re-saving the old bill does not pull it back, even once R-CUT again", async () => {
    await save("REG-MV-OLD", "REG-MV", "9", oldBill.id);
    assert.equal((await beam("REG-MV")).loomNo, 10);
    await db.update(schema.beams).set({ statusWrk: "R-CUT" }).where(eq(schema.beams.beamNo, "REG-MV"));
    await save("REG-MV-OLD", "REG-MV", "9", oldBill.id);
    const b = await beam("REG-MV");
    assert.deepEqual([b.loomNo, b.knVno], [10, "REG-MV-NEW"]);
    assert.equal((await loom(9)).currentBeam, null);
  });
});

await test("production edits preserve despatched cloth", async t => {
  const [prod] = await db.insert(schema.intDailyProduction).values({ vNo: "REG-DP", vDate: "2026-10-28" }).returning();
  await db.insert(schema.intDailyProductionSet).values([
    { productionId: prod.id, srNo: 1, mmThanSrNo: "REG-DP/A", totalCount: 100 },
    { productionId: prod.id, srNo: 2, mmThanSrNo: "REG-DP/B", totalCount: 50 },
  ]);
  const [desp] = await db.insert(schema.intGreyDespatch).values({ vNo: "REG-GDP", vDate: "2026-10-28", lockState: "EDIT", convRate: 10, amnt: 1000, amtTot: 1000, thanQty: 1 }).returning();
  await db.insert(schema.intGreyDespatchLine).values({ despatchId: desp.id, srNo: 1, tSrNo: "REG-DP/A" as unknown as number, lengthMtrs: 100 });
  const source = transaction("src/app/inventory/daily-production/page.tsx", "const oldSets2");
  const edit = (validSets: { srNo: number; mmThanSrNo: string; totalCount: number }[]) => db.transaction(compile<(tx: Tx) => Promise<void>>(source, {
    ...shared, validSets, id: prod.id, header: { vDate: "2026-10-28" }, nowIso: "2026-10-28T02:00:00Z", formVNo: "REG-DP", gridRowOf: [0, 1], thanLetter: () => "B",
  }));
  const b = { srNo: 2, mmThanSrNo: "REG-DP/B", totalCount: 50 };
  await t.test("erasing or renaming a despatched than rolls back the entire edit", async () => {
    await assert.rejects(edit([b]), /THAN_DESPATCHED:REG-DP\/A:REG-GDP/);
    await assert.rejects(edit([{ srNo: 1, mmThanSrNo: "REG-DP/C", totalCount: 100 }, b]), /THAN_DESPATCHED/);
    assert.equal((await db.select().from(schema.intDailyProductionSet).where(eq(schema.intDailyProductionSet.productionId, prod.id))).length, 2);
    const [l] = await db.select().from(schema.intGreyDespatchLine).where(eq(schema.intGreyDespatchLine.despatchId, desp.id));
    assert.equal(l.lengthMtrs, 100);
  });
  await t.test("EDIT still allows metre corrections and updates despatch amount", async () => {
    await edit([{ srNo: 1, mmThanSrNo: "REG-DP/A", totalCount: 125.25 }, b]);
    const [l] = await db.select().from(schema.intGreyDespatchLine).where(eq(schema.intGreyDespatchLine.despatchId, desp.id));
    const [h] = await db.select().from(schema.intGreyDespatch).where(eq(schema.intGreyDespatch.id, desp.id));
    assert.equal(l.lengthMtrs, 125.25); assert.equal(h.amnt, 1252.5);
  });
  await t.test("FINAL still refuses metre changes", async () => {
    await db.update(schema.intGreyDespatch).set({ lockState: "FINAL" }).where(eq(schema.intGreyDespatch.id, desp.id));
    await assert.rejects(edit([{ srNo: 1, mmThanSrNo: "REG-DP/A", totalCount: 140 }, b]), /THAN_LOCKED/);
  });
  await t.test("production can be removed after removing it from the despatch", async () => {
    await db.delete(schema.intGreyDespatchLine).where(eq(schema.intGreyDespatchLine.despatchId, desp.id));
    await edit([b]);
    assert.equal((await db.select().from(schema.intDailyProductionSet).where(eq(schema.intDailyProductionSet.productionId, prod.id))).length, 1);
  });
});

await test("existing sessions follow current user state", async t => {
  const [user] = await db.insert(schema.users).values({ login: "reg-session", password: "unused", fullName: "Regression", roleName: "ADMIN", status: "A" }).returning();
  const token = createToken({ userId: user.id, login: user.login, fullName: user.fullName, roleName: user.roleName }, SESSION_LONG_TTL);
  const request = (path: string, method = "GET") => new NextRequest(`http://localhost${path}`, { method, headers: { cookie: `session=${token}` } });
  await t.test("active sessions work; invalid and expired tokens fail", async () => {
    assert.equal((await activeSession(token))?.userId, user.id);
    assert.equal((await proxy(request("/"))).status, 200);
    assert.equal(await activeSession(`${token}bad`), null);
    assert.equal(await activeSession(createToken({ userId: user.id, login: user.login, fullName: user.fullName, roleName: user.roleName }, -1)), null);
  });
  await t.test("disabling the user immediately blocks pages, APIs and actions", async () => {
    await db.update(schema.users).set({ status: "I" }).where(eq(schema.users.id, user.id));
    assert.equal(await activeSession(token), null);
    assert.equal((await proxy(request("/"))).headers.get("location"), "http://localhost/login");
    assert.equal((await proxy(request("/api/backup"))).status, 401);
    assert.equal((await proxy(request("/inventory/knotting", "POST"))).status, 401);
  });
  await t.test("role and module changes override old admin permissions", async () => {
    await db.update(schema.users).set({ status: "A", roleName: "OPERATOR", allowedModules: "my-tasks" }).where(eq(schema.users.id, user.id));
    assert.equal((await activeSession(token))?.roleName, "OPERATOR");
    assert.equal((await proxy(request("/api/backup"))).status, 403);
    assert.equal((await proxy(request("/settings/users", "POST"))).status, 403);
  });
  await t.test("deleting the user revokes their session", async () => {
    await db.delete(schema.users).where(eq(schema.users.id, user.id));
    assert.equal(await activeSession(token), null);
  });
});

const purchaseEdit = transaction("src/app/external/yarn/purchase/page.tsx", "assertYarnPurchaseStock(tx, id, validLines)");
async function editPurchase(batch: string, count: string, lbs: number, connection = db, qty = lbs / 100) {
  const [row] = await db.select().from(schema.extYarnPurVoucherLine).where(eq(schema.extYarnPurVoucherLine.batchNo, batch));
  const fields = Object.fromEntries(["loomType", "bmParty", "party", "broker", "dueDate", "img", "cont", "pur", "bal", "salAvgRate", "purAvgRate", "percent", "perBag", "rkd", "lotNo", "pendingFinance"].map(k => [k, null]));
  const action = compile<(tx: Tx) => Promise<void>>(purchaseEdit, {
    ...shared, ...fields, id: row.voucherId, validLines: [{ ...line(batch, count, lbs), qty }], vDate: "2026-10-28", type: "PUR", term: "CASH", posting: "N", nowIso: "2026-10-28T03:00:00Z", existingLvNo: 0, canPostGL: false,
  });
  await connection.transaction(action);
}
const purchaseLineLoop = extract("src/app/external/yarn/purchase/page.tsx", n => ts.isForStatement(n) && n.getText().includes("validLines.push"));
function parsePurchaseRows(qtys: string[], lbss: string[], counts: string[] = []) {
  const empty = Object.fromEntries(["contNos", "dots", "partyCounts", "blds", "packs", "brands", "doNos", "bags", "cons", "units", "dspParties", "rates", "rateSvs", "batchNos"].map(k => [k, []]));
  return compile<() => { qty: number | null; lbs: number }[]>(`() => { const validLines = []; ${purchaseLineLoop}; return validLines; }`, {
    ...empty, qtys, lbss, counts, rowCount: Math.max(qtys.length, lbss.length), num, id: 1, redirect, round2: (n: number) => Math.round(n * 100) / 100,
  })();
}
await test("purchase form preserves manually entered weight through save and reload", async () => {
  const [parsed] = parsePurchaseRows(["35.00"], ["3487.25"], ["REG-MANUAL-LBS"]);
  assert.equal(parsed.qty, 35);
  assert.equal(parsed.lbs, 3487.25);
  const batch = await purchase("REG-MANUAL-LBS", 3500);
  await editPurchase(batch, "REG-MANUAL-LBS", parsed.lbs, db, parsed.qty!);
  const [saved] = await db.select().from(schema.extYarnPurVoucherLine).where(eq(schema.extYarnPurVoucherLine.batchNo, batch));
  assert.equal(saved.qty, 35);
  assert.equal(saved.lbs, 3487.25);
  assert.equal(parsePurchaseRows([String(saved.qty)], [String(saved.lbs)], [saved.count!])[0].lbs, 3487.25);
});
await test("purchase weight defaults only when blank and ignores spare rows", () => {
  assert.equal(parsePurchaseRows(["35"], [""])[0].lbs, 3500);
  assert.equal(parsePurchaseRows(["35"], ["0"])[0].lbs, 0);
  assert.equal(parsePurchaseRows([""], ["12.25"])[0].lbs, 12.25);
  assert.equal(parsePurchaseRows(["", ""], ["", "0"]).length, 0);
});
await test("invalid or negative manual purchase weights are rejected", () => {
  for (const weight of ["-0.25", "Infinity", "oops", "12bad"]) {
    assert.throws(() => parsePurchaseRows(["35"], [weight]), (e: unknown) => e instanceof Redirect && e.url.includes("invalid_lbs"));
  }
});
await test("purchase corrections and history", async t => {
  const batch = await purchase("REG-PUR-GUARD", 100);
  const [p] = await db.select().from(schema.extYarnPurVoucherLine).where(eq(schema.extYarnPurVoucherLine.batchNo, batch));
  const remove = compile<(fd: FormData) => Promise<void>>(extract("src/app/external/yarn/purchase/page.tsx", n => ts.isFunctionDeclaration(n) && n.name?.text === "deleteVoucher"), {
    ...shared, getSession: async () => actor, redirect, refuseIfLocked: async () => {}, revalidatePath: () => {},
  });
  const fd = new FormData(); fd.set("id", String(p.voucherId));
  await saveSale([line(batch, "REG-PUR-GUARD", 80)]);
  await t.test("sold batches cannot shrink below sales, switch counts, or be deleted", async () => {
    await assert.rejects(editPurchase(batch, "REG-PUR-GUARD", 70), PurchaseStockError);
    await assert.rejects(editPurchase(batch, "REG-OTHER-COUNT", 100), PurchaseStockError);
    await assert.rejects(remove(fd), (e: unknown) => e instanceof Redirect && e.url.includes("batch_sold"));
    assert.equal((await db.select().from(schema.extYarnPurVoucherLine).where(eq(schema.extYarnPurVoucherLine.batchNo, batch)))[0].lbs, 100);
  });
  await t.test("valid correction is logged with actor and before/after values", async () => {
    await editPurchase(batch, "REG-PUR-GUARD", 90);
    const history = await db.all<{ actor_login: string; changes: string }>(sql`SELECT actor_login,changes FROM record_history WHERE kind='yarn_purchase' AND record_id=${p.voucherId}`);
    assert.equal(history.length, 1);
    assert.equal(history[0].actor_login, "regression");
    assert.ok(JSON.parse(history[0].changes).some((c: { field: string; before: number; after: number }) => c.field === "Line 1: lbs" && c.before === 100 && c.after === 90));
    assert.ok(!history[0].changes.includes("password"));
    await editPurchase(batch, "REG-PUR-GUARD", 90);
    assert.equal((await db.all(sql`SELECT id FROM record_history WHERE kind='yarn_purchase' AND record_id=${p.voucherId}`)).length, 1);
  });
  await t.test("count-only sales also block purchase shrinkage", async () => {
    const legacy = await purchase("REG-PUR-LEGACY", 100);
    await saveSale([line(null, "REG-PUR-LEGACY", 80)]);
    await assert.rejects(editPurchase(legacy, "REG-PUR-LEGACY", 70), PurchaseStockError);
  });
  await t.test("purchase shrink racing a sale cannot leave negative stock", async () => {
    const racing = await purchase("REG-PUR-RACE", 100);
    const other = drizzle(createClient({ url: `file:${database}` }), { schema });
    const attempts = await Promise.allSettled([editPurchase(racing, "REG-PUR-RACE", 50), saveSale([line(racing, "REG-PUR-RACE", 80)], undefined, other)]);
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
    const [supply] = await db.select().from(schema.extYarnPurVoucherLine).where(eq(schema.extYarnPurVoucherLine.batchNo, racing));
    const [sold] = await db.select({ lbs: sql<number>`coalesce(sum(${schema.extYarnSalVoucherLine.lbs}),0)` }).from(schema.extYarnSalVoucherLine).where(eq(schema.extYarnSalVoucherLine.batchNo, racing));
    assert.ok((supply.lbs ?? 0) >= sold.lbs);
  });
  await t.test("uncommitted history rolls back with the failed save", async () => {
    const count = (await db.all(sql`SELECT id FROM record_history`)).length;
    await assert.rejects(db.transaction(async tx => {
      const before = await captureVoucher(tx, "yarn_purchase", p.voucherId);
      await recordVoucherChange(tx, actor, "yarn_purchase", p.voucherId, before, null);
      throw new Error("rollback-test");
    }), /rollback-test/);
    assert.equal((await db.all(sql`SELECT id FROM record_history`)).length, count);
  });
});
