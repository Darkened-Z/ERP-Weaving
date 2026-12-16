import { db } from "@/db";
import { sql } from "drizzle-orm";
import { canAccess } from "@/lib/nav";
import { pendingAdvanceCheques, type AdvanceLedgerLine } from "@/lib/advance-cheque-forecast";
import { addDays } from "@/lib/muse/parse";
import { fmtMoney } from "@/lib/form";

/**
 * Muse the manager: fixed, read-only checks over the live books (no AI, owner
 * 2026-12-16). Each check names the page it belongs to; a user only sees the
 * checks whose page their menu opens (`canAccess`). Every item carries the
 * href of the record to fix, which is also how page hints find "this record".
 */

export type Severity = "high" | "medium" | "low";
export type IssueItem = { key: string; label: string; href: string; days?: number };
export type CheckResult = { id: string; title: string; severity: Severity; page: string; advice: string; items: IssueItem[] };

type Check = Omit<CheckResult, "items"> & { run: (today: string) => Promise<Omit<IssueItem, "days">[]> };

const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown) => String(v ?? "");

async function advanceLines(asOf: string): Promise<AdvanceLedgerLine[]> {
  const rows = await db.all<{ fy: string; vno: number; srno: number; acc: string; chq: string | null; chqDate: string | null; trn: string | null; dr: number; cr: number }>(sql`
    SELECT d.fy_code fy, d.vno, d.srno, d.acc_code acc, d.chq_no chq, d.chq_date chqDate, m.trn_type trn, coalesce(d.debit,0) dr, coalesce(d.credit,0) cr
    FROM trans_detail d JOIN trans_main m ON m.fy_code = d.fy_code AND m.vtype = d.vtype AND m.vno = d.vno
    WHERE d.vtype = 'ADV' AND d.acc_code LIKE '1.01.15.03.%' AND m.vdate <= ${asOf}`);
  return rows.map((r) => ({ fyCode: r.fy, vno: n(r.vno), srno: n(r.srno), accCode: r.acc, chqNo: r.chq, chqDate: r.chqDate, trnType: r.trn, debit: n(r.dr), credit: n(r.cr) }));
}

/* ---------------- accrued expenses (3.04 ACCRUED LIABILITIES: salaries, WAPDA, gas, rent…) ---------------- */

type AccrualLine = { code: string; name: string; vtype: string; vno: number; vdate: string; dr: number; cr: number };

