import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

const database = join(mkdtempSync(join(tmpdir(), "weaving-order-")), "test.db");
copyFileSync("demo/demo.db", database);
Object.assign(process.env, { NODE_ENV: "test", TURSO_DATABASE_URL: "", TURSO_AUTH_TOKEN: "", DEMO_DB: "", LOCAL_DB_PATH: database });
const { db, schema } = await import("../src/db/index");
const { clearVoucher } = await import("../src/lib/gl-post");

test("an edited voucher keeps its place in the ledger", async () => {
  const post = (vno: number, id?: number) => db.insert(schema.transMain)
    .values({ id, fyCode: "2026", vtype: "REG", vno, vdate: "2026-10-20", balanceAmount: 1 }).returning({ id: schema.transMain.id });
  const [first] = await post(1);
  await post(2);
  assert.equal(await clearVoucher(db, "REG", 3), undefined);
  const mainId = await clearVoucher(db, "REG", 1);
  assert.equal(mainId, first.id);
  await post(1, mainId);
  await post(3);
  const day = await db.select({ vno: schema.transMain.vno }).from(schema.transMain).where(eq(schema.transMain.vtype, "REG")).orderBy(schema.transMain.vdate, schema.transMain.id);
  assert.deepEqual(day.map((r) => r.vno), [1, 2, 3]);

  // Every screen that clears and re-posts must hand the old id back.
  for (const f of ["external/grey/godown-stock", "external/grey/packi-parchi", "external/yarn/purchase", "external/yarn/sale", "inventory/grey-despatch", "inventory/knotting", "inventory/warped-beam", "store/adjustment", "store/demand", "store/gatepass", "store/grn"]) {
    const src = readFileSync(`src/app/${f}/page.tsx`, "utf8");
    const inserts = src.split("insert(schema.transMain).values({").slice(1);
    assert.ok(inserts.length && inserts.every((s) => /^\s*id: mainId,/.test(s)), f);
  }
});
