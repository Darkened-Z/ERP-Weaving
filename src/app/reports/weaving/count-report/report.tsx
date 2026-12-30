import { Shell } from "@/components/shell";
import { PrintButton } from "@/components/print-button";
import { ExcelExportButton } from "@/components/excel-export-button";
import { Combobox } from "@/components/combobox";
import { db, schema } from "@/db";
import { and, gte, lte, sql, eq } from "drizzle-orm";
import { fmt, fmt2, escLike, sixMonthsAgo, todayIso, partyByNameOptions, yarnCountOptions } from "../../_shared";
import { DateBox } from "@/components/date-box";
import { closedPartyCounts } from "@/lib/closed-party-counts";

// WEAVING COUNTS ACCOUNTS — party × count. Seed = yarn sold to the party
// (ext_yarn_sal_voucher, the "Yarn Sale Register"); Consumed = the yarn the
// packi-parchi conversions used for that party+count (ext_packi_parchi_count);
// Balance = Seed − Consumed. Each count links to its detail ledger.
//
// One implementation, rendered at more than one route: the mill reads the same
// figures as a SALE report and (later) as a CONVERSION one, and the difference
// belongs in the title and the nav, not in a second copy of the query.
export async function CountsAccountsReport({
  searchParams,
  title = "Weaving Counts Accounts Report",
  navKey = "w-count-report",
  partyScope = "activity",
}: {
  searchParams: Promise<{ from?: string; to?: string; party?: string; count?: string }>;
  /**
   * Which parties the report is about.
   *
   * "activity" (default) lists whoever actually moved yarn in the period.
   * "grey-sale-contract" / "grey-conv-contract" show every party that has
   * counts set up in Party Counts, crossed with those counts — a party
   * appears even when no yarn has moved yet.
   */
  partyScope?: "activity" | "grey-sale-contract" | "grey-conv-contract";
  title?: string;
  navKey?: string;
}) {
  const p = await searchParams;
  const from = p.from?.trim() || sixMonthsAgo();
  const to = p.to?.trim() || todayIso();
  const party = p.party?.trim() ?? "";
  const count = p.count?.trim() ?? "";

  const [partyOpts, countOpts, allCounts, closed] = await Promise.all([
    partyByNameOptions(),
    yarnCountOptions(),
    db.select().from(schema.yarnCounts),
    closedPartyCounts(),
  ]);
  const descByCode = new Map(
    allCounts.map((c) => [c.countCode, c.description ?? ""]),
  );
  const blendByCode = new Map(
    allCounts.map((c) => [c.countCode, c.type ?? ""]),
  );

  // Seed — yarn sold to the party, by party + count.
  const seedConds = [gte(schema.extYarnSalVoucher.vDate, from), lte(schema.extYarnSalVoucher.vDate, to)];
  if (party) { const pat = `%${escLike(party)}%`; seedConds.push(sql`${schema.extYarnSalVoucher.party} LIKE ${pat} ESCAPE '\\'`); }
  if (count) seedConds.push(eq(schema.extYarnSalVoucherLine.count, count));
  const seedAgg = await db
    .select({
      party: schema.extYarnSalVoucher.party,
      count: schema.extYarnSalVoucherLine.count,
      // Bags DERIVED at 100 lbs to a bag. The stored bag column is blank on every
      // live sale row, which is why this column read 0 all the way down.
      bags: sql<number>`coalesce(sum(${schema.extYarnSalVoucherLine.lbs}), 0) / 100.0`,
      lbs: sql<number>`coalesce(sum(${schema.extYarnSalVoucherLine.lbs}), 0)`,
      amt: sql<number>`coalesce(sum(${schema.extYarnSalVoucherLine.amt}), 0)`,
    })
    .from(schema.extYarnSalVoucherLine)
    .innerJoin(schema.extYarnSalVoucher, eq(schema.extYarnSalVoucherLine.voucherId, schema.extYarnSalVoucher.id))
    .where(and(...seedConds))
    .groupBy(schema.extYarnSalVoucher.party, schema.extYarnSalVoucherLine.count);

  // Purchase side (owner 2026-12-30): the mirror of the sale side. We SEND the
  // weaver yarn (yarn sale) and the cloth it returns, booked in Grey Purchase In
  // Stock, is what consumed it. On the sale side the customer's yarn comes in on
  // the purchase book and Pakki Parchi consumes it.
  const purchaseSide = partyScope === "grey-conv-contract";

  // Consumed — by party + count.
  const consConds = [gte(schema.extPackiParchi.vDate, from), lte(schema.extPackiParchi.vDate, to)];
  if (party) { const pat = `%${escLike(party)}%`; consConds.push(sql`${schema.extPackiParchi.saleParty} LIKE ${pat} ESCAPE '\\'`); }
  if (count) consConds.push(eq(schema.extPackiParchiCount.code, count));
  const stockConds = [
    eq(schema.extGodownStock.type, "STOCK"),
    gte(schema.extGodownStock.vDate, from),
    lte(schema.extGodownStock.vDate, to),
  ];
  if (party) { const pat = `%${escLike(party)}%`; stockConds.push(sql`${schema.extGodownStock.purchaseParty} LIKE ${pat} ESCAPE '\\'`); }
  if (count) stockConds.push(eq(schema.extGodownStockCount.code, count));
  const consAgg = purchaseSide ? await db
    .select({
      party: schema.extGodownStock.purchaseParty,
      count: schema.extGodownStockCount.code,
      lbs: sql<number>`coalesce(sum(${schema.extGodownStockCount.totLbs}), 0)`,
    })
    .from(schema.extGodownStockCount)
    .innerJoin(schema.extGodownStock, eq(schema.extGodownStockCount.stockId, schema.extGodownStock.id))
    .where(and(...stockConds))
    .groupBy(schema.extGodownStock.purchaseParty, schema.extGodownStockCount.code) : await db
    .select({
      party: schema.extPackiParchi.saleParty,
      count: schema.extPackiParchiCount.code,
      lbs: sql<number>`coalesce(sum(${schema.extPackiParchiCount.totLbs}), 0)`,
    })
    .from(schema.extPackiParchiCount)
    .innerJoin(schema.extPackiParchi, eq(schema.extPackiParchiCount.parchiId, schema.extPackiParchi.id))
    .where(and(...consConds))
    .groupBy(schema.extPackiParchi.saleParty, schema.extPackiParchiCount.code);

  // Yarn also reaches a party through the PURCHASE side — a return comes back
  // that way — so Total Lbs is purchase minus sale, both books netted.
  //
  // The two were shown as their own columns for a while. They are not printed
  // any more: on a normal row the purchase figure simply repeats Total Lbs and
  // the sale column sits at zero, which reads as the same number twice. The
  // mill's own sheet carries Total / Bags / Bal / Rate / Amount and nothing
  // else. The split still drives the total; it is just not a column.
  const purConds = [gte(schema.extYarnPurVoucher.vDate, from), lte(schema.extYarnPurVoucher.vDate, to)];
  if (party) { const pat = `%${escLike(party)}%`; purConds.push(sql`${schema.extYarnPurVoucher.party} LIKE ${pat} ESCAPE '\\'`); }
  if (count) purConds.push(eq(schema.extYarnPurVoucherLine.count, count));
  const purAgg = await db
    .select({
      party: schema.extYarnPurVoucher.party,
      count: schema.extYarnPurVoucherLine.count,
      lbs: sql<number>`coalesce(sum(${schema.extYarnPurVoucherLine.lbs}), 0)`,
      amt: sql<number>`coalesce(sum(${schema.extYarnPurVoucherLine.lbs} * ${schema.extYarnPurVoucherLine.rate}), 0)`,
    })
    .from(schema.extYarnPurVoucherLine)
    .innerJoin(schema.extYarnPurVoucher, eq(schema.extYarnPurVoucherLine.voucherId, schema.extYarnPurVoucher.id))
    .where(and(...purConds))
    .groupBy(schema.extYarnPurVoucher.party, schema.extYarnPurVoucherLine.count);

  type Row = { party: string; count: string; desc: string; blend: string; purLbs: number; salLbs: number; totalLbs: number; bags: number; consumedLbs: number; balLbs: number; rate: number; amount: number };
  // Conversion-contract seed: every party on an external conversion contract,
  // crossed with the warp/weft counts on that contract.
  const scopedSeedRows: { party: string; count: string }[] = [];
  let scopedParties: Set<string> | null = null;
  if (partyScope === "grey-sale-contract" || partyScope === "grey-conv-contract") {
    const typeFilter = partyScope === "grey-sale-contract"
      ? sql`UPPER(COALESCE(${schema.extGreyConvContract.type}, '')) = 'SALE'`
      : sql`UPPER(COALESCE(${schema.extGreyConvContract.type}, 'CONV')) != 'SALE'`;
    const contracts = await db
      .select({ id: schema.extGreyConvContract.id, party: schema.extGreyConvContract.party })
      .from(schema.extGreyConvContract)
      .where(typeFilter);
    const contractIds = contracts.filter((c) => c.party).map((c) => c.id);
    const partyById = new Map(contracts.map((c) => [c.id, (c.party ?? "").trim()]));

    const warpRows = contractIds.length
      ? await db
          .select({ contractId: schema.extGreyConvWarp.contractId, count: schema.extGreyConvWarp.count })
          .from(schema.extGreyConvWarp)
      : [];
    const weftRows = contractIds.length
      ? await db
          .select({ contractId: schema.extGreyConvWeft.contractId, count: schema.extGreyConvWeft.count })
          .from(schema.extGreyConvWeft)
      : [];

    const partySet = new Set<string>();
    for (const c of contracts) {
      const pt = (c.party ?? "").trim();
      if (!pt) continue;
      if (party && !pt.toLowerCase().includes(party.toLowerCase())) continue;
      partySet.add(pt);
    }
    const seen = new Set<string>();
    for (const row of [...warpRows, ...weftRows]) {
      const pt = partyById.get(row.contractId) ?? "";
      const cc = (row.count ?? "").trim();
      if (!pt || !cc) continue;
      if (party && !pt.toLowerCase().includes(party.toLowerCase())) continue;
      if (count && cc !== count) continue;
      const k = `${pt}||${cc}`;
      if (seen.has(k)) continue;
      seen.add(k);
      scopedSeedRows.push({ party: pt, count: cc });
    }
    scopedParties = partySet;
  }

  const map = new Map<string, Row>();
  const key = (pt: string, c: string) => `${pt}||${c}`;
  const blank = (pt: string, c: string): Row => ({
    party: pt, count: c, desc: descByCode.get(c) ?? "", blend: blendByCode.get(c) ?? "",
    purLbs: 0, salLbs: 0, totalLbs: 0, bags: 0, consumedLbs: 0, balLbs: 0, rate: 0, amount: 0,
  });
  // Rate is what the BAGS WERE BOUGHT AT, so it is weighted over the purchase
  // book alone — a sale is yarn going out, not a second purchase at a new price.
  const purValueByKey = new Map<string, number>();
  const salValueByKey = new Map<string, number>();
  const valueByKey = new Map<string, number>();
  for (const sr of scopedSeedRows) map.set(key(sr.party, sr.count), blank(sr.party, sr.count));
  for (const s of seedAgg) {
    const pt = (s.party ?? "—").trim(), c = (s.count ?? "—").trim();
    const k = key(pt, c);
    const r = map.get(k) ?? blank(pt, c);
    r.salLbs += s.lbs;
    salValueByKey.set(k, (salValueByKey.get(k) ?? 0) + s.amt);
    valueByKey.set(k, (valueByKey.get(k) ?? 0) + s.amt);
    map.set(k, r);
  }
  for (const pu of purAgg) {
    const pt = (pu.party ?? "—").trim(), c = (pu.count ?? "—").trim();
    const k = key(pt, c);
    const r = map.get(k) ?? blank(pt, c);
    r.purLbs += pu.lbs;
    purValueByKey.set(k, (purValueByKey.get(k) ?? 0) + pu.amt);
    valueByKey.set(k, (valueByKey.get(k) ?? 0) + pu.amt);
    map.set(k, r);
  }
  for (const cs of consAgg) {
    const pt = (cs.party ?? "—").trim(), c = (cs.count ?? "—").trim();
    const k = key(pt, c);
    const r = map.get(k) ?? blank(pt, c);
    r.consumedLbs += cs.lbs;
    map.set(k, r);
  }
  for (const [k, r] of map) {
    // Purchase brings yarn IN, sale takes it OUT — the mill's own register shows
    // a sale as a negative bag figure and totals the two. In 500, out 100,
    // total 400. Adding them would have doubled a return instead of cancelling
    // the yarn it sent back.
    // On the purchase side it is the other way round: sent to the weaver less
    // returned, at the rate it was sent at.
    r.totalLbs = purchaseSide ? r.salLbs - r.purLbs : r.purLbs - r.salLbs;
    r.bags = r.totalLbs / 100;
    const sentLbs = purchaseSide ? r.salLbs : r.purLbs;
    const sentVal = (purchaseSide ? salValueByKey : purValueByKey).get(k) ?? 0;
    r.rate = sentLbs > 0 ? sentVal / sentLbs : 0;
  }
  // Outside the scope the mill asked for, a row is noise: the Sale report is
  // about the parties committed on a SALE contract, not everyone who happened
  // to move yarn.
  const rows = Array.from(map.values())
    .filter((r) => !scopedParties || scopedParties.has(r.party))
    // Closed in the masters = gone from the report: a party closed in the Chart
    // of Accounts, or one count of a party closed in Party Count.
    .filter((r) => !closed.isClosed(r.party, r.count))
    // A Party Count row whose count code does not resolve shows as "— — —" with
    // zeros the whole way across; it is a broken master row, not a figure.
    .filter((r) => r.count && r.count !== "—")
    // A count the party is set up with but has never moved is a master record,
    // not activity. Listing every one of them buried the handful that matter
    // under a page of zeros.
    .filter((r) => r.totalLbs !== 0 || r.consumedLbs !== 0);
  for (const r of rows) {
    r.balLbs = r.totalLbs - r.consumedLbs;
    r.amount = r.balLbs * r.rate || 0;
  }
  rows.sort((a, b) => a.party.localeCompare(b.party) || a.count.localeCompare(b.count));

  // Group by party for display (party header → count rows → party subtotal).
  const byParty = new Map<string, Row[]>();
  for (const r of rows) (byParty.get(r.party) ?? byParty.set(r.party, []).get(r.party)!).push(r);

  const grand = rows.reduce(
    (t, r) => ({ purLbs: t.purLbs + r.purLbs, salLbs: t.salLbs + r.salLbs, totalLbs: t.totalLbs + r.totalLbs, bags: t.bags + r.bags, consumedLbs: t.consumedLbs + r.consumedLbs, balLbs: t.balLbs + r.balLbs, amount: t.amount + r.amount }),
    { purLbs: 0, salLbs: 0, totalLbs: 0, bags: 0, consumedLbs: 0, balLbs: 0, amount: 0 }
  );

  // Bags open their own detail, the way L opens the count ledger: the yarn
  // movement behind the figure — every purchase that brought bags in and every
  // sale that took them out, for this party and count.
  const sideQs = purchaseSide ? "&side=purchase" : "";
  const bagsHref = (pt: string, c: string) =>
    `/reports/yarn/sale-register?party=${encodeURIComponent(pt)}&count=${encodeURIComponent(c)}&from=${from}&to=${to}${sideQs}`;
  const ledgerHref = (pt: string, c: string) =>
    `/reports/weaving/count-report/ledger?party=${encodeURIComponent(pt)}&count=${encodeURIComponent(c)}&from=${from}&to=${to}${sideQs}`;

  return (
    <Shell active={navKey}>
      <div className="animate-in">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between mb-6 gap-4 no-print">
          <div>
            <h1 className="page-title">{title}</h1>
            <p className="text-[13px] text-[var(--muted)] mt-2">
              {byParty.size} part{byParty.size === 1 ? "y" : "ies"} · {rows.length} count rows · {from} to {to}
            </p>
          </div>
          <div className="flex gap-2">
            <PrintButton />
            <ExcelExportButton
              rows={rows.map((r) => ({
                party: r.party, count: r.count, description: r.desc, blend: r.blend,
                totalLbs: Math.round(r.totalLbs), bags: r.bags,
                consumedLbs: Math.round(r.consumedLbs), balLbs: Math.round(r.balLbs),
                rate: Number(r.rate.toFixed(2)), amount: Math.round(r.amount),
              }))}
              columns={[
                { key: "party", label: "Party" },
                { key: "count", label: "Count" },
                { key: "description", label: "Count Desc" },
                { key: "blend", label: "Blend" },
                { key: "totalLbs", label: "Total Lbs" },
                { key: "bags", label: "Bags" },
                { key: "consumedLbs", label: "Consumed Lbs" },
                { key: "balLbs", label: "Bal Lbs" },
                { key: "rate", label: "Rate" },
                { key: "amount", label: "Amount" },
              ]}
              filename="weaving-count-report"
              sheetName="CountReport"
            />
          </div>
        </div>

        <form method="GET" action="" className="border border-black p-4 mb-6 grid grid-cols-1 sm:grid-cols-4 gap-4 no-print">
          <div>
            <label className="label block mb-1">Date From</label>
            <DateBox name="from" defaultValue={from} className="input-box mono" />
          </div>
          <div>
            <label className="label block mb-1">Date To</label>
            <DateBox name="to" defaultValue={to} className="input-box mono" />
          </div>
          <div>
            <label className="label block mb-1">Party</label>
            <Combobox name="party" options={partyOpts} defaultValue={party} placeholder="All parties" />
          </div>
          <div>
            <label className="label block mb-1">Count</label>
            <Combobox name="count" options={countOpts} defaultValue={count} placeholder="All counts" />
          </div>
          <div className="sm:col-span-4 flex gap-2">
            <button type="submit" className="btn btn-sm">Apply</button>
            <a href="?" className="btn btn-outline btn-sm">Clear</a>
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-[15px]" style={{ minWidth: 780 }}>
            <thead>
              <tr>
                <th className="text-left">Count Desc</th>
                <th className="no-print" style={{ width: 60 }}></th>
                <th className="text-right" style={{ width: 110 }}>Total Lbs</th>
                <th className="text-right" style={{ width: 90 }}>Bages</th>
                <th className="text-right" style={{ width: 110 }}>Bal Lbs</th>
                <th className="text-right" style={{ width: 80 }}>Rate</th>
                <th className="text-right" style={{ width: 120 }}>Amount</th>
              </tr>
            </thead>
            {rows.length === 0 ? (
              <tbody>
                <tr>
                  <td colSpan={7} className="text-center text-[var(--muted)] py-8">
                    {partyScope !== "activity" && (scopedParties?.size ?? 0) === 0
                      ? "No parties found in Conversion Contracts. Add a conversion contract with warp/weft counts first."
                      : "No count activity in period"}
                  </td>
                </tr>
              </tbody>
            ) : (
                Array.from(byParty.entries()).map(([pt, prows]) => {
                  const sub = prows.reduce(
                    (t, r) => ({ purLbs: t.purLbs + r.purLbs, salLbs: t.salLbs + r.salLbs, totalLbs: t.totalLbs + r.totalLbs, bags: t.bags + r.bags, consumedLbs: t.consumedLbs + r.consumedLbs, balLbs: t.balLbs + r.balLbs, amount: t.amount + r.amount }),
                    { purLbs: 0, salLbs: 0, totalLbs: 0, bags: 0, consumedLbs: 0, balLbs: 0, amount: 0 }
                  );
                  return (
                    <tbody key={pt}>
                      <tr className="bg-slate-900 text-white print:bg-transparent print:!text-black print:border-y-2 print:border-black font-bold">
                        <td className="font-bold text-[16px] px-3 py-2" colSpan={2}>
                          {pt}
                          <a
                            href={`/external/reports/grey-register/conv-ledger?party=${encodeURIComponent(pt)}&from=${from}&to=${to}`}
                            className="ml-4 text-[13px] font-semibold no-print px-2 py-0.5 rounded"
                            style={{ background: "#2563eb", color: "#fff" }}
                          >
                            Conv Lgr
                          </a>
                          <a
                            href={`/reports/yarn/sale-register?party=${encodeURIComponent(pt)}&from=${from}&to=${to}${sideQs}`}
                            className="ml-2 text-[13px] font-semibold no-print px-2 py-0.5 rounded"
                            style={{ background: "#059669", color: "#fff" }}
                          >
                            Yarn Reg
                          </a>
                          <span className="ml-4 text-[18px] font-bold">{prows.length}</span>
                        </td>
                        <td className="mono text-right px-2 font-bold">{fmt(sub.totalLbs)}</td>
                        <td className="mono text-right px-2 font-bold">{fmt(sub.bags)}</td>
                        <td className="mono text-right px-2 font-bold">{fmt(sub.balLbs)}</td>
                        <td></td>
                        <td className="mono text-right px-2 font-bold">{fmt(sub.amount)}</td>
                      </tr>
                      {prows.map((r) => (
                        <tr key={r.count} className="border-b border-[var(--border-light)]">
                          <td className="px-3 py-1.5">
                            <span className="mono text-[12px] text-[var(--muted)]">{r.count}</span>
                            <span className="ml-2 font-bold">{r.desc || ""}</span>
                            {r.blend ? <span className="ml-2 font-bold">{r.blend}</span> : null}
                          </td>
                          <td className="no-print whitespace-nowrap text-center">
                            <a href={bagsHref(r.party, r.count)} className="btn btn-outline btn-xs" title="Bags">B</a>
                            <a href={ledgerHref(r.party, r.count)} className="btn btn-outline btn-xs ml-0.5" title="Ledger">L</a>
                          </td>
                          <td className="mono text-right px-2">{fmt(r.totalLbs)}</td>
                          <td className="mono text-right px-2">
                            {r.bags !== 0 ? (
                              <a href={bagsHref(r.party, r.count)} className="underline" title="Bags detail">{fmt(r.bags)}</a>
                            ) : fmt(r.bags)}
                          </td>
                          <td className="mono text-right px-2 font-bold">{fmt(r.balLbs)}</td>
                          <td className="mono text-right px-2">{fmt2(r.rate)}</td>
                          <td className="mono text-right px-2">{fmt(r.amount)}</td>
                        </tr>
                      ))}
                      <tr style={{ borderTop: "1px solid #cbd5e1", fontWeight: 700 }}>
                        <td className="px-3">Party Total</td>
                        <td className="no-print"></td>
                        <td className="mono text-right px-2">{fmt(sub.totalLbs)}</td>
                        <td className="mono text-right px-2">
                          {sub.bags !== 0 ? (
                            <a
                              href={`/reports/yarn/sale-register?party=${encodeURIComponent(pt)}&from=${from}&to=${to}${sideQs}`}
                              className="underline"
                              title="Open this party's yarn register — all counts"
                            >
                              {fmt(sub.bags)}
                            </a>
                          ) : (
                            fmt(sub.bags)
                          )}
                        </td>
                        <td className="mono text-right px-2">{fmt(sub.balLbs)}</td>
                        <td></td>
                        <td className="mono text-right px-2">{fmt(sub.amount)}</td>
                      </tr>
                    </tbody>
                  );
                })
              )}
            {rows.length > 0 && (
              <tfoot>
                <tr style={{ borderTop: "2px solid black", fontWeight: 700 }}>
                  <td className="px-3">Grand Total</td>
                  <td className="no-print"></td>
                  <td className="mono text-right px-2">{fmt(grand.totalLbs)}</td>
                  <td className="mono text-right px-2">{fmt(grand.bags)}</td>
                  <td className="mono text-right px-2">{fmt(grand.balLbs)}</td>
                  <td></td>
                  <td className="mono text-right px-2">{fmt(grand.amount)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </Shell>
  );
}