async function accrualLines(): Promise<AccrualLine[]> {
  const rows = await db.all<{ code: string; name: string | null; vtype: string; vno: number; vdate: string; dr: number; cr: number }>(sql`
    SELECT d.acc_code code, c.description name, d.vtype, d.vno, m.vdate, coalesce(d.debit,0) dr, coalesce(d.credit,0) cr
    FROM trans_detail d JOIN trans_main m ON m.fy_code = d.fy_code AND m.vtype = d.vtype AND m.vno = d.vno
    LEFT JOIN chart_of_accounts c ON c.code = d.acc_code
    WHERE d.acc_code LIKE '3.04.%' AND m.vtype <> 'OPN'
    ORDER BY d.acc_code, m.vdate, d.vno`);
  return rows.map((r) => ({ code: r.code, name: r.name ?? r.code, vtype: r.vtype, vno: n(r.vno), vdate: r.vdate, dr: n(r.dr), cr: n(r.cr) }));
}
const byAccount = (lines: AccrualLine[]) => {
  const m = new Map<string, AccrualLine[]>();
  for (const l of lines) (m.get(l.code) ?? m.set(l.code, []).get(l.code)!).push(l);
  return m;
};
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (ym: string) => `${MONTH[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const shiftMonth = (ym: string, k: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + k, 1));
  return d.toISOString().slice(0, 7);
};
/** Accruals are booked by JV within the first 5 days of the month they are due in. */
const ACCRUAL_GRACE_DAY = 5;

/**
 * Months that should carry an accrual JV but don't. An account's style comes
 * from its own JVs: booked late in the month (salaries, WAPDA: 30th/31st) =
 * that month's bill, due by the 5th of the next; booked early (rent: 1st) =
 * due by the 5th of the same month. Only accounts that were accrued by JV at
 * least once are checked, and only from their first accrual on.
 */
export function missingAccrualMonths(lines: { vtype: string; vdate: string; cr: number }[], today: string): string[] {
  const jv = lines.filter((l) => l.vtype === "JV" && l.cr > 0);
  if (!jv.length) return [];
  const last = jv[jv.length - 1];
  const monthEnd = Number(last.vdate.slice(8, 10)) >= 20;
  const thisMonth = today.slice(0, 7);
  const pastGrace = Number(today.slice(8, 10)) > ACCRUAL_GRACE_DAY;
  const due = monthEnd ? shiftMonth(thisMonth, pastGrace ? -1 : -2) : shiftMonth(thisMonth, pastGrace ? 0 : -1);
  const have = new Set(jv.map((l) => l.vdate.slice(0, 7)));
  const missing: string[] = [];
  for (let ym = jv[0].vdate.slice(0, 7); ym <= due; ym = shiftMonth(ym, 1)) if (!have.has(ym)) missing.push(ym);
  return missing;
}

export const CHECKS: Check[] = [
  {
    id: "gl_unbalanced",
    title: "Vouchers whose debit and credit don't match",
    severity: "high",
    page: "/ledger",
    advice: "Open the voucher and re-save it; if it still doesn't balance, a line is missing.",
    run: async () => {
      const rows = await db.all<{ fy: string; vtype: string; vno: number; d: number }>(sql`
        SELECT fy_code fy, vtype, vno, round(sum(coalesce(debit,0)) - sum(coalesce(credit,0)), 2) d
        FROM trans_detail GROUP BY fy_code, vtype, vno HAVING abs(d) >= 1`);
      return rows.map((r) => ({ key: `${r.fy}|${r.vtype}|${r.vno}`, label: `${r.vtype}-${r.vno} (FY ${r.fy}) is off by ${fmtMoney(Math.abs(n(r.d)))}`, href: "/vouchers" }));
    },
  },
  {
    id: "coa_missing",
    title: "Ledger amounts on account codes that aren't in the Chart of Accounts",
    severity: "high",
    page: "/accounts",
    advice: "No report can name these accounts, so the money is hidden. Add the code to the chart or move the entry to the right account.",
    run: async () => {
      const rows = await db.all<{ code: string; bal: number }>(sql`
        SELECT d.acc_code code, round(sum(coalesce(d.debit,0) - coalesce(d.credit,0)), 2) bal FROM trans_detail d
        WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts c WHERE c.code = d.acc_code) GROUP BY d.acc_code`);
      return rows.map((r) => ({ key: r.code, label: `${r.code} — ${fmtMoney(Math.abs(n(r.bal)))} ${n(r.bal) < 0 ? "Cr" : "Dr"}`, href: `/ledger?account=${encodeURIComponent(r.code)}` }));
    },
  },
  {
    id: "iwb_unposted",
    title: "Warped beam bills not in the ledger",
    severity: "high",
    page: "/inventory/warped-beam",
    advice: "Pick both Beam Receiving From (sizing party) and Bm Sale Party, check the grid Amount, then save the bill.",
    run: async () => {
      const rows = await db.all<{ id: number; lv: number; set: string | null; from: string | null; sale: string | null; amt: number }>(sql`
        SELECT w.id, w.lv_no lv, (SELECT min(l.set_no) FROM int_warped_beam_receiving_line l WHERE l.receiving_id = w.id) "set",
          w.beam_receiving_from "from", w.bm_sale_party sale, coalesce(w.total_amount,0) amt
        FROM int_warped_beam_receiving w
        WHERE NOT EXISTS (SELECT 1 FROM trans_main t WHERE t.vtype = 'EXT' AND t.vno = w.lv_no)
        ORDER BY w.v_date DESC, w.id DESC`);
      return rows.map((r) => {
        const missing = [!s(r.from).trim() && "sizing party", !s(r.sale).trim() && "Bm Sale Party", n(r.amt) <= 0 && "grid amount"].filter(Boolean);
        return { key: String(r.id), label: `LV ${r.lv}${r.set ? ` · ${r.set}` : ""} — ${missing.length ? `missing ${missing.join(", ")}` : "re-save to post"}`, href: `/inventory/warped-beam?id=${r.id}` };
      });
    },
  },
  {
    id: "pp_unposted",
    title: "Pakki Parchis with a sale party but no ledger entry",
    severity: "high",
    page: "/external/grey/packi-parchi",
    advice: "Open the parchi and save it again so the GPV posts.",
    run: async () => {
      const rows = await db.all<{ id: number; vno: string }>(sql`
        SELECT p.id, p.v_no vno FROM ext_packi_parchi p
        WHERE trim(coalesce(p.sale_party,'')) <> '' AND NOT EXISTS (SELECT 1 FROM trans_main t WHERE t.vtype = 'GPV' AND t.vno = CAST(substr(p.v_no, 4) AS INTEGER))`);
      return rows.map((r) => ({ key: String(r.id), label: `${r.vno} has no GPV posting`, href: `/external/grey/packi-parchi?id=${r.id}` }));
    },
  },
  {
    id: "gd_unposted",
    title: "Grey despatches with an amount but no ledger entry",
    severity: "high",
    page: "/inventory/grey-despatch",
    advice: "Open the despatch and save it again so the GDP posts.",
    run: async () => {
      const rows = await db.all<{ id: number; vno: string; lno: number }>(sql`
        SELECT g.id, g.v_no vno, g.l_no lno FROM int_grey_despatch g
        WHERE coalesce(g.amt_tot, g.amnt, 0) > 0 AND NOT EXISTS (SELECT 1 FROM trans_main t WHERE t.vtype = 'GDP' AND t.vno = g.l_no)`);
      return rows.map((r) => ({ key: String(r.id), label: `${r.vno} (L.No ${r.lno}) has no GDP posting`, href: `/inventory/grey-despatch?id=${r.id}` }));
    },
  },
  {
    id: "adv_overdue",
    title: "Advance cheques past their date, not cleared or bounced",
    severity: "high",
    page: "/finance/advance-cheque",
    advice: "Mark each one Clear or Bounce once the bank statement shows it.",
    run: async (today) =>
      pendingAdvanceCheques(await advanceLines(today))
        .filter((c) => c.chqDate && c.chqDate < today)
        .sort((a, b) => s(a.chqDate).localeCompare(s(b.chqDate)))
        .map((c) => ({ key: c.chqNo, label: `CHQ #${c.chqNo} dated ${c.chqDate} — ${fmtMoney(c.amount)}`, href: "/finance/advance-cheque?pending=1" })),
  },
  {
    id: "adv_due",
    title: "Advance cheques due in the next 3 days",
    severity: "medium",
    page: "/finance/advance-cheque",
    advice: "Make sure the bank account has cover for these.",
    run: async (today) => {
      const until = addDays(today, 3);
      return pendingAdvanceCheques(await advanceLines(today))
        .filter((c) => c.chqDate && c.chqDate >= today && c.chqDate <= until)
        .sort((a, b) => s(a.chqDate).localeCompare(s(b.chqDate)))
        .map((c) => ({ key: c.chqNo, label: `CHQ #${c.chqNo} due ${c.chqDate} — ${fmtMoney(c.amount)}`, href: "/finance/advance-cheque?upcoming=3" }));
    },
  },
  {
    id: "loom_no_production",
    title: "Running looms with no production for 3+ days",
    severity: "medium",
    page: "/inventory/daily-production",
    advice: "Either production wasn't entered, or the beam is finished and its L-ROLL / EMPTY was never marked.",
    run: async (today) => {
      const cutoff = addDays(today, -3);
      const rows = await db.all<{ shed: string; loom: number; beam: string; last: string | null }>(sql`
        SELECT l.shed, l.loom_no loom, l.current_beam beam,
          (SELECT max(p.v_date) FROM int_daily_production_set ps JOIN int_daily_production p ON p.id = ps.production_id
            WHERE p.shed_no = l.shed AND ps.loom_no = l.loom_no) last
        FROM looms l WHERE trim(coalesce(l.current_beam,'')) <> ''`);
      return rows
        .filter((r) => s(r.last) < cutoff)
        .sort((a, b) => s(a.last).localeCompare(s(b.last)))
        .map((r) => ({ key: `${r.shed}|${r.loom}`, label: `Shed ${r.shed} loom ${r.loom} (${r.beam}) — ${r.last ? `last production ${r.last}` : "never produced"}`, href: "/inventory/daily-production" }));
    },
  },
  {
    id: "shed_no_production",
    title: "Sheds with no production entered since the day before yesterday",
    severity: "medium",
    page: "/inventory/daily-production",
    advice: "Production is entered the next day — enter the missing day's vouchers.",
    run: async (today) => {
      const cutoff = addDays(today, -1);
      const rows = await db.all<{ shed: string; last: string | null }>(sql`
        SELECT l.shed, (SELECT max(p.v_date) FROM int_daily_production p WHERE p.shed_no = l.shed) last
        FROM looms l WHERE trim(coalesce(l.current_beam,'')) <> '' GROUP BY l.shed`);
      return rows.filter((r) => s(r.last) < cutoff).map((r) => ({ key: s(r.shed), label: `Shed ${r.shed} — last production ${r.last ?? "never"}`, href: "/inventory/daily-production" }));
    },
  },
  {
    id: "jv_wrong_fy",
    title: "Journal vouchers sitting in the wrong fiscal year",
    severity: "medium",
    page: "/finance/jv",
    advice: "Open the JV and save it; it moves to the fiscal year of its date.",
    run: async () => {
      const rows = await db.all<{ id: number; vno: number; fy: string; vdate: string }>(sql`
        SELECT m.id, m.vno, m.fy_code fy, m.vdate FROM trans_main m JOIN fiscal_years f ON f.code = m.fy_code
        WHERE m.vtype = 'JV' AND (m.vdate < f.start_date OR m.vdate > f.end_date)`);
      return rows.map((r) => ({ key: String(r.id), label: `JV-${r.vno} dated ${r.vdate} is in FY ${r.fy}`, href: `/finance/jv?id=${r.id}&fy=${encodeURIComponent(r.fy)}` }));
    },
  },
  {
    id: "accrual_missing",
    title: "Monthly accruals not booked (salaries, utility bills, rent…)",
    severity: "high",
    page: "/finance/jv",
    advice: "Book the month's accrual JV: Dr the expense / Cr the accrued account, for the bill or salary amount.",
    run: async (today) => {
      const out: Omit<IssueItem, "days">[] = [];
      for (const [code, lines] of byAccount(await accrualLines())) {
        const missing = missingAccrualMonths(lines, today);
        if (missing.length) out.push({ key: code, label: `${lines[0].name} — ${missing.map(monthName).join(", ")} not accrued`, href: `/ledger?account=${encodeURIComponent(code)}` });
      }
      return out;
    },
  },
  {
    id: "accrual_overpaid",
    title: "Accrued accounts paid more than was accrued",
    severity: "medium",
    page: "/ledger",
    advice: "Payments went out with no accrual behind them, so the expense is missing from the books. Book the accrual JV for those months.",
    run: async (today) => {
      const out: Omit<IssueItem, "days">[] = [];
      for (const [code, lines] of byAccount(await accrualLines())) {
        // A missing month is already its own item; payments before the first accrual are go-live carry-over.
        if (missingAccrualMonths(lines, today).length) continue;
        const first = lines.findIndex((l) => l.cr > 0);
        const bal = Math.round(lines.slice(Math.max(first, 0)).reduce((a, l) => a + l.cr - l.dr, 0));
        if (bal <= -1) out.push({ key: code, label: `${lines[0].name} — ${fmtMoney(-bal)} paid beyond the accruals`, href: `/ledger?account=${encodeURIComponent(code)}` });
      }
      return out;
    },
  },
  {
    id: "accrual_unpaid",
    title: "Accrued bills / salaries still unpaid after 35 days",
    severity: "medium",
    page: "/ledger",
    advice: "Pay it, or check whether the accrual was booked twice.",
    run: async (today) => {
      const out: Omit<IssueItem, "days">[] = [];
      const cutoff = addDays(today, -35);
      for (const [code, lines] of byAccount(await accrualLines())) {
        // FIFO: payments clear the oldest accruals first.
        const open: { date: string; left: number }[] = [];
        let credit = 0;
        for (const l of lines) {
          if (l.cr > 0) open.push({ date: l.vdate, left: l.cr });
          let pay = l.dr;
          while (pay > 0.005 && open.length) {
            const take = Math.min(pay, open[0].left);
            open[0].left -= take; pay -= take;
            if (open[0].left <= 0.005) open.shift();
          }
          credit += pay;
        }
        const old = open.filter((o) => o.date < cutoff && o.left >= 1);
        if (old.length && credit < 0.005) {
          const amt = old.reduce((a, o) => a + o.left, 0);
          out.push({ key: code, label: `${lines[0].name} — ${fmtMoney(amt)} accrued ${old[0].date}, not paid`, href: `/ledger?account=${encodeURIComponent(code)}` });
        }
      }
      return out;
    },
  },
  {
    id: "dami_unlinked",
    title: "Dami slips not linked to a Pakki Parchi",
    severity: "medium",
    page: "/inventory/grey-despatch-dami",
    advice: "Open the slip and link its Pakki Parchi.",
    run: async () => {
      const rows = await db.all<{ id: number; vno: string; party: string | null; vdate: string | null }>(sql`
        SELECT id, v_no vno, coalesce(sale_party, party) party, v_date vdate FROM int_grey_despatch_dami WHERE pakki_parchi_id IS NULL ORDER BY v_date`);
      return rows.map((r) => ({ key: String(r.id), label: `${r.vno} · ${r.vdate ?? ""}${r.party ? ` · ${r.party}` : ""}`, href: `/inventory/grey-despatch-dami?id=${r.id}` }));
    },
  },
  {
    id: "yarn_receipt_unlinked",
    title: "Yarn receipts not linked to a yarn sale / purchase voucher",
    severity: "low",
    page: "/inventory/yarn-receipt",
    advice: "Open the receipt and pick the YSV / YPV the yarn came against.",
    run: async () => {
      const rows = await db.all<{ id: number; vno: string; party: string | null; vdate: string | null }>(sql`
        SELECT id, v_no vno, party, v_date vdate FROM int_yarn_receipt WHERE trim(coalesce(pur_cont_no,'')) = '' ORDER BY v_date`);
      return rows.map((r) => ({ key: String(r.id), label: `${r.vno} · ${r.vdate ?? ""}${r.party ? ` · ${r.party}` : ""}`, href: `/inventory/yarn-receipt?id=${r.id}` }));
    },
  },
  {
    id: "ysv_blank_lines",
    title: "Yarn sale lines with only a remark (no qty, no lbs)",
    severity: "low",
    page: "/external/yarn/sale",
    advice: "Leftover blank rows from browser autofill. Clear the row on the voucher and save.",
    run: async () => {
      const rows = await db.all<{ vid: number; n: number }>(sql`
        SELECT voucher_id vid, count(*) n FROM ext_yarn_sal_voucher_line
        WHERE coalesce(qty,0) = 0 AND coalesce(lbs,0) = 0 AND trim(coalesce(remarks,'')) <> '' GROUP BY voucher_id`);
      return rows.map((r) => ({ key: String(r.vid), label: `Voucher #${r.vid} — ${r.n} blank line${n(r.n) > 1 ? "s" : ""}`, href: `/external/yarn/sale?id=${r.vid}` }));
    },
  },
];

