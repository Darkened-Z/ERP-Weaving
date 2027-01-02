import { db, schema } from "@/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { canAccess } from "@/lib/nav";
import { fyCodeForDate } from "@/lib/gl-post";
import { lockedThrough } from "@/lib/period-lock";
import { karachiTime, today } from "@/lib/time";
import type { Session } from "@/lib/session-token";
import { OFFLINE_LABEL, OFFLINE_PAGE, entryTotal, isCash, isReceipt, type OfflineEntry } from "@/lib/offline-entry";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Detail = typeof schema.transDetail.$inferInsert;

export type OfflineStatus = "POSTED" | "REVIEW" | "DISCARDED";
export type OfflineRow = {
  uid: string; user_id: number; user_name: string; vtype: string; vdate: string; total: number; payload: string; original: string;
  status: OfflineStatus; reason: string | null; can_force: number; fy_code: string | null; vno: number | null; main_id: number | null;
  entered_at: string; received_at: string; resolved_by: string | null; resolved_at: string | null;
};
export type SyncResult = { uid: string; status: OfflineStatus; vno: number | null; mainId: number | null; reason: string | null };

export async function ensureOfflineEntries() {
  await db.run(sql`CREATE TABLE IF NOT EXISTS offline_entries (
    uid TEXT PRIMARY KEY, user_id INTEGER NOT NULL, user_name TEXT NOT NULL,
    vtype TEXT NOT NULL, vdate TEXT NOT NULL, total REAL NOT NULL, payload TEXT NOT NULL, original TEXT NOT NULL,
    status TEXT NOT NULL, reason TEXT, can_force INTEGER NOT NULL DEFAULT 0,
    fy_code TEXT, vno INTEGER, main_id INTEGER,
    entered_at TEXT NOT NULL, received_at TEXT NOT NULL, resolved_by TEXT, resolved_at TEXT
  )`);
}

const findRow = async (c: Tx | typeof db, uid: string) =>
  (await c.all<OfflineRow>(sql`SELECT * FROM offline_entries WHERE uid = ${uid}`))[0] ?? null;

/** Every offline entry, newest first; REVIEW ones all, the rest up to `limit`. */
export async function offlineRows(limit = 50) {
  await ensureOfflineEntries();
  const review = await db.all<OfflineRow>(sql`SELECT * FROM offline_entries WHERE status = 'REVIEW' ORDER BY received_at, entered_at`);
  const done = await db.all<OfflineRow>(sql`SELECT * FROM offline_entries WHERE status <> 'REVIEW' ORDER BY received_at DESC, entered_at DESC LIMIT ${limit}`);
  return { review, done };
}

/**
 * The same ledger rows the CR / CP / BR / BP pages write (not split): party
 * lines from 1, the cash or bank side per line. tests/offline-vouchers keeps
 * this equal to the pages' own code.
 */
export function offlineDetails(e: OfflineEntry, fyCode: string, vno: number): Detail[] {
  const receipt = isReceipt(e.vtype);
  const base = (e.vtype === "CP" ? 100 : e.vtype === "CR" ? 50 : e.vtype === "BP" ? 101 : 51);
  const key = { fyCode, vtype: e.vtype, vno, partyCode: e.contraAcc };
  const party = e.lines.map((l, i): Detail => ({
    ...key, srno: i + 1, accCode: l.accCode, ccCode: null, narration: l.narration,
    debit: receipt ? 0 : l.amount, credit: receipt ? l.amount : 0, chqNo: l.chqNo, chqDate: l.chqDate, yarnCount: null, img: null,
  }));
  const contra = e.lines.map((l, i): Detail => {
    const chq = l.chqNo ? ` CHQ.#: ${l.chqNo}${l.chqDate ? " DT." + l.chqDate : ""}` : "";
    return {
      ...key, srno: base + i, accCode: e.contraAcc, narration: ((l.narration ?? "") + chq).trim() || null, img: null,
      debit: receipt ? l.amount : 0, credit: receipt ? 0 : l.amount,
    };
  });
  return [...party, ...contra];
}

type Problem = { reason: string; canForce?: boolean };

