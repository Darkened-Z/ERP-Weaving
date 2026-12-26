import { Shell } from "@/components/shell";
import { ExcelExportButton } from "@/components/excel-export-button";
import { PrintButton } from "@/components/print-button";
import { Combobox } from "@/components/combobox";
import { AutoFill, RowAutoFill } from "@/components/auto-fill";
import { WarpedBeamCalc } from "@/components/warped-beam-calc";
import { ConfirmButton } from "@/components/confirm-button";
import { PasswordGuard } from "@/components/password-guard";
import { checkSavePasswordAction } from "@/lib/auth-actions";
import { db, schema } from "@/db";
import { fyCodeForDate, clearVoucher } from "@/lib/gl-post";
import { wovenThisCycle } from "@/lib/beam-cycle";
import { and, eq, sql, desc, inArray } from "drizzle-orm";
import { assertPeriodOpen, parseLockedThroughFromError, refuseIfLocked } from "@/lib/period-lock";
import { getSession, requireAdmin, verifySavePassword } from "@/lib/auth";
import { RowErase } from "@/components/production-calc";
import { today, nowTime } from "@/lib/time";
import { acc } from "@/lib/gl-accounts";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { num, intVal, txt, nextVNoFromRows, escLike } from "@/lib/form";
import { yarnStockGodownDesc } from "@/lib/godowns";
import { DateBox } from "@/components/date-box";

const VTYPE_GL = "EXT";

export const dynamic = "force-dynamic";