const ITEM_CAP = 500;

async function runOne(c: Check, today: string): Promise<CheckResult | null> {
  try {
    const items = (await c.run(today)).slice(0, ITEM_CAP);
    return { id: c.id, title: c.title, severity: c.severity, page: c.page, advice: c.advice, items };
  } catch (e) {
    console.error(`muse check ${c.id} failed`, e);
    return null;
  }
}

/* ---------------- issue log: how long each problem has been open, what got fixed ---------------- */

let logReady: Promise<void> | null = null;
function ensureIssueLog(): Promise<void> {
  logReady ??= db
    .run(sql`CREATE TABLE IF NOT EXISTS muse_issues (
      key TEXT PRIMARY KEY, check_id TEXT NOT NULL, label TEXT NOT NULL, href TEXT,
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, resolved_on TEXT)`)
    .then(() => db.run(sql`CREATE INDEX IF NOT EXISTS ix_muse_issues_check ON muse_issues(check_id, resolved_on)`))
    .then(() => undefined)
    .catch((e) => { logReady = null; throw e; });
  return logReady;
}

/** Records what is open now, re-opens what came back, and stamps what disappeared as fixed today. */
async function recordIssues(results: CheckResult[], today: string): Promise<Map<string, string>> {
  await ensureIssueLog();
  for (const r of results) {
    for (const it of r.items) {
      await db.run(sql`INSERT INTO muse_issues (key, check_id, label, href, first_seen, last_seen) VALUES (${`${r.id}:${it.key}`}, ${r.id}, ${it.label}, ${it.href}, ${today}, ${today})
        ON CONFLICT(key) DO UPDATE SET label = excluded.label, href = excluded.href, last_seen = excluded.last_seen,
          first_seen = CASE WHEN muse_issues.resolved_on IS NULL THEN muse_issues.first_seen ELSE excluded.first_seen END, resolved_on = NULL`);
    }
    if (r.items.length >= ITEM_CAP) continue;
    const open = r.items.map((it) => `${r.id}:${it.key}`);
    await db.run(open.length
      ? sql`UPDATE muse_issues SET resolved_on = ${today} WHERE check_id = ${r.id} AND resolved_on IS NULL AND key NOT IN (${sql.join(open.map((k) => sql`${k}`), sql`, `)})`
      : sql`UPDATE muse_issues SET resolved_on = ${today} WHERE check_id = ${r.id} AND resolved_on IS NULL`);
  }
  const rows = await db.all<{ key: string; first_seen: string }>(sql`SELECT key, first_seen FROM muse_issues WHERE resolved_on IS NULL`);
  return new Map(rows.map((x) => [x.key, x.first_seen]));
}