/** What the voucher pages refuse, plus the two mistakes an offline PC can make: a wrong clock and a voucher someone already entered. */
async function problemWith(tx: Tx, e: OfflineEntry, force: boolean): Promise<Problem | null> {
  const codes = [...new Set([e.contraAcc, ...e.lines.map((l) => l.accCode)])];
  const found = new Set((await tx.select({ code: schema.chartOfAccounts.code }).from(schema.chartOfAccounts)
    .where(and(inArray(schema.chartOfAccounts.code, codes), gte(schema.chartOfAccounts.level, 4)))).map((r) => r.code));
  const missing = codes.filter((c) => !found.has(c));
  if (missing.length) return { reason: `This account is no longer in the Chart of Accounts: ${missing.join(", ")}.` };

  const cheques = e.lines.filter((l) => l.chqNo);
  if (!isCash(e.vtype) && cheques.length) {
    const used = await tx.select({ vno: schema.transDetail.vno, fy: schema.transDetail.fyCode, chqNo: schema.transDetail.chqNo, accCode: schema.transDetail.accCode })
      .from(schema.transDetail)
      .where(and(eq(schema.transDetail.vtype, e.vtype), inArray(schema.transDetail.chqNo, cheques.map((l) => l.chqNo!))));
    const clash = used.find((u) => cheques.some((l) => l.chqNo === u.chqNo && l.accCode === u.accCode));
    if (clash) return { reason: `Cheque ${clash.chqNo} is already used for this party in ${e.vtype}-${clash.vno} (${clash.fy}).` };
  }
  if (force) return null;

  if (e.vdate > today()) return { reason: "The voucher date is in the future. Check the date on that PC.", canForce: true };
  const total = entryTotal(e);
  const near = await tx.select({ vno: schema.transMain.vno, fy: schema.transMain.fyCode }).from(schema.transMain).where(and(
    eq(schema.transMain.vtype, e.vtype), eq(schema.transMain.vdate, e.vdate), eq(schema.transMain.accCode, e.contraAcc),
    sql`abs(${schema.transMain.balanceAmount} - ${total}) < 0.005`,
  ));
  const shape = (ls: { accCode: string; amount: number }[]) => ls.map((l) => `${l.accCode}|${l.amount.toFixed(2)}`).sort().join(",");
  for (const m of near) {
    const lines = await tx.select({ accCode: schema.transDetail.accCode, debit: schema.transDetail.debit, credit: schema.transDetail.credit })
      .from(schema.transDetail)
      .where(and(eq(schema.transDetail.fyCode, m.fy), eq(schema.transDetail.vtype, e.vtype), eq(schema.transDetail.vno, m.vno), sql`${schema.transDetail.srno} < 50`));
    if (shape(lines.map((l) => ({ accCode: l.accCode, amount: l.debit + l.credit }))) === shape(e.lines)) {
      return { reason: `${e.vtype}-${m.vno} has the same date, account and amount. It may already be entered.`, canForce: true };
    }
  }
  return null;
}

const result = (r: OfflineRow): SyncResult => ({ uid: r.uid, status: r.status, vno: r.vno, mainId: r.main_id, reason: r.reason });
const isClash = (e: unknown) => {
  const x = e as { message?: string; cause?: { message?: string } };
  return /UNIQUE|SQLITE_BUSY|database is locked/i.test(`${x?.message ?? ""} ${x?.cause?.message ?? ""}`);
};

/**
 * Posts one offline voucher, or keeps it for review with the reason. The entry's
 * uid is saved in the same transaction as the voucher, so sending it again (lost
 * reply, two tabs) returns the first result and can never post a second one.
 *
 * `review` = someone is resolving it from the Offline Entries page.
 */
export function receiveOfflineEntry(session: Session, e: OfflineEntry, review?: { force: boolean }): Promise<SyncResult> {
  const turn = queue.then(() => receive(session, e, review));
  queue = turn.catch(() => {});
  return turn;
}
/** When the internet returns, every PC syncs in the same minute: take them one by one. */
let queue: Promise<unknown> = Promise.resolve();

