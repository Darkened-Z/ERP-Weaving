import { Shell } from "@/components/shell";
import { PrintButton } from "@/components/print-button";
import { db, schema } from "@/db";
import { and, gte, lte, sql, eq, inArray } from "drizzle-orm";
import { fmt, fmt2, escLike, sixMonthsAgo, todayIso } from "../../../_shared";
import { countLabelMap, normQuality, richConstruction } from "@/lib/grey-quality";
import { ContractImageGallery } from "@/components/contract-image-gallery";

export const dynamic = "force-dynamic";

// Lbs/M figures are small fractions (e.g. 0.2085) — show 4 decimals.
const fmt4 = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 4 }).format(n);
const fmtMeters = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

// Detail ledger for one party + count: the seed (yarn sold to the party) vs every
// packi-parchi conversion that consumed that count (warp/weft lbs, than, meters,
// rate), with a Seed / Consumed / Balance summary. Mirrors the Oracle count ledger.
export default async function WeavingCountLedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ party?: string; count?: string; from?: string; to?: string; side?: string }>;
}) {
  const p = await searchParams;
  const party = p.party?.trim() ?? "";
  const count = p.count?.trim() ?? "";
  const from = p.from?.trim() || sixMonthsAgo();
  const to = p.to?.trim() || todayIso();
  // side=purchase: a weaver we send yarn to; the lots are Grey Purchase In Stock.
  const purchaseSide = p.side === "purchase";
  const pat = `%${escLike(party)}%`;

  const countMeta = count
    ? (await db.select().from(schema.yarnCounts).where(eq(schema.yarnCounts.countCode, count)))[0]
    : undefined;

  // Seed — yarn sold to this party for this count.
  const seedRow = party
    ? (
        await db
          .select({
            bags: sql<number>`coalesce(sum(coalesce(nullif(${schema.extYarnSalVoucherLine.bag}, 0), ${schema.extYarnSalVoucherLine.qty}, 0)), 0)`,
            lbs: sql<number>`coalesce(sum(${schema.extYarnSalVoucherLine.lbs}), 0)`,
            amt: sql<number>`coalesce(sum(${schema.extYarnSalVoucherLine.amt}), 0)`,
          })
          .from(schema.extYarnSalVoucherLine)
          .innerJoin(schema.extYarnSalVoucher, eq(schema.extYarnSalVoucherLine.voucherId, schema.extYarnSalVoucher.id))
          .where(and(
            sql`${schema.extYarnSalVoucher.party} LIKE ${pat} ESCAPE '\\'`,
            eq(schema.extYarnSalVoucherLine.count, count),
            gte(schema.extYarnSalVoucher.vDate, from),
            lte(schema.extYarnSalVoucher.vDate, to),
          ))
      )[0]
    : undefined;
  // Yarn reaches the party on the PURCHASE book too, and a sale takes it back
  // out — the mill's own register prints the sale as a negative bag figure and
  // nets the column. So Send is purchase minus sale, and the rate is what the
  // bags were bought at.
  const purRow = party
    ? (
        await db
          .select({
            lbs: sql<number>`coalesce(sum(${schema.extYarnPurVoucherLine.lbs}), 0)`,
            amt: sql<number>`coalesce(sum(${schema.extYarnPurVoucherLine.lbs} * ${schema.extYarnPurVoucherLine.rate}), 0)`,
          })
          .from(schema.extYarnPurVoucherLine)
          .innerJoin(schema.extYarnPurVoucher, eq(schema.extYarnPurVoucherLine.voucherId, schema.extYarnPurVoucher.id))
          .where(and(
            sql`${schema.extYarnPurVoucher.party} LIKE ${pat} ESCAPE '\\'`,
            eq(schema.extYarnPurVoucherLine.count, count),
            gte(schema.extYarnPurVoucher.vDate, from),
            lte(schema.extYarnPurVoucher.vDate, to),
          ))
      )[0]
    : undefined;
  const purLbs = purRow?.lbs ?? 0;
  const purAmt = purRow?.amt ?? 0;
  const salLbs = seedRow?.lbs ?? 0;
  const seedLbs = purchaseSide ? salLbs - purLbs : purLbs - salLbs;
  // Bags DERIVED at 100 lbs to a bag — the stored bag column is blank on live rows,
  // which is why Send read 0.00 bags next to a real lbs figure.
  const seedBags = seedLbs / 100;
  const sentLbs = purchaseSide ? salLbs : purLbs;
  const seedRate = sentLbs > 0 ? (purchaseSide ? seedRow?.amt ?? 0 : purAmt) / sentLbs : 0;
  const seedAmt = seedLbs * seedRate;

  type Lot = {
    id: number; vNo: string; vDate: string; quality: string | null; than: number | null; meterNet: number | null;
    conv: string | null; sale: string | null; printingName: string | null; ppNo: string | null; qualityPrint: string | null;
  };
  type CountRow = {
    parchiId: number; type: string | null; calCount: number | null; ends: number | null; ratePerLbs: number | null;
    wtPerMtr: number | null; totLbs: number | null; descr: string | null; brand: string | null;
  };
  // The lots that consumed the yarn, then their count rows for this count.
  const stockLots = party && purchaseSide
    ? await db
        .select({
          id: schema.extGodownStock.id,
          vNo: schema.extGodownStock.vNo,
          vDate: schema.extGodownStock.vDate,
          quality: schema.extGodownStock.dspQuality,
          than: schema.extGodownStock.than,
          meterNet: schema.extGodownStock.netMeter,
          meter: schema.extGodownStock.meter,
          conv: schema.extGodownStock.contNo,
          printingName: schema.extGodownStock.printingName,
          kpNo: schema.extGodownStock.kpNo,
        })
        .from(schema.extGodownStock)
        .where(and(
          eq(schema.extGodownStock.type, "STOCK"),
          sql`${schema.extGodownStock.purchaseParty} LIKE ${pat} ESCAPE '\\'`,
          gte(schema.extGodownStock.vDate, from),
          lte(schema.extGodownStock.vDate, to),
        ))
        .orderBy(schema.extGodownStock.vDate)
    : [];
  const packis: Lot[] = purchaseSide
    ? stockLots.map((s) => ({ ...s, conv: (s.conv ?? "").trim(), meterNet: s.meterNet ?? s.meter, sale: null, ppNo: s.kpNo, qualityPrint: s.quality }))
    : party
    ? await db
        .select({
          id: schema.extPackiParchi.id,
          vNo: schema.extPackiParchi.vNo,
          vDate: schema.extPackiParchi.vDate,
          quality: schema.extPackiParchi.quality,
          than: schema.extPackiParchi.than,
          meterNet: schema.extPackiParchi.meterNet,
          conv: schema.extPackiParchi.convContSale2,
          sale: schema.extPackiParchi.convContNoSale,
          printingName: schema.extPackiParchi.printingName,
          ppNo: schema.extPackiParchi.ppNo,
          qualityPrint: schema.extPackiParchi.qualityPrint,
        })
        .from(schema.extPackiParchi)
        .where(and(
          sql`${schema.extPackiParchi.saleParty} LIKE ${pat} ESCAPE '\\'`,
          gte(schema.extPackiParchi.vDate, from),
          lte(schema.extPackiParchi.vDate, to),
        ))
        .orderBy(schema.extPackiParchi.vDate)
    : [];
  const ids = packis.map((x) => x.id);
  const cntRows: CountRow[] = ids.length && purchaseSide
    ? (await db
        .select()
        .from(schema.extGodownStockCount)
        .where(and(inArray(schema.extGodownStockCount.stockId, ids), eq(schema.extGodownStockCount.code, count))))
        .map((c) => ({ ...c, parchiId: c.stockId, descr: null, brand: null }))
    : ids.length
    ? await db
        .select()
        .from(schema.extPackiParchiCount)
        .where(and(inArray(schema.extPackiParchiCount.parchiId, ids), eq(schema.extPackiParchiCount.code, count)))
    : [];

  const byParchi = new Map<number, typeof cntRows>();
  for (const c of cntRows) (byParchi.get(c.parchiId) ?? byParchi.set(c.parchiId, []).get(c.parchiId)!).push(c);

  type Line = {
    href: string; vNo: string; date: string; cont: string; quality: string; descr: string; brand: string; dying: string;
    bookNo: string; product: string;
    than: number; meters: number; warpLbs: number; weftLbs: number; totLbs: number; rate: number;
    warpCal: number; weftCal: number; warpEnds: number; weftEnds: number;
    warpWtM: number; weftWtM: number; resulted: number;
  };
  const lines: Line[] = [];
  for (const pk of packis) {
    const cs = byParchi.get(pk.id);
    if (!cs || !cs.length) continue;
    let warpLbs = 0, weftLbs = 0, rate = 0, descr = "", brand = "";
    let warpCal = 0, weftCal = 0, warpEnds = 0, weftEnds = 0, warpWtM = 0, weftWtM = 0, resulted = 0;
    for (const c of cs) {
      const t = c.totLbs ?? 0;
      const isWeft = (c.type ?? "").toUpperCase().includes("WEFT");
      if (isWeft) {
        weftLbs += t;
        weftCal = c.calCount ?? weftCal; weftEnds += c.ends ?? 0; weftWtM = c.wtPerMtr ?? weftWtM;
      } else {
        warpLbs += t;
        warpCal = c.calCount ?? warpCal; warpEnds += c.ends ?? 0; warpWtM = c.wtPerMtr ?? warpWtM;
      }
      // Oracle "Resulted Count" = TOT Lbs × Cal Count ÷ Seed Lbs (consumption as a
      // share of the yarn sent, in count units — a fully consumed seed sums to the
      // count itself). Verified against the client report: seed 16000 @36 → ÷444.4.
      if (seedLbs > 0) resulted += (t * (c.calCount ?? 0)) / seedLbs;
      if (c.ratePerLbs) rate = c.ratePerLbs;
      if (!descr && c.descr) descr = c.descr;
      if (!brand && c.brand) brand = c.brand;
    }
    lines.push({
      href: purchaseSide ? `/external/grey/godown-stock?id=${pk.id}` : "",
      vNo: pk.vNo, date: pk.vDate, cont: pk.conv || pk.sale || "", quality: pk.quality ?? "",
      descr, brand, dying: pk.printingName ?? "", bookNo: pk.ppNo ?? "",
      product: pk.qualityPrint ?? "", than: pk.than ?? 0, meters: pk.meterNet ?? 0,
      warpLbs, weftLbs, totLbs: warpLbs + weftLbs, rate,
      warpCal, weftCal, warpEnds, weftEnds, warpWtM, weftWtM, resulted,
    });
  }

  const consumedLbs = lines.reduce((s, l) => s + l.totLbs, 0);
  const consumedAmt = lines.reduce((s, l) => s + l.totLbs * l.rate, 0);
  const balLbs = seedLbs - consumedLbs;
  const grand = lines.reduce(
    (a, l) => ({
      than: a.than + l.than, meters: a.meters + l.meters,
      warpLbs: a.warpLbs + l.warpLbs, weftLbs: a.weftLbs + l.weftLbs, totLbs: a.totLbs + l.totLbs,
      resulted: a.resulted + l.resulted,
    }),
    { than: 0, meters: 0, warpLbs: 0, weftLbs: 0, totLbs: 0, resulted: 0 },
  );

  // Group by conversion contract (Oracle CONV.C# layout): each contract's rows + a
  // CONV.C# TOTAL subtotal, then the grand Consumed Total footer.
  const byCont = new Map<string, Line[]>();
  for (const l of lines) {
    const k = l.cont || "—";
    (byCont.get(k) ?? byCont.set(k, []).get(k)!).push(l);
  }
  // Contract-level info auto from the conversion / sale contract (Oracle block
  // header): construction, Lbs/M warp/weft, conv rate.
  const contNos = Array.from(byCont.keys()).filter((k) => k !== "—");
  const convContracts = contNos.length
    ? await db
        .select({
          id: schema.extGreyConvContract.id,
          contNo: schema.extGreyConvContract.contNo,
          img: schema.extGreyConvContract.img,
          grayQltyCode: schema.extGreyConvContract.grayQltyCode,
          grayCode: schema.extGreyConvContract.grayCode,
          warpWtPerMtr: schema.extGreyConvContract.warpWtPerMtr,
          weftWtPerMtr: schema.extGreyConvContract.weftWtPerMtr,
          wtPerMtr: schema.extGreyConvContract.wtPerMtr,
          convRatePerMtr: schema.extGreyConvContract.convRatePerMtr,
          grayRatePerMtr: schema.extGreyConvContract.grayRatePerMtr,
          rateMtr: schema.extGreyConvContract.rateMtr,
          qtyMtr: schema.extGreyConvContract.qtyMtr,
          width: schema.extGreyConvContract.width,
        })
        .from(schema.extGreyConvContract)
        .where(inArray(schema.extGreyConvContract.contNo, contNos))
    : [];
  const salContracts = contNos.length
    ? await db
        .select({
          id: schema.extGreySalContract.id,
          contractNo: schema.extGreySalContract.contractNo,
          img: schema.extGreySalContract.img,
          greyCode: schema.extGreySalContract.greyCode,
          ratePerMtr: schema.extGreySalContract.ratePerMtr,
          quantityMtr: schema.extGreySalContract.quantityMtr,
        })
        .from(schema.extGreySalContract)
        .where(inArray(schema.extGreySalContract.contractNo, contNos))
    : [];
  const constrRows = await db.select().from(schema.greyConstruction);
  const constrByCode = new Map(constrRows.map((c) => [c.code, c]));
  const constrCodes = new Set(constrRows.map((c) => c.code));
  const countRows = await db
    .select({ countCode: schema.yarnCounts.countCode, description: schema.yarnCounts.description, type: schema.yarnCounts.type })
    .from(schema.yarnCounts);
  const countLabels = countLabelMap(countRows);
  const richFull = (q: string | null | undefined) => {
    const code = normQuality(q, constrCodes);
    const c = code ? constrByCode.get(code) : undefined;
    return c ? richConstruction(c, countLabels) : "";
  };
  // Width belongs on the CONV.C# header: the construction says reed x pick and
  // the counts, but the cloth is not identified until its width is beside them,
  // and the conversion contract is where that is agreed.
  type ContInfo = { construction: string; width: number | null; wrpM: number | null; wftM: number | null; totM: number | null; convRate: number | null; qtyMtr: number | null; href?: string; img?: string | null };
  const contInfo = new Map<string, ContInfo>();
  for (const c of convContracts) {
    contInfo.set(c.contNo, {
      construction: richFull(c.grayQltyCode ?? c.grayCode),
      width: c.width,
      wrpM: c.warpWtPerMtr, wftM: c.weftWtPerMtr, totM: c.wtPerMtr,
      convRate: c.convRatePerMtr ?? c.grayRatePerMtr ?? c.rateMtr,
      qtyMtr: c.qtyMtr,
      href: `/external/contracts/grey-conversion?id=${c.id}`,
      img: c.img,
    });
  }
  for (const c of salContracts) {
    if (contInfo.has(c.contractNo)) continue;
    contInfo.set(c.contractNo, {
      construction: richFull(c.greyCode),
      width: null,
      wrpM: null, wftM: null, totM: null,
      convRate: c.ratePerMtr, qtyMtr: c.quantityMtr,
      href: `/external/contracts/grey-sales?id=${c.id}`,
      img: c.img,
    });
  }

  const contGroups = Array.from(byCont.entries()).map(([cont, rows]) => {
    const base: ContInfo = contInfo.get(cont) ?? { construction: richFull(rows[0]?.quality), width: null, wrpM: null, wftM: null, totM: null, convRate: null, qtyMtr: null };
    // Ends / Lbs/M actuals come from the packi count rows (first row that has them);
    // the contract's wt-per-mtr is the fallback when the parchi rows carry none.
    const first = rows.find((r) => r.warpEnds || r.weftEnds) ?? rows[0];
    return {
      cont,
      info: {
        ...base,
        wrpM: first?.warpWtM || base.wrpM,
        wftM: first?.weftWtM || base.wftM,
        warpEnds: first?.warpEnds ?? 0,
        weftEnds: first?.weftEnds ?? 0,
        rateLbs: rows.find((r) => r.rate)?.rate ?? 0,
      },
      rows,
      sub: rows.reduce(
        (a, r) => ({
          than: a.than + r.than, meters: a.meters + r.meters,
          warpLbs: a.warpLbs + r.warpLbs, weftLbs: a.weftLbs + r.weftLbs,
          totLbs: a.totLbs + r.totLbs, resulted: a.resulted + r.resulted,
          amount: a.amount + r.totLbs * r.rate,
        }),
        { than: 0, meters: 0, warpLbs: 0, weftLbs: 0, totLbs: 0, resulted: 0, amount: 0 },
      ),
    };
  });

  return (
    <Shell active={purchaseSide ? "ext-r-weaving-purchase" : "w-count-report"}>
      <div className="animate-in">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between mb-4 gap-4 no-print">
          <div>
            <h1 className="page-title">Count Ledger — {party}</h1>
            <p className="text-[13px] text-[var(--muted)] mt-2">
              Count <span className="mono font-bold">{count}</span>{countMeta?.description ? ` — ${countMeta.description}` : ""} · {from} to {to}
            </p>
          </div>
          <div className="flex gap-2">
            <PrintButton />
            <a href={`${purchaseSide ? "/external/reports/weaving-counts-purchase" : "/reports/weaving/count-report"}?from=${from}&to=${to}`} className="btn btn-outline btn-sm">Back</a>
          </div>
        </div>

        {/* Seed / Consumed / Balance summary */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          <div className="border border-black p-3">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">Seed (Yarn Sold)</div>
            <div className="mono text-[15px] font-bold mt-1">{fmt(seedLbs)} lbs</div>
            <div className="mono text-[12px] text-[var(--muted)]">{fmt(seedBags)} bags @ {fmt2(seedRate)}</div>
          </div>
          <div className="border border-black p-3">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">Consumed</div>
            <div className="mono text-[15px] font-bold mt-1">{fmt(consumedLbs)} lbs</div>
            <div className="mono text-[12px] text-[var(--muted)]">{fmt(consumedAmt)} amt</div>
          </div>
          <div className="border border-black p-3">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">Balance</div>
            <div className="mono text-[15px] font-bold mt-1">{fmt(balLbs)} lbs</div>
          </div>
          <div className="border border-black p-3">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">Value @ Seed Rate</div>
            <div className="mono text-[15px] font-bold mt-1">{fmt(balLbs * seedRate)}</div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[12px] print:text-[10px]" style={{ minWidth: 1000 }}>
            <thead>
              <tr>
                <th>V.No / Book</th>
                <th>Date</th>
                <th>Dying</th>
                <th>Product</th>
                <th className="text-right">C.Cnt Wrp</th>
                <th className="text-right">C.Cnt Wft</th>
                <th className="text-right text-blue-700">Than</th>
                <th className="text-right text-blue-700">Meters</th>
                <th className="text-right text-red-700">Warp Lbs</th>
                <th className="text-right text-red-700">Weft Lbs</th>
                <th className="text-right text-red-700">Tot Lbs</th>
                <th className="text-right">Resulted Cnt</th>
                <th className="text-right">Rate</th>
                <th className="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr><td colSpan={14} className="text-center text-[var(--muted)] py-8">No consumption for this party + count in period</td></tr>
              ) : (
                contGroups.flatMap((g) => [
                  <tr key={`h-${g.cont}`} className="contract-ledger-header bg-slate-900 text-white print:bg-transparent print:!text-black print:border-y-2 print:border-black font-bold">
                    <td colSpan={14} className="mono font-bold text-[12px] px-2 py-1">
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <a href={g.info.href} className={g.info.href ? "min-w-0 flex-1 text-inherit hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-white" : "min-w-0 flex-1 text-inherit"} title={g.info.href ? `Open contract ${g.cont}` : undefined}>
                          <span>CONV.C# {g.cont}</span>
                          {g.info.construction && <span className="ml-3 font-normal">{g.info.construction}</span>}
                          {g.info.width != null && (
                            <span className="ml-3 font-normal">
                              Width <span className="font-bold">{fmt2(g.info.width)}&quot;</span>
                            </span>
                          )}
                          {g.info.convRate != null && <span className="float-right sm:float-none sm:ml-4 font-normal">Conv Rate {fmt2(g.info.convRate)}</span>}
                        </a>
                        <ContractImageGallery value={g.info.img} contractNo={g.cont} />
                      </div>
                    </td>
                  </tr>,
                  <tr key={`h2-${g.cont}`} style={{ background: "#e2e8f0" }}>
                    <td colSpan={14} className="mono text-[11px] px-2 py-1">
                      {/* Warp and weft read as a pair with their own totals, the
                          way the mill's sheet sets them out — ends beside the
                          lbs each metre takes, totalled down both columns. */}
                      <table
                        className="inline-table w-auto align-middle border border-black mono text-[11px]"
                        style={{ borderCollapse: "collapse" }}
                      >
                        <thead>
                          <tr style={{ background: "#fde8d7" }}>
                            <th className="px-2 py-0.5 border border-black"></th>
                            <th className="px-2 py-0.5 border border-black text-right">Ends</th>
                            <th className="px-2 py-0.5 border border-black text-right">Lbs / M</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="px-2 py-0.5 border border-black">Wrp</td>
                            <td className="px-2 py-0.5 border border-black text-right font-bold">{fmt(g.info.warpEnds)}</td>
                            <td className="px-2 py-0.5 border border-black text-right font-bold">{fmt4(g.info.wrpM)}</td>
                          </tr>
                          <tr>
                            <td className="px-2 py-0.5 border border-black">Wft</td>
                            <td className="px-2 py-0.5 border border-black text-right font-bold">{fmt(g.info.weftEnds)}</td>
                            <td className="px-2 py-0.5 border border-black text-right font-bold">{fmt4(g.info.wftM)}</td>
                          </tr>
                          <tr style={{ background: "#eef2ff" }}>
                            <td className="px-2 py-0.5 border border-black font-bold">Total</td>
                            <td className="px-2 py-0.5 border border-black text-right font-bold">
                              {fmt(g.info.warpEnds + g.info.weftEnds)}
                            </td>
                            <td className="px-2 py-0.5 border border-black text-right font-bold">
                              {fmt4((g.info.wrpM ?? 0) + (g.info.wftM ?? 0))}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                      {g.info.rateLbs > 0 && (
                        <span className="ml-4">Rate/Lbs <span className="font-bold">{fmt2(g.info.rateLbs)}</span></span>
                      )}
                      {g.info.qtyMtr != null && (
                        <span className="float-right">Cont Qty {fmtMeters(g.info.qtyMtr)} mtr</span>
                      )}
                    </td>
                  </tr>,
                  ...g.rows.map((l, i) => (
                    <tr key={`${g.cont}-${l.vNo}-${i}`}>
                      <td className="mono text-[12px] font-bold">
                        {l.href ? <a href={l.href} className="underline" title="Open the grey purchase voucher">{l.vNo}</a> : l.vNo}
                        {l.bookNo && <div className="font-normal text-[10px] text-[var(--muted)]">{l.bookNo}</div>}
                      </td>
                      <td className="mono text-[12px]">{l.date}</td>
                      <td className="text-[12px]">{l.dying || "—"}</td>
                      <td className="text-[12px]">{(l.product && (richFull(l.product) || l.product)) || l.descr || "—"}</td>
                      <td className="mono text-right">{l.warpCal ? fmt2(l.warpCal) : "—"}</td>
                      <td className="mono text-right">{l.weftCal ? fmt2(l.weftCal) : "—"}</td>
                      <td className="mono text-right text-blue-700">{fmt(l.than)}</td>
                      <td className="mono text-right text-blue-700">{fmtMeters(l.meters)}</td>
                      <td className="mono text-right text-red-700">{fmt2(l.warpLbs)}</td>
                      <td className="mono text-right text-red-700">{fmt2(l.weftLbs)}</td>
                      <td className="mono text-right font-bold text-red-700">{fmt2(l.totLbs)}</td>
                      <td className="mono text-right">{fmt4(l.resulted)}</td>
                      <td className="mono text-right">{fmt2(l.rate)}</td>
                      <td className="mono text-right">{fmt(l.totLbs * l.rate)}</td>
                    </tr>
                  )),
                  <tr key={`s-${g.cont}`} style={{ background: "#fce7f3", fontWeight: 700 }}>
                    <td colSpan={6} className="text-right pr-2">CONV.C# TOTAL</td>
                    <td className="mono text-right text-blue-700">{fmt(g.sub.than)}</td>
                    <td className="mono text-right text-blue-700">{fmtMeters(g.sub.meters)}</td>
                    <td className="mono text-right text-red-700">{fmt2(g.sub.warpLbs)}</td>
                    <td className="mono text-right text-red-700">{fmt2(g.sub.weftLbs)}</td>
                    <td className="mono text-right text-red-700">{fmt2(g.sub.totLbs)}</td>
                    <td className="mono text-right">{fmt4(g.sub.resulted)}</td>
                    <td></td>
                    <td className="mono text-right">{fmt(g.sub.amount)}</td>
                  </tr>,
                ])
              )}
            </tbody>
            {lines.length > 0 && (
              <tfoot>
                <tr style={{ borderTop: "2px solid black", fontWeight: 700, background: "#ccfbf1" }}>
                  <td colSpan={6} className="text-right pr-2">GRAND TOTAL</td>
                  <td className="mono text-right text-blue-700">{fmt(grand.than)}</td>
                  <td className="mono text-right text-blue-700">{fmtMeters(grand.meters)}</td>
                  <td className="mono text-right text-red-700">{fmt2(grand.warpLbs)}</td>
                  <td className="mono text-right text-red-700">{fmt2(grand.weftLbs)}</td>
                  <td className="mono text-right text-red-700">{fmt2(grand.totLbs)}</td>
                  <td className="mono text-right">{fmt4(grand.resulted)}</td>
                  <td></td>
                  <td className="mono text-right">{fmt(consumedAmt)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* SUMMERY REPORT — Oracle footer: Send / Consumed / Balance in bags + lbs
            at the seed rate, with the party banner underneath. */}
        <div className="mt-6 flex justify-end">
          <div className="border-2 border-black w-full md:w-auto" style={{ minWidth: "min(100%, 420px)" }}>
            <div className="px-3 py-1.5 border-b border-black flex justify-between items-baseline">
              <span className="text-[12px] font-bold uppercase tracking-[0.08em]" style={{ color: "#b91c1c" }}>Summery Report</span>
              {/* Count + description + BLEND — "21 36/s" alone does not say what
                  the yarn is, and the blend is what tells them apart. */}
              <span className="mono text-[12px] font-bold">
                {count}
                {countMeta?.description ? ` ${countMeta.description}` : ""}
                {countMeta?.type ? ` ${countMeta.type}` : ""}
              </span>
            </div>
            <table className="w-full">
              <thead>
                <tr>
                  <th></th>
                  <th className="text-right">Bags</th>
                  <th className="text-right">Lbs</th>
                  <th className="text-right">Rate</th>
                  <th className="text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="font-bold">Send</td>
                  <td className="mono text-right">{fmt2(seedBags)}</td>
                  <td className="mono text-right">{fmt2(seedLbs)}</td>
                  <td className="mono text-right">{fmt2(seedRate)}</td>
                  <td className="mono text-right">{fmt(seedAmt)}</td>
                </tr>
                <tr>
                  <td className="font-bold">Consumed</td>
                  <td className="mono text-right">{fmt2(consumedLbs / 100)}</td>
                  <td className="mono text-right">{fmt2(consumedLbs)}</td>
                  <td className="mono text-right">{fmt2(seedRate)}</td>
                  <td className="mono text-right">{fmt(consumedLbs * seedRate)}</td>
                </tr>
                <tr style={{ fontWeight: 700, borderTop: "2px solid black" }}>
                  <td>Balance</td>
                  <td className="mono text-right">{fmt2(balLbs / 100)}</td>
                  <td className="mono text-right">{fmt2(balLbs)}</td>
                  <td className="mono text-right">{fmt2(seedRate)}</td>
                  <td className="mono text-right">{fmt(balLbs * seedRate)}</td>
                </tr>
              </tbody>
            </table>
            <div className="px-3 py-1.5 text-center font-bold text-[13px]" style={{ background: "#67e8f9" }}>{party}</div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