const dayDiff = (from: string, to: string) => Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000));

/* ---------------- running them ---------------- */

const TTL = 3 * 60_000;
let cache: { at: number; day: string; results: CheckResult[] } | null = null;
let inflight: Promise<CheckResult[]> | null = null;

/**
 * Every check for the whole mill, at most once every 3 minutes per server
 * instance (the briefing is opened on many pages). Page hints use `checksForPage`,
 * which is always fresh so a fix shows the moment the record is saved.
 */
export async function allChecks(today: string): Promise<CheckResult[]> {
  if (cache && cache.day === today && Date.now() - cache.at < TTL) return cache.results;
  inflight ??= (async () => {
    const results = (await Promise.all(CHECKS.map((c) => runOne(c, today)))).filter((r): r is CheckResult => !!r);
    try {
      const since = await recordIssues(results, today);
      for (const r of results) for (const it of r.items) {
        const first = since.get(`${r.id}:${it.key}`);
        if (first) it.days = dayDiff(first, today);
      }
    } catch (e) {
      console.error("muse issue log failed", e);
    }
    cache = { at: Date.now(), day: today, results };
    return results;
  })().finally(() => { inflight = null; });
  return inflight;
}

type Who = { roleName: string; allowedModules?: string[] | null };

/** The checks this user's menu lets them see, with at least one open item. */
export async function checksFor(who: Who, today: string): Promise<CheckResult[]> {
  return (await allChecks(today)).filter((r) => r.items.length && canAccess(who, r.page));
}