async function receive(session: Session, e: OfflineEntry, review?: { force: boolean }): Promise<SyncResult> {
  const allowed = canAccess(session, OFFLINE_PAGE[e.vtype]);
  const thru = await lockedThrough(e.vdate, "FINANCE");
  const fyCode = await fyCodeForDate(e.vdate);
  const before: Problem | null = !allowed
    ? { reason: `${session.fullName} does not have access to ${OFFLINE_LABEL[e.vtype]}.` }
    : thru
      ? { reason: `The books are locked through ${thru}.` }
      : !fyCode
        ? { reason: "No fiscal year covers this date." }
        : null;

  const attempt = () => db.transaction(async (tx): Promise<SyncResult> => {
    const old = await findRow(tx, e.uid);
    if (old && (!review || old.status !== "REVIEW")) return result(old);
    const problem = before ?? (await problemWith(tx, e, review?.force ?? false));
    const now = new Date().toISOString();
    const userId = old?.user_id ?? session.userId;
    const total = entryTotal(e);

    let vno: number | null = null;
    let mainId: number | null = null;
    if (!problem) {
      const [max] = await tx.select({ n: sql<number>`coalesce(max(${schema.transMain.vno}), 0)` }).from(schema.transMain)
        .where(and(eq(schema.transMain.fyCode, fyCode), eq(schema.transMain.vtype, e.vtype)));
      vno = Number(max?.n ?? 0) + 1;
      const [main] = await tx.insert(schema.transMain).values({
        fyCode, vtype: e.vtype, vno, vdate: e.vdate, vtime: karachiTime(new Date(e.enteredAt)), accCode: e.contraAcc,
        narration: isCash(e.vtype) ? e.narration ?? e.lines[0].narration : null,
        trnType: e.trnType, splitting: isCash(e.vtype) ? null : "N", balanceAmount: total, utCode: userId,
      }).returning({ id: schema.transMain.id });
      mainId = main.id;
      await tx.insert(schema.transDetail).values(offlineDetails(e, fyCode, vno));
    }
    const status: OfflineStatus = problem ? "REVIEW" : "POSTED";
    const reason = problem?.reason ?? null;
    const canForce = problem?.canForce ? 1 : 0;
    const by = review ? session.fullName : null;
    await tx.run(sql`INSERT INTO offline_entries
      (uid, user_id, user_name, vtype, vdate, total, payload, original, status, reason, can_force, fy_code, vno, main_id, entered_at, received_at, resolved_by, resolved_at)
      VALUES (${e.uid}, ${userId}, ${old?.user_name ?? session.fullName}, ${e.vtype}, ${e.vdate}, ${total}, ${JSON.stringify(e)}, ${old?.original ?? JSON.stringify(e)}, ${status}, ${reason}, ${canForce},
        ${problem ? null : fyCode}, ${vno}, ${mainId}, ${e.enteredAt}, ${old?.received_at ?? now}, ${problem ? null : by}, ${problem || !review ? null : now})
      ON CONFLICT(uid) DO UPDATE SET vdate = excluded.vdate, total = excluded.total, payload = excluded.payload, status = excluded.status,
        reason = excluded.reason, can_force = excluded.can_force, fy_code = excluded.fy_code, vno = excluded.vno, main_id = excluded.main_id,
        resolved_by = excluded.resolved_by, resolved_at = excluded.resolved_at
      WHERE offline_entries.status = 'REVIEW'`);
    return { uid: e.uid, status, vno, mainId, reason };
  });

  // A voucher page can take the same number in the same moment.
  for (let i = 0; ; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (i >= 4 || !isClash(err)) throw err;
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
}

/** Keeps the record, so what was typed and who dropped it stay visible. */
export async function discardOfflineEntry(uid: string, by: string): Promise<boolean> {
  await ensureOfflineEntries();
  const r = await db.run(sql`UPDATE offline_entries SET status = 'DISCARDED', resolved_by = ${by}, resolved_at = ${new Date().toISOString()} WHERE uid = ${uid} AND status = 'REVIEW'`);
  return r.rowsAffected > 0;
}

export async function offlineRow(uid: string) {
  await ensureOfflineEntries();
  return findRow(db, uid);
}