export default async function WarpedBeamReceivingPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; adding?: string; error?: string; find?: string; thru?: string; beams?: string }>;
}) {
  const params = await searchParams;
  const idParam = params.id ? parseInt(params.id, 10) : NaN;
  const isEditing = Number.isFinite(idParam) && idParam > 0;
  const isAdding = params.adding === "1";

  const findFilter = params.find?.trim();
  const escFind = findFilter != null ? escLike(findFilter) : undefined;
  const pat = escFind ? `%${escFind}%` : "";

  const list = findFilter
    ? await db
        .select()
        .from(schema.intWarpedBeamReceiving)
        .where(sql`
          ${schema.intWarpedBeamReceiving.vNo} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intWarpedBeamReceiving.beamReceivingFrom} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intWarpedBeamReceiving.gpNo} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intWarpedBeamReceiving.billNo} LIKE ${pat} ESCAPE '\\'
        `)
        .orderBy(desc(schema.intWarpedBeamReceiving.id))
    : await db.select().from(schema.intWarpedBeamReceiving).orderBy(desc(schema.intWarpedBeamReceiving.id));

  const setByReceivingId = new Map<number, string>();
  if (list.length) {
    const setRows = await db
      .selectDistinct({
        rid: schema.intWarpedBeamReceivingLine.receivingId,
        setNo: schema.intWarpedBeamReceivingLine.setNo,
      })
      .from(schema.intWarpedBeamReceivingLine)
      .where(sql`${schema.intWarpedBeamReceivingLine.setNo} IS NOT NULL AND ${schema.intWarpedBeamReceivingLine.setNo} != ''`);
    for (const s of setRows) {
      const prev = setByReceivingId.get(s.rid);
      setByReceivingId.set(s.rid, prev ? `${prev}, ${s.setNo}` : s.setNo!);
    }
  }

  const selected = isEditing ? list.find((r) => r.id === idParam) ?? null : null;
  const editing = isAdding ? null : selected;
  const editingPosted = editing?.lvNo
    ? (await db
        .select({ id: schema.transMain.id })
        .from(schema.transMain)
        .where(and(eq(schema.transMain.vtype, "EXT"), eq(schema.transMain.vno, editing.lvNo)))
        .limit(1)).length > 0
    : false;

  const lines = editing
    ? await db
        .select()
        .from(schema.intWarpedBeamReceivingLine)
        .where(eq(schema.intWarpedBeamReceivingLine.receivingId, editing.id))
        .orderBy(schema.intWarpedBeamReceivingLine.id)
    : [];

  const upcomingVNo = nextVNoFromRows(list, "SET");
  const showForm = !!editing || isAdding;

  const lastLvNo =
    (
      await db
        .select({ maxLv: sql<number>`coalesce(max(${schema.intWarpedBeamReceiving.lvNo}), 0)` })
        .from(schema.intWarpedBeamReceiving)
    )[0]?.maxLv ?? 0;

  const parties = await db
    .select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description })
    .from(schema.chartOfAccounts)
    .where(sql`${schema.chartOfAccounts.level} >= 5`)
    .orderBy(schema.chartOfAccounts.description);
  const partyOpts = parties.map((p) => ({ value: String(p.code), label: `${p.code} — ${p.description}` }));
  const partyDescByCode = new Map(parties.map((p) => [String(p.code), p.description]));
  const codeByDesc = new Map(parties.map((p) => [p.description, String(p.code)]));

  const headByLike = async (like: string) => {
    const [h] = await db
      .select({ code: schema.chartOfAccounts.code })
      .from(schema.chartOfAccounts)
      .where(sql`${schema.chartOfAccounts.level} = 4 AND upper(${schema.chartOfAccounts.description}) LIKE ${like}`)
      .limit(1);
    return h?.code ? String(h.code) + "." : null;
  };
  const optsUnder = (prefix: string | null) =>
    prefix ? parties.filter((p) => String(p.code).startsWith(prefix)).map((p) => ({ value: String(p.code), label: `${p.code} — ${p.description}` })) : partyOpts;

  // Beam Receiving From = sizing party → only CREDITOR - SIZING COMMERCIAL (3.03.06.02.*).
  const sizingPrefix = await headByLike("%SIZING%COMMERCIAL%");
  const sizingPartyOpts = optsUnder(sizingPrefix);
  const convPrefix = await headByLike("%CONVERSION%WVG%");
  const convPartyOpts = optsUnder(convPrefix);
  const [weavingExpHead] = await db
    .select({ code: schema.chartOfAccounts.code })
    .from(schema.chartOfAccounts)
    .where(sql`${schema.chartOfAccounts.level} IN (2, 3) AND upper(${schema.chartOfAccounts.description}) LIKE '%WEAVING%EXPENSE%'`)
    .orderBy(schema.chartOfAccounts.level)
    .limit(1);
  const bmSalePartyOpts = optsUnder(weavingExpHead?.code ? `${weavingExpHead.code}.` : null);
  // Beam Stock-Loaded = the loaded-beam godown, defaulted + locked.
  const beamLoadedGodown =
    parties.find((p) => /godown/i.test(p.description) && /(loaded\s*beam|beam\s*(loaded|stock))/i.test(p.description))?.description ?? "";

  // Net Weight Rate (Kg) auto-fill: live avg rate of the yarn-stock godown
  // (shared helper resolves it by CODE) — Σ amount ÷ Σ lbs of yarn receipts into
  // it, converted per-Kg (×2.20462). Recomputed on every load, never a stored
  // constant; the field stays editable and a saved voucher keeps its rate.
  const yarnGodownDesc = yarnStockGodownDesc(parties);
  let godownYarnRateKg: number | null = null;
  if (yarnGodownDesc) {
    const [agg] = await db
      .select({
        lbs: sql<number>`COALESCE(SUM(CASE WHEN ${schema.intYarnReceipt.trnType}='RETN' THEN 0 ELSE ${schema.intYarnReceipt.qtyLbs} END),0)`,
        amt: sql<number>`COALESCE(SUM(CASE WHEN ${schema.intYarnReceipt.trnType}='RETN' THEN 0 ELSE ${schema.intYarnReceipt.amount} END),0)`,
      })
      .from(schema.intYarnReceipt)
      .where(eq(schema.intYarnReceipt.yarnPartyTo, yarnGodownDesc));
    if ((agg?.lbs ?? 0) > 0 && (agg?.amt ?? 0) > 0) {
      godownYarnRateKg = Math.round(((agg!.amt / agg!.lbs) * 2.20462) * 100) / 100;
    }
  }

  // Sizing contracts (Beam Contract Ext W/S) — INVENTORY (int) contracts only,
  // scoped to the selected Bm Sale Party (the converter, e.g. 786 weaving under
  // 1.01.01.01.*): picking one auto-fills its per-beam sizing rate into the grid.
  // The label carries the contract's construction info (owner): wrp code, read,
  // warp count info and total ends — not just the rate.
  const countDescByCode = new Map(
    (
      await db
        .select({
          code: schema.yarnCounts.countCode,
          description: schema.yarnCounts.description,
          type: schema.yarnCounts.type,
        })
        .from(schema.yarnCounts)
    ).map((y) => [y.code, `${y.description}${y.type ? ` ${y.type}` : ""}`])
  );
  const sizingContracts = await db
    .select({
      id: schema.intBeamContractExtWs.id,
      contNo: schema.intBeamContractExtWs.contNo,
      party: schema.intBeamContractExtWs.party,
      sizingParty: schema.intBeamContractExtWs.sizingParty,
      converterParty: schema.intBeamContractExtWs.converterParty,
      ratePerBeam: schema.intBeamContractExtWs.ratePerBeam,
      ratePerKg: schema.intBeamContractExtWs.ratePerKg,
      status: schema.intBeamContractExtWs.status,
      wrpCode: schema.intBeamContractExtWs.wrpCode,
      ends: schema.intBeamContractExtWs.ends,
    })
    .from(schema.intBeamContractExtWs)
    .orderBy(desc(schema.intBeamContractExtWs.contNo));
  const sizingContractIds = sizingContracts.map((c) => c.id);
  const sizingDetails = sizingContractIds.length
    ? await db
        .select({
          contractId: schema.intBeamContractExtWsDetail.contractId,
          countCode: schema.intBeamContractExtWsDetail.countCode,
          brand: schema.intBeamContractExtWsDetail.brand,
        })
        .from(schema.intBeamContractExtWsDetail)
        .where(inArray(schema.intBeamContractExtWsDetail.contractId, sizingContractIds))
    : [];
  const reedByCode = new Map(
    (
      await db
        .select({ code: schema.greyConstruction.code, reed: schema.greyConstruction.reed })
        .from(schema.greyConstruction)
    ).map((g) => [g.code, g.reed])
  );
  const sizingContractOpts = sizingContracts.map((c) => {
    const first = sizingDetails.find((d) => d.contractId === c.id && (d.countCode || d.brand));
    const reed = c.wrpCode ? reedByCode.get(c.wrpCode) : null;
    const info: string[] = [];
    if (c.wrpCode) info.push(c.wrpCode);
    if (reed != null) info.push(`R${reed}`);
    if (first) {
      const countLabel = countDescByCode.get(first.countCode ?? "") ?? "";
      const brand = (first.brand ?? "").trim();
      const brandPart = brand && !countLabel.toLowerCase().includes(brand.toLowerCase())
        ? ` ${brand}`
        : "";
      info.push([first.countCode, `${countLabel}${brandPart}`].filter(Boolean).join(". "));
    }
    if (c.ends != null) info.push(`${c.ends} E`);
    return {
      value: c.contNo,
      label: `${c.contNo}${info.length ? ` — ${info.join(" — ")}` : ` — @${c.ratePerBeam ?? "?"} (${c.status ?? ""})`}`,
      // Scoped to the Bm Sale Party (converter) — fall back to the sizing party
      // when a contract carries no converter, and to always-shown when neither.
      filterKey: c.converterParty
        ? codeByDesc.get(c.converterParty) ?? ""
        : c.party
          ? codeByDesc.get(c.party) ?? ""
          : c.sizingParty
            ? codeByDesc.get(c.sizingParty) ?? ""
            : "",
    };
  });
  const sizingContractMap = Object.fromEntries(
    sizingContracts.map((c) => [c.contNo, { sizingRate: c.ratePerBeam ?? "", sizingRateKg: c.ratePerKg ?? "", bmSaleParty: c.party ?? "" }]),
  );

  const beamRows = await db
    .select({
      beamNo: schema.beams.beamNo,
      statusWrk: schema.beams.statusWrk,
      weight: schema.beams.weight,
      setNo: schema.beams.setNo,
      beamSetNo: schema.beams.beamSetNo,
      ends: schema.beams.ends,
    })
    .from(schema.beams)
    .orderBy(
      sql`CASE WHEN ${schema.beams.statusWrk} = 'EMPTY' THEN 0 WHEN ${schema.beams.statusWrk} IN ('LOADED', 'RUNNING', 'KNOTTING', 'PRODUCTION') THEN 2 ELSE 1 END`,
      schema.beams.beamNo,
    );
  const beamFillMap = Object.fromEntries(
    beamRows.map((b) => [
      b.beamNo,
      { emptyKg: b.weight, setNo: b.setNo, beamSetNo: b.beamSetNo, ends: b.ends },
    ]),
  );
  // Live beam status per beamNo — the grid's readonly Beam Status cell shows the
  // beam's CURRENT state (LOADED → KNOTTING → PRODUCTION), not the stale line value.
  const liveStatusByNo = new Map(beamRows.map((b) => [b.beamNo, b.statusWrk ?? ""]));

  const brandRows = await db
    .select({ name: schema.yarnBrands.name })
    .from(schema.yarnBrands)
    .orderBy(schema.yarnBrands.name);

  async function saveAction(formData: FormData) {
    "use server";
    try {
    const idRaw = formData.get("id") as string | null;
    const id = idRaw ? parseInt(idRaw, 10) : NaN;
    await verifySavePassword(formData.get("save_password") as string, Number.isFinite(id) && id > 0 ? `/inventory/warped-beam?id=${id}` : "/inventory/warped-beam?adding=1");
    const vDate = txt(formData.get("vDate")) ?? today();
    await assertPeriodOpen(vDate, "INVENTORY");
    // An edit can't move a voucher out of a locked period either.
    if (Number.isFinite(id) && id > 0) {
      const [old] = await db.select({ d: schema.intWarpedBeamReceiving.vDate }).from(schema.intWarpedBeamReceiving).where(eq(schema.intWarpedBeamReceiving.id, id));
      if (old?.d) await assertPeriodOpen(old.d, "INVENTORY");
    }

    const header = {
      vDate,
      time: txt(formData.get("time")),
      type: txt(formData.get("type")) ?? "SZG",
      gpNo: txt(formData.get("gpNo")),
      freightCharges: num(formData.get("freightCharges")),
      totalAmount: num(formData.get("totalAmount")),
      unPostedBills: txt(formData.get("unPostedBills")),
      billNo: txt(formData.get("billNo")),
      billDate: txt(formData.get("billDate")),
      billDueDate: txt(formData.get("billDueDate")),
      billingStatus: txt(formData.get("billingStatus")),
      beamReceivingFrom: txt(formData.get("beamReceivingFrom")),
      beamStockLoaded: txt(formData.get("beamStockLoaded")),
      remarksDestination: txt(formData.get("remarksDestination")),
      sizingGpNo: txt(formData.get("sizingGpNo")),
      gpDate: txt(formData.get("gpDate")),
      resultCountSzg: txt(formData.get("resultCountSzg")),
      bmSaleParty: txt(formData.get("bmSaleParty")),
      sizingContNo: txt(formData.get("sizingContNo")),
      gulley: num(formData.get("gulley")),
      emtBag: num(formData.get("emtBag")),
      shoper: num(formData.get("shoper")),
      waste: num(formData.get("waste")),
      gatta: num(formData.get("gatta")),
      headConeQty: num(formData.get("headConeQty")),
      headConeKgs: num(formData.get("headConeKgs")),
      bagsQty: num(formData.get("bagsQty")),
      bagsWeight: num(formData.get("bagsWeight")),
      conesQty: num(formData.get("conesQty")),
      conesWeight: num(formData.get("conesWeight")),
      gulleyWeight: num(formData.get("gulleyWeight")),
      emtBagWeight: num(formData.get("emtBagWeight")),
      shoperWeight: num(formData.get("shoperWeight")),
      wasteWeight: num(formData.get("wasteWeight")),
      gattaWeight: num(formData.get("gattaWeight")),
      totalAmountFinal: num(formData.get("totalAmountFinal")),
      gstFtx: num(formData.get("gstFtx")),
      netWeightRate: num(formData.get("netWeightRate")),
      amtTot: num(formData.get("amtTot")),
      status: txt(formData.get("status")) ?? "RUNNING",
    };

    const rDates = formData.getAll("rDate") as string[];
    const yarnLotNos = formData.getAll("yarnLotNo") as string[];
    const yarnBrands = formData.getAll("yarnBrand") as string[];
    const setNos = formData.getAll("setNo") as string[];
    const beamSetNos = formData.getAll("beamSetNo") as string[];
    const beamNos = formData.getAll("beamNo") as string[];
    const beamLoadedHnks = formData.getAll("beamLoadedHnk") as string[];
    const emptyKgs = formData.getAll("emptyKg") as string[];
    const yarnBmsNetLbss = formData.getAll("yarnBmsNetLbs") as string[];
    const beamLengths = formData.getAll("beamLength") as string[];
    const warpingCntNos = formData.getAll("warpingCntNo") as string[];
    const wts = formData.getAll("wt") as string[];
    const widths = formData.getAll("width") as string[];
    const endss = formData.getAll("ends") as string[];
    const lengths = formData.getAll("length") as string[];
    const convs = formData.getAll("conv") as string[];
    const amounts = formData.getAll("amount") as string[];
    const gpNoLines = formData.getAll("gpNoLine") as string[];
    // Per-beam YES/NO (owner): only a YES line loads its beam. A set arrives on
    // one bill but its beams are loaded one at a time, so saving must not load
    // the whole set. Stored on the line as beam_status LOADED / PENDING.
    const loadLines = formData.getAll("loadLine") as string[];

    const validLines: (typeof schema.intWarpedBeamReceivingLine.$inferInsert)[] = [];
    for (let i = 0; i < yarnLotNos.length; i++) {
      const row = {
        rDate: (rDates[i] || "").trim() || null,
        yarnLotNo: (yarnLotNos[i] || "").trim() || null,
        yarnBrand: (yarnBrands[i] || "").trim() || null,
        setNo: (setNos[i] || "").trim() || null,
        beamSetNo: (beamSetNos[i] || "").trim() || null,
        beamNo: (beamNos[i] || "").trim() || null,
        beamLoadedHnk: num(beamLoadedHnks[i] ?? null),
        emptyKg: num(emptyKgs[i] ?? null),
        yarnBmsNetLbs: num(yarnBmsNetLbss[i] ?? null),
        beamLength: num(beamLengths[i] ?? null),
        warpingCntNo: (warpingCntNos[i] || "").trim() || null,
        wt: num(wts[i] ?? null),
        width: num(widths[i] ?? null),
        ends: intVal(endss[i] ?? null),
        rate: null as number | null,
        length: num(lengths[i] ?? null),
        conv: num(convs[i] ?? null),
        amount: num(amounts[i] ?? null),
        gpNoLine: (gpNoLines[i] || "").trim() || null,
      };
      const isEmpty =
        !row.rDate && !row.yarnLotNo && !row.yarnBrand && !row.setNo && !row.beamSetNo &&
        !row.beamNo && row.beamLoadedHnk == null && row.emptyKg == null &&
        row.yarnBmsNetLbs == null && row.beamLength == null && !row.warpingCntNo && row.wt == null &&
        row.width == null && row.ends == null && row.length == null &&
        row.conv == null && row.amount == null && !row.gpNoLine;
      if (isEmpty) continue;
      const rcNum = parseFloat(header.resultCountSzg ?? "");
      const rcMul = Number.isFinite(rcNum) && rcNum > 0 ? rcNum : 1;
      const sizingRateNum = num(formData.get("sizingRate")) ?? 0;
      row.rate = sizingRateNum || null;
      const rowRate = sizingRateNum;
      if (row.beamLength != null && row.ends != null) {
        row.amount = Math.round((row.beamLength * row.ends / 1693.2 * rcMul) * rowRate * 100) / 100;
      } else {
        row.amount = null;
      }
      const load = (loadLines[i] || "").trim().toUpperCase() === "YES";
      validLines.push({ ...row, beamStatus: row.beamNo ? (load ? "LOADED" : "PENDING") : null, receivingId: 0 });
    }

    const totalLength = validLines.reduce((s, l) => s + (l.beamLength ?? 0), 0);
    const errBase =
      Number.isFinite(id) && id > 0
        ? `/inventory/warped-beam?id=${id}&`
        : `/inventory/warped-beam?adding=1&`;
    if (totalLength <= 0) redirect(errBase + "error=beam_length_required");

    // A beam still mounted on a loom cannot be received again: the save used to
    // skip it silently, so the bill showed it LOADED while the beam kept weaving
    // its old cycle (AJ-40 on SET-0016, AJ-13 on SET-0025). Refuse instead.
    const yesBeams = validLines.filter((l) => l.beamNo && l.beamStatus === "LOADED").map((l) => l.beamNo!);
    if (yesBeams.length) {
      const [thisBill] = Number.isFinite(id) && id > 0
        ? await db.select({ vNo: schema.intWarpedBeamReceiving.vNo }).from(schema.intWarpedBeamReceiving).where(eq(schema.intWarpedBeamReceiving.id, id))
        : [];
      const MOUNTED = new Set(["KNOTTING", "PRODUCTION", "RUNNING", "F-ROLL", "R-CUT", "RE-KNOT"]);
      const onLoom = (await db
        .select({ beamNo: schema.beams.beamNo, statusWrk: schema.beams.statusWrk, brVno: schema.beams.brVno, shed: schema.beams.shed, loomNo: schema.beams.loomNo })
        .from(schema.beams)
        .where(inArray(schema.beams.beamNo, yesBeams)))
        .filter((b) => MOUNTED.has((b.statusWrk ?? "").toUpperCase()) && b.brVno !== (thisBill?.vNo ?? null));
      if (onLoom.length) {
        const list = onLoom.map((b) => `${b.beamNo}${b.loomNo != null ? ` (Shed ${b.shed ?? "?"} Loom ${b.loomNo})` : ""}`).join(", ");
        redirect(errBase + `error=beam_on_loom&beams=${encodeURIComponent(list)}`);
      }
    }

    header.totalAmount =
      Math.round(
        (validLines.reduce((s, l) => s + (l.amount ?? 0), 0) + (header.freightCharges ?? 0)) * 100,
      ) / 100;
    // Kgs is per-bag / per-cone weight: multiply by Qty (blank Qty = weight already a total).
    const bagConeWt =
      (header.bagsQty || 1) * (header.bagsWeight ?? 0) +
      (header.conesQty || 1) * (header.conesWeight ?? 0);
    const packWt =
      (header.gulleyWeight ?? 0) + (header.emtBagWeight ?? 0) + (header.shoperWeight ?? 0) +
      (header.wasteWeight ?? 0) + (header.gattaWeight ?? 0) + (header.headConeKgs ?? 0);
    header.totalAmountFinal =
      Math.round((bagConeWt - packWt) * (header.netWeightRate ?? 0) * 100) / 100;
    header.amtTot =
      Math.round(header.totalAmountFinal * (1 + (header.gstFtx ?? 0) / 100) * 100) / 100;

    const nowIso = new Date().toISOString();

    const fyCode = await fyCodeForDate(vDate);
    if (!fyCode) throw new Error("No current FY");

    const partyRows = await db
      .select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description })
      .from(schema.chartOfAccounts)
      .where(sql`${schema.chartOfAccounts.level} >= 5`);
    const codeByDesc = new Map(partyRows.map((p) => [p.description, String(p.code)]));
    const codeSet = new Set(partyRows.map((p) => String(p.code)));
    const rawParty = header.beamReceivingFrom?.trim() ?? "";
    let partyCoa = "";
    if (rawParty) {
      if (codeSet.has(rawParty) || /^\d+(\.\d+)+$/.test(rawParty)) partyCoa = rawParty;
      else partyCoa = codeByDesc.get(rawParty) ?? "";
    }

    // The sizing bill is the beam grid's Amount (+ freight), not the Net Weight
    // box: that box is a yarn-weight calculation and is 0 on every live bill, so
    // posting it left all sizing charges out of the ledger (owner 2026-11-10).
    const glNet = Math.round((header.totalAmount ?? 0) * 100) / 100;
    const glGst = Math.max(0, Math.round(glNet * (header.gstFtx ?? 0)) / 100);
    const glFurther = 0;
    const glTotal = Math.round((glNet + glGst + glFurther) * 100) / 100;
    // Bm Sale Party is stored as the account NAME; the ledger needs its code.
    const rawBmSale = header.bmSaleParty?.trim() ?? "";
    const warpingSizingCoa = !rawBmSale
      ? ""
      : codeSet.has(rawBmSale) || /^\d+(\.\d+)+$/.test(rawBmSale)
        ? rawBmSale
        : codeByDesc.get(rawBmSale) ?? "";
    const shouldPostGl = !!partyCoa && !!warpingSizingCoa && glTotal > 0;
    const gstOutputCoa = shouldPostGl && glGst > 0 ? await acc("GST_OUTPUT") : "";
    const furtherTaxCoa = shouldPostGl && glFurther > 0 ? await acc("FURTHER_TAX") : "";

    const firstBeam = validLines[0]?.beamNo ?? "";
    const firstCont = validLines[0]?.warpingCntNo ?? "";
    const glNarration = `EXT Beam#${firstBeam} Cont#${firstCont}`.trim();

    const assertBalanced = (details: (typeof schema.transDetail.$inferInsert)[]) => {
      const d = details.reduce((s, x) => s + (x.debit ?? 0), 0);
      const c = details.reduce((s, x) => s + (x.credit ?? 0), 0);
      if (Math.abs(d - c) >= 0.01) throw new Error("Unbalanced voucher");
    };

    try {
      if (Number.isFinite(id) && id > 0) {
        await db.transaction(async (tx) => {
          const cur = await tx
            .select({ vNo: schema.intWarpedBeamReceiving.vNo, lvNo: schema.intWarpedBeamReceiving.lvNo })
            .from(schema.intWarpedBeamReceiving)
            .where(eq(schema.intWarpedBeamReceiving.id, id));
          const vNo = cur[0]?.vNo ?? "";
          const lvNo = cur[0]?.lvNo ?? 0;

          const oldLines = await tx
            .select({ beamNo: schema.intWarpedBeamReceivingLine.beamNo })
            .from(schema.intWarpedBeamReceivingLine)
            .where(eq(schema.intWarpedBeamReceivingLine.receivingId, id));
          const oldBeams = oldLines.map((r) => r.beamNo).filter((b): b is string => !!b);

          // Beam-status guard: a beam that has already moved past receiving
          // (KNOTTING / PRODUCTION / RUNNING via the knotting mount) must NOT be
          // forced back to LOADED by re-saving this voucher — that used to break
          // the mount and hide the beam from Daily Production. Only its receiving
          // stamps and set/ends/length are refreshed.
          // Includes the statuses daily production assigns: a beam at F-ROLL
          // is still on its loom.
          const ADVANCED = new Set(["KNOTTING", "PRODUCTION", "RUNNING", "F-ROLL", "L-ROLL", "R-CUT", "RE-KNOT"]);
          const lineBeams = validLines.map((l) => l.beamNo).filter((b): b is string => !!b);
          const allBeams = Array.from(new Set([...lineBeams, ...oldBeams]));
          const beamNow = new Map<string, { status: string; brVno: string | null }>();
          if (allBeams.length) {
            const rows0 = await tx
              .select({ beamNo: schema.beams.beamNo, statusWrk: schema.beams.statusWrk, brVno: schema.beams.brVno })
              .from(schema.beams)
              .where(sql`${schema.beams.beamNo} IN (${sql.join(allBeams.map((b) => sql`${b}`), sql`, `)})`);
            for (const r of rows0) beamNow.set(r.beamNo, { status: (r.statusWrk ?? "").toUpperCase(), brVno: r.brVno });
          }
          // A beam this bill loaded that has since been knotted or woven out can't
          // be taken back to NO — it stays YES (the form shows it locked).
          for (const l of validLines) {
            const c = l.beamNo ? beamNow.get(l.beamNo) : undefined;
            if (l.beamStatus === "PENDING" && c?.brVno === vNo && c.status !== "LOADED") l.beamStatus = "LOADED";
          }

          await tx
            .update(schema.intWarpedBeamReceiving)
            .set({ ...header, modifiedDate: nowIso })
            .where(eq(schema.intWarpedBeamReceiving.id, id));
          await tx
            .delete(schema.intWarpedBeamReceivingLine)
            .where(eq(schema.intWarpedBeamReceivingLine.receivingId, id));
          if (validLines.length) {
            await tx
              .insert(schema.intWarpedBeamReceivingLine)
              .values(validLines.map((l) => ({ ...l, receivingId: id })));
          }
          for (const l of validLines) {
            if (!l.beamNo || l.beamStatus !== "LOADED") continue;
            const c = beamNow.get(l.beamNo);
            // Received again by a later bill: that bill owns the beam now.
            if (c?.brVno && c.brVno !== vNo && c.status !== "EMPTY") continue;
            const advanced = ADVANCED.has(c?.status ?? "");
            // Woven out on this receiving (EMPTY with production in its cycle):
            // re-saving must not load it back.
            const wovenOut = c?.status === "EMPTY" && c.brVno === vNo && (await wovenThisCycle(tx, l.beamNo)) > 0;
            if (wovenOut) continue;
            await tx
              .update(schema.beams)
              .set({
                // Back in the godown: the previous cycle's knotting mount no longer
                // applies (same as a new receiving), else a stale knVno re-mounts it.
                ...(advanced ? {} : { statusWrk: "LOADED", knVno: null, knDate: null }),
                receivedDate: header.vDate,
                brVno: vNo,
                brDate: header.vDate,
                ...(l.beamSetNo ? { beamSetNo: l.beamSetNo } : {}),
                ...(l.setNo ? { setNo: l.setNo } : {}),
                ...(l.ends != null ? { ends: l.ends } : {}),
                ...(l.beamLength != null ? { length: l.beamLength } : {}),
              })
              .where(eq(schema.beams.beamNo, l.beamNo));
          }
          // Dropped lines and lines switched to NO give their beam back.
          const loadedBeams = new Set(validLines.filter((l) => l.beamStatus === "LOADED").map((l) => l.beamNo));
          for (const ob of allBeams) {
            if (loadedBeams.has(ob)) continue;
            // Only a beam still sitting LOADED from THIS receiving reverts.
            const c = beamNow.get(ob);
            if (!c || c.status !== "LOADED" || c.brVno !== vNo) continue;
            await tx
              .update(schema.beams)
              .set({ statusWrk: "EMPTY", receivedDate: null, brVno: null, brDate: null })
              .where(eq(schema.beams.beamNo, ob));
          }

          if (lvNo > 0) {
            // Always clear prior EXT rows, then re-post only if it still qualifies —
            // so editing into a non-postable state reverses the ledger, not orphans it.
            const mainId = await clearVoucher(tx, VTYPE_GL, lvNo);
            if (!shouldPostGl) return;

            await tx.insert(schema.transMain).values({
              id: mainId,
              fyCode,
              vtype: VTYPE_GL,
              vno: lvNo,
              vdate: header.vDate,
              accCode: partyCoa,
              narration: glNarration,
              balanceAmount: glTotal,
            });

            const details: (typeof schema.transDetail.$inferInsert)[] = [];
            let sr = 1;
            details.push({
              fyCode,
              vtype: VTYPE_GL,
              vno: lvNo,
              srno: sr++,
              accCode: warpingSizingCoa,
              partyCode: partyCoa,
              debit: glNet,
              credit: 0,
            });
            if (glGst > 0) {
              details.push({
                fyCode,
                vtype: VTYPE_GL,
                vno: lvNo,
                srno: sr++,
                accCode: gstOutputCoa,
                partyCode: partyCoa,
                debit: glGst,
                credit: 0,
              });
            }
            if (glFurther > 0) {
              details.push({
                fyCode,
                vtype: VTYPE_GL,
                vno: lvNo,
                srno: sr++,
                accCode: furtherTaxCoa,
                partyCode: partyCoa,
                debit: glFurther,
                credit: 0,
              });
            }
            details.push({
              fyCode,
              vtype: VTYPE_GL,
              vno: lvNo,
              srno: sr++,
              accCode: partyCoa,
              partyCode: partyCoa,
              debit: 0,
              credit: glTotal,
            });
            assertBalanced(details);
            await tx.insert(schema.transDetail).values(details);
          }
        });
        revalidatePath("/inventory/warped-beam");
        redirect(`/inventory/warped-beam?id=${id}`);
      } else {
        const providedVNo = ((formData.get("vNo") as string) || "").trim();
        const newId = await db.transaction(async (tx) => {
          const existing = await tx
            .select({ vNo: schema.intWarpedBeamReceiving.vNo, lvNo: schema.intWarpedBeamReceiving.lvNo })
            .from(schema.intWarpedBeamReceiving);
          const vNo = providedVNo || nextVNoFromRows(existing, "SET");
          const nextLv = existing.reduce((m, r) => Math.max(m, r.lvNo ?? 0), 0) + 1;
          const inserted = await tx
            .insert(schema.intWarpedBeamReceiving)
            .values({ ...header, vNo, lvNo: nextLv, postedDate: nowIso })
            .returning({ id: schema.intWarpedBeamReceiving.id });
          const insertedId = inserted[0].id;
          if (validLines.length) {
            await tx
              .insert(schema.intWarpedBeamReceivingLine)
              .values(validLines.map((l) => ({ ...l, receivingId: insertedId })));
          }
          // Same beam-status guard as edit: never pull a mounted
          // (KNOTTING/PRODUCTION/RUNNING) beam back to LOADED.
          const ADVANCED = new Set(["KNOTTING", "PRODUCTION", "RUNNING", "F-ROLL", "L-ROLL", "R-CUT", "RE-KNOT"]);
          const lineBeams = validLines.map((l) => l.beamNo).filter((b): b is string => !!b);
          const curStatus = new Map<string, string>();
          if (lineBeams.length) {
            const rows0 = await tx
              .select({ beamNo: schema.beams.beamNo, statusWrk: schema.beams.statusWrk })
              .from(schema.beams)
              .where(sql`${schema.beams.beamNo} IN (${sql.join(lineBeams.map((b) => sql`${b}`), sql`, `)})`);
            for (const r of rows0) curStatus.set(r.beamNo, (r.statusWrk ?? "").toUpperCase());
          }
          for (const l of validLines) {
            if (!l.beamNo || l.beamStatus !== "LOADED") continue;
            const advanced = ADVANCED.has(curStatus.get(l.beamNo) ?? "");
            // A mounted beam can't come in again until production empties it;
            // stamping a new receiving on it would restart its cycle mid-weave.
            if (advanced) continue;
            await tx
              .update(schema.beams)
              .set({
                statusWrk: "LOADED",
                // New cycle: the previous cycle's knotting mount no longer applies.
                knVno: null,
                knDate: null,
                receivedDate: header.vDate,
                brVno: vNo,
                brDate: header.vDate,
                ...(l.beamSetNo ? { beamSetNo: l.beamSetNo } : {}),
                ...(l.setNo ? { setNo: l.setNo } : {}),
                ...(l.ends != null ? { ends: l.ends } : {}),
                ...(l.beamLength != null ? { length: l.beamLength } : {}),
              })
              .where(eq(schema.beams.beamNo, l.beamNo));
          }

          if (shouldPostGl && nextLv > 0) {
            const mainId = await clearVoucher(tx, VTYPE_GL, nextLv);

            await tx.insert(schema.transMain).values({
              id: mainId,
              fyCode,
              vtype: VTYPE_GL,
              vno: nextLv,
              vdate: header.vDate,
              accCode: partyCoa,
              narration: glNarration,
              balanceAmount: glTotal,
            });

            const details: (typeof schema.transDetail.$inferInsert)[] = [];
            let sr = 1;
            details.push({
              fyCode,
              vtype: VTYPE_GL,
              vno: nextLv,
              srno: sr++,
              accCode: warpingSizingCoa,
              partyCode: partyCoa,
              debit: glNet,
              credit: 0,
            });
            if (glGst > 0) {
              details.push({
                fyCode,
                vtype: VTYPE_GL,
                vno: nextLv,
                srno: sr++,
                accCode: gstOutputCoa,
                partyCode: partyCoa,
                debit: glGst,
                credit: 0,
              });
            }
            if (glFurther > 0) {
              details.push({
                fyCode,
                vtype: VTYPE_GL,
                vno: nextLv,
                srno: sr++,
                accCode: furtherTaxCoa,
                partyCode: partyCoa,
                debit: glFurther,
                credit: 0,
              });
            }
            details.push({
              fyCode,
              vtype: VTYPE_GL,
              vno: nextLv,
              srno: sr++,
              accCode: partyCoa,
              partyCode: partyCoa,
              debit: 0,
              credit: glTotal,
            });
            assertBalanced(details);
            await tx.insert(schema.transDetail).values(details);
          }

          return insertedId;
        });
        revalidatePath("/inventory/warped-beam");
        redirect(`/inventory/warped-beam?id=${newId}`);
      }
    } catch (e: unknown) {
      const msg = (e as { message?: string })?.message ?? "unknown";
      if (/UNIQUE|constraint/i.test(msg)) {
        redirect(`/inventory/warped-beam?error=code_exists`);
      }
      throw e;
    }
    } catch (e) {
      const err = e as { message?: string; digest?: string };
      if (err.digest && err.digest.startsWith("NEXT_REDIRECT")) throw e;
      const thru = parseLockedThroughFromError(err.message ?? "");
      if (thru) redirect(`/inventory/warped-beam?error=period_locked&thru=${thru}`);
      throw e;
    }
  }

  async function deleteAction(formData: FormData) {
    "use server";
    const session = await getSession();
    if (session?.roleName !== "ADMIN") redirect("/inventory/warped-beam?error=admin_only");
    const id = intVal(formData.get("id"));
    if (id === null) return;
    const [dated] = await db.select({ d: schema.intWarpedBeamReceiving.vDate }).from(schema.intWarpedBeamReceiving).where(eq(schema.intWarpedBeamReceiving.id, id));
    await refuseIfLocked(dated?.d, "INVENTORY", `/inventory/warped-beam?id=${id}`);

    const head = await db
      .select({ lvNo: schema.intWarpedBeamReceiving.lvNo, vNo: schema.intWarpedBeamReceiving.vNo })
      .from(schema.intWarpedBeamReceiving)
      .where(eq(schema.intWarpedBeamReceiving.id, id));
    const lvNo = head[0]?.lvNo ?? 0;

    const wbrLines = await db
      .select({ beamNo: schema.intWarpedBeamReceivingLine.beamNo })
      .from(schema.intWarpedBeamReceivingLine)
      .where(eq(schema.intWarpedBeamReceivingLine.receivingId, id));
    const wbrBeams = wbrLines.map((r) => r.beamNo).filter((b): b is string => !!b);
    if (wbrBeams.length) {
      const usedInProd = await db
        .select({ beamNo: schema.intDailyProductionSet.beamNo })
        .from(schema.intDailyProductionSet)
        .where(sql`${schema.intDailyProductionSet.beamNo} IN (${sql.join(wbrBeams.map((b) => sql`${b}`), sql`, `)})`)
        .limit(1);
      if (usedInProd.length > 0) {
        redirect(`/inventory/warped-beam?id=${id}&error=has_production`);
      }
    }

    await db.transaction(async (tx) => {
      if (lvNo > 0) {
        await clearVoucher(tx, VTYPE_GL, lvNo);
      }
      const oldLines = await tx
        .select({ beamNo: schema.intWarpedBeamReceivingLine.beamNo })
        .from(schema.intWarpedBeamReceivingLine)
        .where(eq(schema.intWarpedBeamReceivingLine.receivingId, id));
      // Only un-mount beams that are still LOADED — a beam already knotted into
      // production (KNOTTING/PRODUCTION/RUNNING) keeps its lifecycle.
      const delBeams = oldLines.map((r) => r.beamNo).filter((b): b is string => !!b);
      const delStatus = new Map<string, { status: string; brVno: string | null }>();
      if (delBeams.length) {
        const rows0 = await tx
          .select({ beamNo: schema.beams.beamNo, statusWrk: schema.beams.statusWrk, brVno: schema.beams.brVno })
          .from(schema.beams)
          .where(sql`${schema.beams.beamNo} IN (${sql.join(delBeams.map((b) => sql`${b}`), sql`, `)})`);
        for (const r of rows0) delStatus.set(r.beamNo, { status: (r.statusWrk ?? "").toUpperCase(), brVno: r.brVno });
      }
      const [delHead] = await tx
        .select({ vNo: schema.intWarpedBeamReceiving.vNo })
        .from(schema.intWarpedBeamReceiving)
        .where(eq(schema.intWarpedBeamReceiving.id, id));
      for (const l of oldLines) {
        if (!l.beamNo) continue;
        // Only a beam still sitting LOADED from this receiving is released.
        const c = delStatus.get(l.beamNo);
        if (!c || c.status !== "LOADED" || c.brVno !== (delHead?.vNo ?? null)) continue;
        await tx
          .update(schema.beams)
          .set({ statusWrk: "EMPTY", receivedDate: null, brVno: null, brDate: null })
          .where(eq(schema.beams.beamNo, l.beamNo));
      }
      await tx.delete(schema.intWarpedBeamReceivingLine).where(eq(schema.intWarpedBeamReceivingLine.receivingId, id));
      await tx.delete(schema.intWarpedBeamReceiving).where(eq(schema.intWarpedBeamReceiving.id, id));
    });
    revalidatePath("/inventory/warped-beam");
    redirect(`/inventory/warped-beam`);
  }

  async function deleteBillAction(formData: FormData) {
    "use server";
    await requireAdmin("/inventory/warped-beam");
    const id = intVal(formData.get("id"));
    if (id === null) return;
    await db.transaction(async (tx) => {
      await tx
        .update(schema.intWarpedBeamReceiving)
        .set({ billNo: null, billDate: null, billDueDate: null, billingStatus: null, delBill: "Y", modifiedDate: new Date().toISOString() })
        .where(eq(schema.intWarpedBeamReceiving.id, id));
    });
    revalidatePath("/inventory/warped-beam");
    redirect(`/inventory/warped-beam?id=${id}`);
  }

  const ROWS = Math.max(3, lines.length + 2);
  const gridCellCls = "input-box mono text-[13px] py-1";
  const gridCellNumCls = "input-box mono text-[13px] py-1 text-right";
  const roCls = "input-box mono text-[13px] bg-gray-100";

  return (
    <Shell active="warped-beam">
      <div className="animate-in">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between mb-3 gap-4">
          <div>
            <h1 className="page-title">WARPED BEAM RECEIVING FROM EXTERNAL PARTIES (WVG)</h1>
            <p className="text-[13px] text-[var(--muted)] mt-2">
              {list.length} voucher{list.length === 1 ? "" : "s"}
              {findFilter ? ` matching "${findFilter}"` : ""}
            </p>
          </div>
          <ExcelExportButton
            rows={list.map((r) => ({
              vNo: r.vNo,
              vDate: r.vDate,
              type: r.type,
              gpNo: r.gpNo,
              beamReceivingFrom: r.beamReceivingFrom,
              billNo: r.billNo,
              totalAmount: r.totalAmount,
            }))}
            columns={[
              { key: "vNo", label: "V.No" },
              { key: "vDate", label: "Date" },
              { key: "type", label: "Type" },
              { key: "gpNo", label: "GP.No" },
              { key: "beamReceivingFrom", label: "Beam Receiving From" },
              { key: "billNo", label: "Bill No" },
              { key: "totalAmount", label: "Total Amount" },
            ]}
            filename="warped-beam-receiving"
            sheetName="WarpedBeamReceiving"
          />
        </div>

        {editing && !editingPosted && (
          <div className="border border-amber-500 bg-amber-50 px-4 py-2 mb-4 text-[12px] text-amber-800 no-print">
            This bill is <b>not in the ledger</b>.
            {!editing.beamReceivingFrom?.trim() || !editing.bmSaleParty?.trim()
              ? " It posts once both Beam Receiving From (sizing party) and Bm Sale Party are picked and the bill is saved."
              : (editing.totalAmount ?? 0) <= 0
                ? " Its grid Amount is 0 — enter Beam Length, Ends and the Sizing Rate, then save."
                : " Save it again to post it."}
          </div>
        )}

        {params.error === "beam_on_loom" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Not saved: {params.beams ?? "a beam"} is still mounted on a loom. Mark its last roll (L-ROLL) or EMPTY in Daily Production first, or set its Load to NO on this bill.
          </div>
        )}
        {params.error === "code_exists" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Voucher number already exists. Try again.
          </div>
        )}
        {params.error === "loaded_weight_required" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Total loaded weight must be greater than zero.
          </div>
        )}
        {params.error === "beam_length_required" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Total beam length must be greater than zero.
          </div>
        )}
        {params.error === "period_locked" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Period is locked. Cannot save for this date
            {params.thru && (
              <> — locked through <span className="mono">{params.thru}</span></>
            )}
            .
          </div>
        )}
        {params.error === "admin_only" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Only ADMIN can delete vouchers.
          </div>
        )}
        {params.error === "has_production" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Cannot delete — beams from this voucher have daily production entries. Delete the production entries first.
          </div>
        )}
        {params.error === "no_password" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Password is required to save.
          </div>
        )}
        {params.error === "wrong_password" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Incorrect password.
          </div>
        )}

        <div className="border border-black p-4 mb-3">
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div className="text-[11px] uppercase tracking-[0.1em] font-semibold">
              {isAdding ? "New — WARPED BEAM RECEIVING" : editing ? `Edit — ${editing.vNo}` : "WARPED BEAM RECEIVING"}
            </div>
            <div className="flex gap-2 no-print flex-wrap">
              <a href="/inventory/warped-beam?adding=1" className="btn btn-outline btn-sm">New</a>
              <button type="submit" form="iwb-save-form" className="btn btn-sm">Save</button>
              <PrintButton label="Print" />
              {editing ? (
                <form action={deleteAction} className="inline">
                  <input type="hidden" name="id" value={editing.id} />
                  <ConfirmButton message={`Delete warped-beam voucher ${editing.vNo}? This reverts the beams it loaded.`}>Delete</ConfirmButton>
                </form>
              ) : (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled
                  title="Save the voucher first to enable delete"
                  style={{ opacity: 0.5, cursor: "not-allowed" }}
                >
                  Delete
                </button>
              )}
              <a href="/inventory/warped-beam" className="btn btn-outline btn-sm">Exit</a>
            </div>
          </div>

          {showForm && (
            <form id="iwb-save-form" action={saveAction}>
            <PasswordGuard formId="iwb-save-form" checkAction={checkSavePasswordAction} />
              {editing && <input type="hidden" name="id" value={editing.id} />}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-x-3 gap-y-3 gform">
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Date</label>
                  <DateBox name="vDate" className="input-box mono" defaultValue={editing?.vDate ?? today()} required />
                </div>
                <div className="lg:col-span-1">
                  <label className="label block mb-1">Time</label>
                  <input name="time" className="input-box mono" defaultValue={editing?.time ?? nowTime()} />
                </div>
                <div className="lg:col-span-1 flex items-end pb-1">
                  <button type="reset" form="iwb-save-form" className="btn btn-outline btn-sm w-full" title="Clear-OK">
                    Clear-OK
                  </button>
                </div>
                <div className="lg:col-span-1">
                  <label className="label block mb-1">Type</label>
                  <select name="type" className="input-box mono" defaultValue={editing?.type ?? "SZG"}>
                    <option value="SZG">SZG</option>
                    <option value="WRP">WRP</option>
                    <option value="WVG">WVG</option>
                    <option value="EXT">EXT</option>
                  </select>
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">GP.No</label>
                  <input name="gpNo" className="input-box mono" defaultValue={editing?.gpNo ?? ""} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Freight Charges</label>
                  <input name="freightCharges" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.freightCharges ?? ""} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">V.No</label>
                  <input name="vNo" className={roCls + " font-bold"} defaultValue={editing?.vNo ?? upcomingVNo} readOnly />
                </div>
                <div className="lg:col-span-1">
                  <label className="label block mb-1">LV.No</label>
                  <input className={roCls} defaultValue={editing?.lvNo ?? lastLvNo} readOnly tabIndex={-1} />
                </div>

                <div className="lg:col-span-3">
                  <label className="label block mb-1">Beam Receiving From <span className="text-[9px] text-[var(--muted)]">(sizing party)</span></label>
                  <Combobox
                    name="beamReceivingFrom"
                    options={sizingPartyOpts}
                    defaultValue={editing?.beamReceivingFrom ?? ""}
                    placeholder="sizing party"
                  />
                </div>
                <div className="lg:col-span-3">
                  <label className="label block mb-1">Beam Stock-Loaded <span className="text-[9px] text-[var(--muted)]">(godown — locked)</span></label>
                  <input className={roCls} defaultValue={editing?.beamStockLoaded || beamLoadedGodown} readOnly tabIndex={-1} />
                  <input type="hidden" name="beamStockLoaded" defaultValue={editing?.beamStockLoaded || beamLoadedGodown} />
                </div>
                {/* Total shows at the END of the grid (below) — this top field is kept
                    hidden so the value still records + computes, but isn't shown twice. */}
                <div className="lg:col-span-2 hidden">
                  <label className="label block mb-1">Total Amount</label>
                  <input name="totalAmount" type="number" step="any" className={roCls + " text-right"} defaultValue={editing?.totalAmount ?? ""} readOnly />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Posted</label>
                  <input className={roCls + " text-[12px]"} defaultValue={editing?.postedDate?.slice(0, 10) ?? ""} readOnly tabIndex={-1} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Modified</label>
                  <input className={roCls + " text-[12px]"} defaultValue={editing?.modifiedDate?.slice(0, 10) ?? ""} readOnly tabIndex={-1} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Status</label>
                  <select name="status" className="input-box mono" defaultValue={editing?.status ?? "RUNNING"}>
                    <option value="RUNNING">RUNNING</option>
                    <option value="CLOSE">CLOSE</option>
                  </select>
                </div>

                <div className="lg:col-span-3">
                  <label className="label block mb-1">Remarks/Destination</label>
                  <input name="remarksDestination" className="input-box mono" defaultValue={editing?.remarksDestination ?? ""} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Un-Posted Bills</label>
                  <input name="unPostedBills" className="input-box mono" defaultValue={editing?.unPostedBills ?? ""} />
                </div>
                <div className="lg:col-span-2 flex items-end">
                  {editing ? (
                    <button
                      type="submit"
                      formAction={deleteBillAction}
                      className="btn btn-outline btn-sm w-full"
                      title="Delete Bill"
                    >
                      Del Bill
                    </button>
                  ) : (
                    <button type="button" disabled className="btn btn-outline btn-sm w-full opacity-50" title="Del Bill (select a voucher first)">
                      Del Bill
                    </button>
                  )}
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Bill No</label>
                  <input name="billNo" className="input-box mono" defaultValue={editing?.billNo ?? ""} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Bill Date</label>
                  <DateBox name="billDate" className="input-box mono" defaultValue={editing?.billDate ?? ""} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Bill Due Date</label>
                  <DateBox name="billDueDate" className="input-box mono" defaultValue={editing?.billDueDate ?? ""} />
                </div>
                <div className="lg:col-span-1">
                  <label className="label block mb-1">Billing Status</label>
                  <input name="billingStatus" className="input-box mono" defaultValue={editing?.billingStatus ?? ""} />
                </div>

                <div className="lg:col-span-3">
                  <label className="label block mb-1">Sizing GP.No</label>
                  <input name="sizingGpNo" className="input-box mono" defaultValue={editing?.sizingGpNo ?? ""} />
                </div>
                <div className="lg:col-span-3">
                  <label className="label block mb-1">Gp.Date</label>
                  <DateBox name="gpDate" className="input-box mono" defaultValue={editing?.gpDate ?? ""} />
                </div>
                <div className="lg:col-span-3">
                  <label className="label block mb-1">Result Count SZG</label>
                  <input name="resultCountSzg" className="input-box mono" defaultValue={editing?.resultCountSzg ?? ""} />
                </div>
                <div className="lg:col-span-3">
                  <label className="label block mb-1">Bm Sale Party <span className="text-[9px] text-[var(--muted)]">(debit — WEAVING EXPENSES)</span></label>
                  <Combobox name="bmSaleParty" options={bmSalePartyOpts} defaultValue={editing?.bmSaleParty ?? ""} placeholder="Select debit party" />
                </div>

                <div className="lg:col-span-4">
                  <label className="label block mb-1">Sizing Contract <span className="text-[9px] text-[var(--muted)]">(inventory contracts)</span></label>
                  <Combobox
                    name="sizingContNo"
                    options={sizingContractOpts}
                    defaultValue={editing?.sizingContNo ?? ""}
                    placeholder="Sizing contract…"
                  />
                  <AutoFill watch="sizingContNo" map={sizingContractMap} combos={["bmSaleParty"]} inputs={["sizingRate", "sizingRateKg"]} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Rate/Mtr <span className="text-[9px] text-[var(--muted)]">(→ grid)</span></label>
                  <input name="sizingRate" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.sizingContNo ? (sizingContractMap[editing.sizingContNo]?.sizingRate ?? "") : ""} />
                </div>
                <div className="lg:col-span-2">
                  <label className="label block mb-1">Rate/Kg</label>
                  <input name="sizingRateKg" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.sizingContNo ? (sizingContractMap[editing.sizingContNo]?.sizingRateKg ?? "") : ""} />
                </div>
                <div className="lg:col-span-12">
                  <div className="text-[11px] mono text-[var(--muted)] border border-dashed border-[var(--border-light)] px-3 py-1 bg-gray-50">
                    Sizing formula:&nbsp; <b>Amount = Beam Length × Ends ÷ 1693.20 × Result Count SZG × Sizing Rate</b> <span className="text-[var(--muted)]">(Result Count SZG optional — leave blank to skip the multiplication; amount still computes)</span>
                  </div>
                </div>
              </div>

              <div className="mt-6 border border-black">
                <div className="overflow-x-auto">
                  <table style={{ minWidth: 1900 }}>
                    <thead>
                      <tr>
                        <th style={{ width: 40 }}>Sr#</th>
                        <th style={{ width: 100 }}>R.Date</th>
                        <th style={{ width: 100 }}>Yarn Lot No</th>
                        <th style={{ width: 90 }}>Yarn Brand</th>
                        <th style={{ width: 70 }}>Set No</th>
                        <th style={{ width: 80 }}>Beam Set No</th>
                        <th style={{ width: 70 }}>Beam No</th>
                        <th style={{ width: 80 }}>Beam Status</th>
                        <th style={{ width: 60 }} title="YES loads this beam on save; NO keeps it out of knotting until it is loaded">Load</th>
                        <th style={{ width: 90 }} className="text-right">Beam Length</th>
                        <th style={{ width: 70 }} className="text-right">Width</th>
                        <th style={{ width: 70 }} className="text-right">Ends</th>
                        <th style={{ width: 80 }} className="text-right">Rate/Mtr</th>
                        <th style={{ width: 80 }} className="text-right">Rate/Kg</th>
                        <th style={{ width: 90 }} className="text-right">Amount</th>
                        <th style={{ width: 80 }}>GP NO</th>
                        <th style={{ width: 40 }}>Upd</th>
                      </tr>
                    </thead>
                    <tbody id="iwb-lines">
                      {Array.from({ length: ROWS }).map((_, i) => {
                        const l = lines[i];
                        const live = l?.beamNo ? (liveStatusByNo.get(l.beamNo) ?? "").toUpperCase() : "";
                        // Loaded and already knotted / woven out: NO would undo nothing real.
                        const loadLocked = l?.beamStatus === "LOADED" && live !== "" && live !== "LOADED";
                        return (
                          <tr key={i}>
                            <td className="mono text-[11px] text-center whitespace-nowrap">
                              {/* Cancel-line cross: clears this row's inputs so save
                                  drops it. Empty-row guard on save skips blank lines. */}
                              <button
                                type="button"
                                data-row-erase
                                title="Cancel line"
                                className="text-red-600 hover:text-red-800 font-bold mr-1"
                                style={{ fontSize: 12, lineHeight: 1 }}
                              >
                                ✕
                              </button>
                              {i + 1}
                            </td>
                            <td><DateBox name="rDate" className={gridCellCls} defaultValue={l?.rDate ?? ""} /></td>
                            <td><input name="yarnLotNo" className={gridCellCls} defaultValue={l?.yarnLotNo ?? ""} /></td>
                            <td><input name="yarnBrand" list="iwb-brands" className={gridCellCls} defaultValue={l?.yarnBrand ?? ""} /></td>
                            <td><input name="setNo" className={gridCellCls} defaultValue={l?.setNo ?? ""} /></td>
                            <td><input name="beamSetNo" className={gridCellCls} defaultValue={l?.beamSetNo ?? ""} /></td>
                            <td><input name="beamNo" list="iwb-beam-list" className={gridCellCls} defaultValue={l?.beamNo ?? ""} /></td>
                            <td><input className={gridCellCls + " bg-gray-100"} defaultValue={l?.beamNo ? (liveStatusByNo.get(l.beamNo) || "LOADED") : l?.beamStatus ?? ""} readOnly tabIndex={-1} title="Live beam status — updates after knotting / production" /></td>
                            <td>
                              {loadLocked ? (
                                <>
                                  <input type="hidden" name="loadLine" value="YES" />
                                  <input className={gridCellCls + " bg-gray-100"} value="YES" readOnly tabIndex={-1} title={`Already ${live} — cannot be un-loaded`} />
                                </>
                              ) : (
                                <select name="loadLine" className={gridCellCls} defaultValue={l?.beamStatus === "LOADED" ? "YES" : "NO"}>
                                  <option value="NO">NO</option>
                                  <option value="YES">YES</option>
                                </select>
                              )}
                            </td>
                            <td><input name="beamLength" type="number" step="any" className={gridCellNumCls} defaultValue={l?.beamLength ?? ""} /></td>
                            <td><input name="width" type="number" step="any" className={gridCellNumCls} defaultValue={l?.width ?? ""} /></td>
                            <td><input name="ends" type="number" step="1" className={gridCellNumCls} defaultValue={l?.ends ?? ""} /></td>
                            <td><input name="conv" type="number" step="any" className={gridCellNumCls + " bg-gray-100"} defaultValue={l?.conv ?? ""} readOnly tabIndex={-1} /></td>
                            <td><input name="rateKgLine" type="number" step="any" className={gridCellNumCls + " bg-gray-100"} defaultValue="" readOnly tabIndex={-1} /></td>
                            <td><input name="amount" type="number" step="any" className={gridCellNumCls + " bg-gray-100"} defaultValue={l?.amount ?? ""} readOnly tabIndex={-1} /></td>
                            <td><input name="gpNoLine" className={gridCellCls} defaultValue={l?.gpNoLine ?? ""} /></td>
                            <td className="mono text-[10px] text-center text-[var(--muted)]">
                              {/* UPD: X once the beam has been uploaded (LOADED and
                                  beyond — knotting/production see it). Blank until
                                  then, so the operator can see at a glance which
                                  lines have propagated. */}
                              {l?.beamNo && (liveStatusByNo.get(l.beamNo) || "LOADED") !== "EMPTY" ? "X" : ""}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <RowErase tbodyId="iwb-lines" />
                <div className="text-[10px] text-[var(--muted)] mt-2 px-2">
                  Empty rows are ignored on save. On update, lines are replaced with the current grid.
                  Only lines with Load = YES mark their beam LOADED on save; switching a line back to NO
                  returns its beam (until it is knotted).
                </div>
                {/* Grid totals — sum of Beam Length and Amount across the rows. */}
                <div className="grid grid-cols-3 gap-2 mt-2 px-2 pb-2">
                  <div>
                    <label className="label block mb-1">Total Length</label>
                    <input name="total_length_disp" className={roCls + " text-right font-bold"} readOnly tabIndex={-1} />
                  </div>
                  <div>
                    <label className="label block mb-1">Avg Ends</label>
                    <input name="avg_ends_disp" className={roCls + " text-right font-bold"} readOnly tabIndex={-1} />
                  </div>
                  <div>
                    <label className="label block mb-1">Total Amount</label>
                    <input name="total_amount_disp" className={roCls + " text-right font-bold"} readOnly tabIndex={-1} />
                  </div>
                </div>
              </div>

              <datalist id="iwb-beam-list">
                {beamRows.map((b) => (
                  <option key={b.beamNo} value={b.beamNo}>
                    {b.statusWrk}
                  </option>
                ))}
              </datalist>
              <datalist id="iwb-brands">
                {brandRows.map((b) => (
                  <option key={b.name} value={b.name} />
                ))}
              </datalist>
              <RowAutoFill watch="beamNo" map={beamFillMap} />
              <WarpedBeamCalc />

              <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-3 border border-black p-4">
                <div className="lg:col-span-3 border-r border-[var(--border-light)] pr-3">
                  <div className="text-[11px] uppercase tracking-[0.1em] font-semibold mb-2">WT In Kgs / Total Kgs</div>
                  <div className="grid grid-cols-3 gap-2 items-end">
                    <div className="text-[10px] font-semibold">Bags</div>
                    <div><label className="label block mb-1">Qty</label><input name="bagsQty" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.bagsQty ?? ""} /></div>
                    <div><label className="label block mb-1">Kgs</label><input name="bagsWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.bagsWeight ?? ""} /></div>
                    <div className="text-[10px] font-semibold">Cones</div>
                    <div><input name="conesQty" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.conesQty ?? ""} /></div>
                    <div><input name="conesWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.conesWeight ?? ""} /></div>
                  </div>
                </div>
                <div className="lg:col-span-3 border-r border-[var(--border-light)] pr-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div><label className="label block mb-1">Gulley</label><input name="gulley" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.gulley ?? ""} /></div>
                    <div><label className="label block mb-1">Weight</label><input name="gulleyWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.gulleyWeight ?? ""} /></div>
                    <div><label className="label block mb-1">Emt.Bag</label><input name="emtBag" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.emtBag ?? ""} /></div>
                    <div><label className="label block mb-1">Weight</label><input name="emtBagWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.emtBagWeight ?? ""} /></div>
                    <div><label className="label block mb-1">Shoper</label><input name="shoper" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.shoper ?? ""} /></div>
                    <div><label className="label block mb-1">Weight</label><input name="shoperWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.shoperWeight ?? ""} /></div>
                    <div><label className="label block mb-1">Waste</label><input name="waste" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.waste ?? ""} /></div>
                    <div><label className="label block mb-1">Weight</label><input name="wasteWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.wasteWeight ?? ""} /></div>
                    <div><label className="label block mb-1">Gatta</label><input name="gatta" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.gatta ?? ""} /></div>
                    <div><label className="label block mb-1">Weight</label><input name="gattaWeight" className="input-box mono text-right" type="number" step="any" defaultValue={editing?.gattaWeight ?? ""} /></div>
                    <div><label className="label block mb-1">Head Cone Qty</label><input name="headConeQty" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.headConeQty ?? ""} /></div>
                    <div><label className="label block mb-1">Kgs</label><input name="headConeKgs" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.headConeKgs ?? ""} /></div>
                  </div>
                </div>
                <div className="lg:col-span-6">
                  <div className="grid grid-cols-2 gap-2">
                    <div><label className="label block mb-1">Net Weight (Kg) <span className="text-[9px] text-[var(--muted)]">(bags+cones − packing)</span></label><input name="netWeightDisp" type="number" step="any" className="input-box mono text-right bg-gray-100" defaultValue="" readOnly tabIndex={-1} /></div>
                    <div><label className="label block mb-1">Net Weight Rate (Kg) <span className="text-[9px] text-[var(--muted)]">(auto: godown yarn stock)</span></label><input name="netWeightRate" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.netWeightRate ?? godownYarnRateKg ?? ""} /></div>
                    <div><label className="label block mb-1">Total Amount</label><input name="totalAmountFinal" type="number" step="any" className="input-box mono text-right bg-gray-100" defaultValue={editing?.totalAmountFinal ?? ""} readOnly tabIndex={-1} /></div>
                    <div><label className="label block mb-1">Gst / Ftx</label><input name="gstFtx" type="number" step="any" className="input-box mono text-right" defaultValue={editing?.gstFtx ?? ""} /></div>
                    <div className="col-span-2"><label className="label block mb-1">Amt Tot</label><input name="amtTot" type="number" step="any" className="input-box mono text-right bg-green-50" defaultValue={editing?.amtTot ?? ""} readOnly tabIndex={-1} /></div>
                  </div>
                </div>
              </div>

              <div className="flex items-end gap-2 mt-6 no-print flex-wrap">
                <input type="password" name="save_password" placeholder="Password" required className="input-box mono" style={{ width: 120, height: 28 }} autoComplete="off" />
                <button type="submit" className="btn btn-sm">Save</button>
                <a href="/inventory/warped-beam?adding=1" className="btn btn-outline btn-sm">New</a>
                <PrintButton />
                <a href="/inventory/warped-beam" className="btn btn-outline btn-sm">Exit</a>
                <div className="ml-auto flex items-end gap-4">
                  {editing ? (
                    <form action={deleteAction} className="inline">
                      <input type="hidden" name="id" value={editing.id} />
                      <ConfirmButton message={`Delete warped-beam voucher ${editing.vNo}? This reverts the beams it loaded.`}>Delete</ConfirmButton>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled
                      title="Save the voucher first to enable delete"
                      style={{ opacity: 0.5, cursor: "not-allowed" }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}
        </div>

        <div className="border border-black">
          <div className="flex items-center justify-between px-4 py-3 border-b-2 border-black">
            <div className="text-[11px] uppercase tracking-[0.1em] font-semibold">Vouchers</div>
            <form className="flex gap-2" method="GET" action="/inventory/warped-beam">
              <input name="find" className="input-box mono" defaultValue={params.find ?? ""} placeholder="Find V.No / Party / GP / Bill" />
              <button className="btn btn-outline btn-sm" type="submit">Find</button>
              {findFilter && <a href="/inventory/warped-beam" className="btn btn-outline btn-sm">Clear</a>}
            </form>
          </div>
          <div className="overflow-x-auto" style={{ maxHeight: "50vh", overflowY: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>V.No</th>
                  <th>Date</th>
                  <th>Type</th>
                  <th>GP.No</th>
                  <th>Beam Receiving From</th>
                  <th>Bill No</th>
                  <th>Bill Status</th>
                  <th>Status</th>
                  <th className="text-right">Total Amount</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const isSel = r.id === selected?.id;
                  const href = `/inventory/warped-beam?id=${r.id}`;
                  const style = { color: isSel ? "white" : "inherit" } as const;
                  return (
                    <tr key={r.id} className={isSel ? "bg-black text-white" : "cursor-pointer hover:bg-gray-50"}>
                      <td className="mono text-[13px]"><a href={href} className="no-underline block" style={style}>
                        {r.vNo}
                        {setByReceivingId.get(r.id) && <div className="text-[11px]" style={{ color: isSel ? "#aaa" : "var(--accent)" }}>SET-{setByReceivingId.get(r.id)}</div>}
                      </a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={style}>{r.vDate}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={style}>{r.type}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={style}>{r.gpNo ?? "-"}</a></td>
                      <td className="text-[13px]"><a href={href} className="no-underline block" style={style}>
                        <div>{r.beamReceivingFrom ?? "-"}</div>
                        {r.beamReceivingFrom && partyDescByCode.get(r.beamReceivingFrom) && (
                          <div className="text-[11px] text-[var(--muted)]">{partyDescByCode.get(r.beamReceivingFrom)}</div>
                        )}
                      </a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={style}>{r.billNo ?? "-"}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={style}>{r.billingStatus ?? "-"}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={style}>
                        <span className={r.status === "CLOSE" ? "text-[var(--muted)]" : "font-bold"}>{r.status ?? "RUNNING"}</span>
                      </a></td>
                      <td className="mono text-[12px] text-right"><a href={href} className="no-underline block" style={style}>{r.totalAmount ?? "-"}</a></td>
                    </tr>
                  );
                })}
                {list.length === 0 && (
                  <tr><td colSpan={9} className="text-center text-[13px] text-[var(--muted)] py-6">No vouchers. Click <b>New</b> above to create one.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Shell>
  );
}