/** Fresh run of the checks that belong to one page (live hints). */
export async function checksForPage(who: Who, pathname: string, today: string): Promise<CheckResult[]> {
  const mine = CHECKS.filter((c) => c.page === pathname && canAccess(who, c.page));
  return (await Promise.all(mine.map((c) => runOne(c, today)))).filter((r): r is CheckResult => !!r && r.items.length > 0);
}

export type FixStats = { fixed7: number; open: number; oldestDays: number; avgFixDays: number | null };

/** How problems are being handled: fixed in the last 7 days, still open, oldest, average days to fix (last 30 days). */
export async function fixStats(checkIds: string[], today: string): Promise<FixStats> {
  const empty = { fixed7: 0, open: 0, oldestDays: 0, avgFixDays: null };
  if (!checkIds.length) return empty;
  try {
    await ensureIssueLog();
    const ids = sql.join(checkIds.map((i) => sql`${i}`), sql`, `);
    const [row] = await db.all<{ fixed7: number; open: number; oldest: string | null }>(sql`
      SELECT sum(CASE WHEN resolved_on >= ${addDays(today, -7)} THEN 1 ELSE 0 END) fixed7,
        sum(CASE WHEN resolved_on IS NULL THEN 1 ELSE 0 END) open,
        min(CASE WHEN resolved_on IS NULL THEN first_seen END) oldest
      FROM muse_issues WHERE check_id IN (${ids})`);
    const fixedRows = await db.all<{ f: string; r: string }>(sql`
      SELECT first_seen f, resolved_on r FROM muse_issues WHERE check_id IN (${ids}) AND resolved_on >= ${addDays(today, -30)}`);
    const avg = fixedRows.length ? Math.round((fixedRows.reduce((a, x) => a + dayDiff(x.f, x.r), 0) / fixedRows.length) * 10) / 10 : null;
    return { fixed7: n(row?.fixed7), open: n(row?.open), oldestDays: row?.oldest ? dayDiff(row.oldest, today) : 0, avgFixDays: avg };
  } catch {
    return empty;
  }
}
