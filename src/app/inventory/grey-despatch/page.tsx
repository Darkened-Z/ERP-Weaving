import { Shell } from "@/components/shell";
import { ExcelExportButton } from "@/components/excel-export-button";
import { PrintButton } from "@/components/print-button";
import { PasswordGuard } from "@/components/password-guard";
import { checkSavePasswordAction } from "@/lib/auth-actions";
import { Combobox } from "@/components/combobox";
import { FindingPicker } from "@/components/finding-picker";
import { GreyQualityPicker } from "@/components/grey-quality-picker";
import { AutoFill, RowAutoFill } from "@/components/auto-fill";
import { ConfirmButton } from "@/components/confirm-button";
import { DespatchAmountCalc, CountGridFiller, DesignThansFill } from "@/components/production-calc";
import { db, schema } from "@/db";
import { fyCodeForDate, clearVoucher } from "@/lib/gl-post";
import { and, eq, inArray, isNotNull, ne, or, sql, desc } from "drizzle-orm";
import { assertPeriodOpen, parseLockedThroughFromError, refuseIfLocked } from "@/lib/period-lock";
import { getSession, verifySavePassword } from "@/lib/auth";
import { today, nowTime } from "@/lib/time";
import { acc } from "@/lib/gl-accounts";
import { WVG_CONVERSION_PREFIX } from "@/lib/coa-heads";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { num, intVal, txt, nextVNoFromRows, escLike } from "@/lib/form";
import { DateBox } from "@/components/date-box";

export const dynamic = "force-dynamic";

const VTYPE = "GDP";


const round2 = (v: number) => Math.round(v * 100) / 100;

const LINE_ROWS = 500;
const COUNT_ROWS = 5;

export default async function GreyDespatchPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; adding?: string; error?: string; find?: string; pending?: string; contract?: string; thru?: string; thans?: string }>;
}) {
  const params = await searchParams;
  const idParam = params.id ? parseInt(params.id, 10) : NaN;
  const isEditing = Number.isFinite(idParam) && idParam > 0;
  const isAdding = params.adding === "1";

  const findFilter = params.find?.trim();
  const escFind = findFilter != null ? escLike(findFilter) : undefined;
  const pat = escFind ? `%${escFind}%` : "";

  const despatches = findFilter
    ? await db
        .select()
        .from(schema.intGreyDespatch)
        .where(sql`
          ${schema.intGreyDespatch.vNo} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intGreyDespatch.party} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intGreyDespatch.doParty} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intGreyDespatch.despatchTo} LIKE ${pat} ESCAPE '\\' OR
          ${schema.intGreyDespatch.gpNo} LIKE ${pat} ESCAPE '\\'
        `)
        .orderBy(desc(schema.intGreyDespatch.id))
    : await db
        .select()
        .from(schema.intGreyDespatch)
        .orderBy(desc(schema.intGreyDespatch.id));

  const selected = isEditing ? despatches.find((d) => d.id === idParam) ?? null : null;
  const formItem = isAdding ? null : selected;
  // GST / further tax are stored as amounts; the rate boxes start from the rate
  // those amounts imply, so re-saving keeps the tax instead of zeroing it.
  const rateOf = (tax: number | null | undefined) => {
    const base = Number(formItem?.amnt ?? 0);
    return base > 0 && tax ? Math.round((Number(tax) / base) * 100 * 10000) / 10000 : 0;
  };

  const lineRows = formItem
    ? await db
        .select()
        .from(schema.intGreyDespatchLine)
        .where(eq(schema.intGreyDespatchLine.despatchId, formItem.id))
        .orderBy(schema.intGreyDespatchLine.srNo)
    : [];

  const countRows = formItem
    ? await db
        .select()
        .from(schema.intGreyDespatchUpdateCount)
        .where(eq(schema.intGreyDespatchUpdateCount.despatchId, formItem.id))
        .orderBy(schema.intGreyDespatchUpdateCount.id)
    : [];

  const lineGrid = Array.from({ length: Math.max(LINE_ROWS, lineRows.length) }, (_, i) => lineRows[i] ?? null);
  const savedThanSerials = lineRows
    .map((l) => (l.tSrNo as unknown as string | null))
    .filter((v): v is string => !!v);
  // Qty Mtrs has no column of its own — it is Σ line length, same number the save
  // guards check the grid against.
  const savedQtyMtrs = lineRows.length ? round2(lineRows.reduce((s, l) => s + (l.lengthMtrs ?? 0), 0)) : "";
  const countGrid = Array.from({ length: Math.max(COUNT_ROWS, countRows.length) }, (_, i) => countRows[i] ?? null);

  const upcomingVNo = nextVNoFromRows(despatches, "IGD");

  // LV.No / L.No display = last saved max, read-only.
  const lNoRow = await db
    .select({ m: sql<number>`COALESCE(MAX(${schema.intGreyDespatch.lNo}),0)` })
    .from(schema.intGreyDespatch);
  // L.No doubles as the GL voucher number, so a new despatch takes the NEXT one.
  // Showing the max meant the very first despatch carried L.No 0, and the ledger
  // post is guarded on `vno > 0` — the voucher saved with no GL entry at all.
  const maxLNo = Number(lNoRow[0]?.m ?? 0);
  const nextLNoDisplay = maxLNo + 1;

  // Parties (level>=4).
  const parties = await db
    .select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description })
    .from(schema.chartOfAccounts)
    .where(sql`${schema.chartOfAccounts.level} >= 5`)
    .orderBy(schema.chartOfAccounts.description);
  // Party = the conversion party the cloth was woven for, i.e. the daily
  // production voucher's Yarn Cost Party. Same head daily production uses
  // (WVG 1.01.01.01.*) — the unfiltered level-5 list offered 400+ accounts.
  const partyOpts = parties
    .filter((p) => String(p.code).startsWith(WVG_CONVERSION_PREFIX))
    .map((p) => ({ value: p.description, label: `${p.code} — ${p.description}` }));
  const partyCodeByDesc = new Map(parties.map((p) => [p.description, p.code]));

  const yarnCountList = await db
    .select({ countCode: schema.yarnCounts.countCode, description: schema.yarnCounts.description, type: schema.yarnCounts.type })
    .from(schema.yarnCounts)
    .where(eq(schema.yarnCounts.status, "A"))
    .orderBy(schema.yarnCounts.countCode);
  const ucCountFillMap: Record<string, Record<string, string>> = {};
  for (const c of yarnCountList) {
    for (let i = 1; i <= 12; i++) {
      (ucCountFillMap[String(c.countCode)] ??= {})[`uc_desc_${i}`] = [c.description ?? "", c.type ?? ""].filter(Boolean).join(" ");
      (ucCountFillMap[String(c.countCode)] ??= {})[`uc_type_${i}`] = c.type ?? "";
    }
  }
  // Server-side backstop so an old row (countDescription blank in the DB) still
  // renders the description, and so a code typed by hand — without ever picking
  // the datalist option — still shows its description on reload.
  // Count Description carries count AND blend ("36/s PV 90;10") — the count alone
  // does not identify the yarn, and the contract's warp/weft rows spell it the
  // same way, so the despatch and the contract read alike.
  const descByCode = new Map(
    yarnCountList.map((c) => [String(c.countCode), [c.description ?? "", c.type ?? ""].filter(Boolean).join(" ")]),
  );
  const typeByCode = new Map(yarnCountList.map((c) => [String(c.countCode), c.type ?? ""]));

  // Grey construction master → GreyQualityPicker rows + count labels (Oracle FINDING GREY QUALITY parity).
  const greyList = await db
    .select({
      code: schema.greyConstruction.code,
      description: schema.greyConstruction.description,
      reed: schema.greyConstruction.reed,
      pick: schema.greyConstruction.pick,
      width: schema.greyConstruction.width,
      warpCount: schema.greyConstruction.warpCount,
      warp2: schema.greyConstruction.warp2,
      warp3: schema.greyConstruction.warp3,
      warp4: schema.greyConstruction.warp4,
      warp5: schema.greyConstruction.warp5,
      warp6: schema.greyConstruction.warp6,
      warp7: schema.greyConstruction.warp7,
      warp8: schema.greyConstruction.warp8,
      weftCount: schema.greyConstruction.weftCount,
      weft2: schema.greyConstruction.weft2,
      weft3: schema.greyConstruction.weft3,
      weft4: schema.greyConstruction.weft4,
      weft5: schema.greyConstruction.weft5,
      weft6: schema.greyConstruction.weft6,
      weft7: schema.greyConstruction.weft7,
      weft8: schema.greyConstruction.weft8,
      status: schema.greyConstruction.status,
    })
    .from(schema.greyConstruction)
    .orderBy(schema.greyConstruction.code);
  const greyPickerRows = greyList.map((g) => ({
    code: g.code,
    reed: (g.reed ?? null) as number | null,
    pick: (g.pick ?? null) as number | null,
    width: (g.width ?? null) as number | null,
    description: g.description ?? "",
    warpCounts: [g.warpCount, g.warp2, g.warp3, g.warp4, g.warp5, g.warp6, g.warp7, g.warp8].map((x) => (x ?? "") as string),
    weftCounts: [g.weftCount, g.weft2, g.weft3, g.weft4, g.weft5, g.weft6, g.weft7, g.weft8].map((x) => (x ?? "") as string),
    status: (g.status ?? "A") as string,
  }));
  const greyCountLabels: Record<string, string> = Object.fromEntries(
    yarnCountList.map((y) => [
      String(y.countCode).trim().toLowerCase(),
      `${y.countCode} — ${y.description}${y.type ? ` ${y.type}` : ""}`,
    ])
  );

  // Yarn masters → blend / brand datalists.
  const blendList = await db
    .select({ description: schema.yarnBlends.description })
    .from(schema.yarnBlends)
    .orderBy(schema.yarnBlends.description);
  const brandList = await db
    .select({ name: schema.yarnBrands.name })
    .from(schema.yarnBrands)
    .orderBy(schema.yarnBrands.name);

  // Running conv contracts from BOTH internal (IGCC) + external (GCC) tables —
  // the mill's live contracts are external, so the picker must show both.
  const intContracts = await db
    .select()
    .from(schema.intGreyConversionContract)
    .where(eq(schema.intGreyConversionContract.status, "R"))
    .orderBy(schema.intGreyConversionContract.contNo);
  const extContracts = await db
    .select()
    .from(schema.extGreyConvContract)
    .where(eq(schema.extGreyConvContract.status, "R"))
    .orderBy(schema.extGreyConvContract.contNo);
  const contracts = [
    ...intContracts.map((c) => ({ contNo: c.contNo, party: c.party, convRatePerMtr: c.convRatePerMtr, designNo: c.designNo, grayCode: c.grayCode, width: c.width, productName: c.productName, productQuality: c.productQuality, grayRatePerMtr: c.grayRatePerMtr, contDate: c.contDate, loomType: c.loomType, weaveFrame: c.weaveFrame, id: c.id, read: c.read, pick: c.pick, grayQltyCode: c.grayQltyCode, external: false })),
    ...extContracts.map((c) => ({ contNo: c.contNo, party: c.party, convRatePerMtr: c.convRatePerMtr, designNo: c.designNo, grayCode: c.grayCode, width: c.width, productName: c.productName, productQuality: c.productQuality, grayRatePerMtr: c.grayRatePerMtr, contDate: c.contDate, loomType: c.loomType, weaveFrame: c.weaveFrame, id: c.id, read: null, pick: null, grayQltyCode: null, external: true })),
  ];

  // Contract quality line — the woven construction, read straight off the
  // contract and its warp/weft rows: "<read> X <pick>  <warp descr> - <weft descr>",
  // e.g. "124 X 88  36/s PV 90;10 - 36/s PV 90;10". The warp/weft descr already
  // carries count AND blend, which is exactly what the despatch needs to show.
  const intContractIds = intContracts.map((c) => c.id);
  const warpRows = intContractIds.length
    ? await db
        .select({ contractId: schema.intGreyConversionWarp.contractId, descr: schema.intGreyConversionWarp.descr, srNo: schema.intGreyConversionWarp.srNo })
        .from(schema.intGreyConversionWarp)
        .where(inArray(schema.intGreyConversionWarp.contractId, intContractIds))
        .orderBy(schema.intGreyConversionWarp.srNo)
    : [];
  const weftRows = intContractIds.length
    ? await db
        .select({ contractId: schema.intGreyConversionWeft.contractId, descr: schema.intGreyConversionWeft.descr, srNo: schema.intGreyConversionWeft.srNo })
        .from(schema.intGreyConversionWeft)
        .where(inArray(schema.intGreyConversionWeft.contractId, intContractIds))
        .orderBy(schema.intGreyConversionWeft.srNo)
    : [];
  const firstDescr = (rows: { contractId: number | null; descr: string | null }[], id: number) =>
    rows.find((r) => r.contractId === id && r.descr)?.descr ?? "";
  const qualityByCont: Record<string, string> = {};
  for (const c of contracts) {
    if (c.external || c.id == null) continue;
    const warp = firstDescr(warpRows, c.id);
    const weft = firstDescr(weftRows, c.id);
    const rp = c.read != null && c.pick != null ? `${c.read} X ${c.pick}` : "";
    const yarn = warp && weft ? `${warp} - ${weft}` : warp || weft;
    qualityByCont[c.contNo] = [rp, yarn].filter(Boolean).join("  ");
  }
  // Owner: contract number first, then what it weaves, party last — a than is
  // picked by quality, so the product has to be readable without opening it.
  // Oracle CONV. CONT LIST: contract, what it is, what it is made of, and both
  // rates. A than is picked by quality, so the list has to say so on its face.
  const contractPickerRows = contracts.map((c) => ({
    value: c.contNo,
    code: c.contNo,
    description: c.productName ?? c.productQuality ?? "",
    filterKey: c.party ?? "",
    cells: {
      contNo: c.contNo,
      prdName: c.productName ?? "",
      prdQlty: c.productQuality ?? "",
      convRate: c.convRatePerMtr ?? "",
      greyRate: c.grayRatePerMtr ?? "",
      contDate: c.contDate ?? "",
    },
  }));
  const contractCols = [
    { key: "contNo", label: "Cont No", width: 90 },
    { key: "prdName", label: "Product Name", width: 150 },
    { key: "prdQlty", label: "Product Coding", width: 210 },
    { key: "convRate", label: "Conv Rate", width: 80, align: "right" as const },
    { key: "greyRate", label: "Grey Rate", width: 80, align: "right" as const },
    { key: "contDate", label: "Cont Date", width: 95 },
  ];
  const contractFillMap: Record<string, Record<string, string | number | null>> = {};
  const contractPartyMap: Record<string, string | null> = {};
  for (const c of contracts) {
    contractFillMap[c.contNo] = {
      party: c.party ?? "",
      conv_rate: c.convRatePerMtr ?? 1, // Default conv rate = 1 when contract chosen.
      design_no: c.designNo ?? "",
      // gray_code is frequently null on the contract while gray_qlty_code carries
      // the real construction code — fall back to it rather than leaving the
      // picker on "Select construction".
      grey_code: c.grayCode ?? c.grayQltyCode ?? "",
      grey_quality_disp: qualityByCont[c.contNo] ?? "",
      width: c.width ?? "",
      product_brand: c.productName ?? "",
      loom_type: c.loomType ?? "",
      ft_weave: c.weaveFrame ?? "",
      gst_rate: 0,
      ftx_rate: 0,
    };
    contractPartyMap[c.contNo] = c.party ?? null;
  }
  const contractRowsByContNo: Record<string, {
    count?: string | null;
    calCount?: number | null;
    ends?: number | null;
    ratePerLbs?: number | null;
    wtPerMtr?: number | null;
    costPerMtr?: number | null;
  }[]> = {};
  type CntRow = { contractId: number; count: string | null; calCount: number | null; ends: number | null; ratePerLbs: number | null; wtPerMtr: number | null; costPerMtr: number | null };
  const pushRows = async (
    warpTbl: typeof schema.intGreyConversionWarp | typeof schema.extGreyConvWarp,
    weftTbl: typeof schema.intGreyConversionWeft | typeof schema.extGreyConvWeft,
    ids: number[],
    id2cn: Map<number, string>,
  ) => {
    if (!ids.length) return;
    const rows = [
      ...(await db.select().from(warpTbl).where(inArray(warpTbl.contractId, ids))),
      ...(await db.select().from(weftTbl).where(inArray(weftTbl.contractId, ids))),
    ] as unknown as CntRow[];
    for (const r of rows) {
      const cn = id2cn.get(r.contractId);
      if (!cn) continue;
      (contractRowsByContNo[cn] ||= []).push({
        count: r.count ?? null, calCount: r.calCount ?? null, ends: r.ends ?? null,
        ratePerLbs: r.ratePerLbs ?? null, wtPerMtr: r.wtPerMtr ?? null, costPerMtr: r.costPerMtr ?? null,
      });
    }
  };
  await pushRows(schema.intGreyConversionWarp, schema.intGreyConversionWeft, intContracts.map((c) => c.id), new Map(intContracts.map((c) => [c.id, c.contNo])));
  await pushRows(schema.extGreyConvWarp, schema.extGreyConvWeft, extContracts.map((c) => c.id), new Map(extContracts.map((c) => [c.id, c.contNo])));

  // Prior distinct values → datalists.
  const priorSup = await db
    .selectDistinct({ v: schema.intGreyDespatch.supervisor })
    .from(schema.intGreyDespatch)
    .where(isNotNull(schema.intGreyDespatch.supervisor));
  const priorVeh = await db
    .selectDistinct({ v: schema.intGreyDespatch.vehicleNo })
    .from(schema.intGreyDespatch)
    .where(isNotNull(schema.intGreyDespatch.vehicleNo));
  const priorDrv = await db
    .selectDistinct({ v: schema.intGreyDespatch.driver })
    .from(schema.intGreyDespatch)
    .where(isNotNull(schema.intGreyDespatch.driver));
  const priorGp = await db
    .selectDistinct({ v: schema.intGreyDespatch.gpNo })
    .from(schema.intGreyDespatch)
    .where(isNotNull(schema.intGreyDespatch.gpNo));
  const shedList = await db
    .selectDistinct({ v: schema.looms.shed })
    .from(schema.looms)
    .orderBy(schema.looms.shed);

  const godownAccounts = await db
    .select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description })
    .from(schema.chartOfAccounts)
    .where(sql`${schema.chartOfAccounts.code} LIKE '1.01.25.01.%'`)
    .orderBy(schema.chartOfAccounts.description);
  const godownOpts = godownAccounts.map((g) => ({ value: g.code ?? "", label: `${g.code} — ${g.description}` }));

  const printingAccounts = await db
    .select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description })
    .from(schema.chartOfAccounts)
    .where(sql`${schema.chartOfAccounts.code} LIKE '3.03.31.%'`)
    .orderBy(schema.chartOfAccounts.description);
  const printingOpts = printingAccounts.map((p) => ({ value: p.description ?? "", label: `${p.code} — ${p.description}` }));

  // Pending thans panel: show for the selected contract on a saved voucher, or via ?pending=1&contract=.
  const pendingContract =
    (formItem?.convContNo && formItem.convContNo.trim()) ||
    (params.pending === "1" ? params.contract?.trim() ?? "" : "");
  const pendingParty = pendingContract ? contractPartyMap[pendingContract] ?? null : null;
  const pendingThans = pendingParty
    ? await db
        .select({
          mm: schema.intDailyProductionSet.mmThanSrNo,
          totalCount: schema.intDailyProductionSet.totalCount,
          beamNo: schema.intDailyProductionSet.beamNo,
          setHash: schema.intDailyProductionSet.setHash,
          vNo: schema.intDailyProduction.vNo,
          vDate: schema.intDailyProduction.vDate,
        })
        .from(schema.intDailyProductionSet)
        .innerJoin(
          schema.intDailyProduction,
          eq(schema.intDailyProductionSet.productionId, schema.intDailyProduction.id)
        )
        .where(
          and(
            eq(schema.intDailyProduction.convContParty, pendingParty),
            isNotNull(schema.intDailyProductionSet.mmThanSrNo),
            or(
              sql`${schema.intDailyProductionSet.dlvStatus} IS NULL`,
              ne(schema.intDailyProductionSet.dlvStatus, "Y")
            )
          )
        )
        .orderBy(schema.intDailyProductionSet.mmThanSrNo)
    : [];

  async function saveDespatch(formData: FormData) {
    "use server";
    try {
    const idRaw = formData.get("id") as string | null;
    const id = idRaw ? parseInt(idRaw, 10) : NaN;
    const isUpdate = Number.isFinite(id) && id > 0;
    await verifySavePassword(formData.get("save_password") as string, isUpdate ? `/inventory/grey-despatch?id=${id}` : "/inventory/grey-despatch?adding=1");
    await assertPeriodOpen(txt(formData.get("v_date")) ?? today(), "INVENTORY");
    // An edit can't move a voucher out of a locked period either.
    if (isUpdate) {
      const [old] = await db.select({ d: schema.intGreyDespatch.vDate }).from(schema.intGreyDespatch).where(eq(schema.intGreyDespatch.id, id));
      if (old?.d) await assertPeriodOpen(old.d, "INVENTORY");
    }

    const data = {
      vDate: txt(formData.get("v_date")) ?? today(),
      time: txt(formData.get("time")),
      lNo: intVal(formData.get("l_no")),
      doVNoFrom: txt(formData.get("do_v_no_from")),
      doVNoTo: txt(formData.get("do_v_no_to")),
      setHashAllThanPrdHashSetHash: txt(formData.get("set_hash_all_than_prd_hash_set_hash")),
      despatchTo: txt(formData.get("despatch_to")),
      despatchLocation: txt(formData.get("despatch_location")),
      despatchFrom: txt(formData.get("despatch_from")),
      convContNo: txt(formData.get("conv_cont_no")),
      postLotNo: txt(formData.get("post_lot_no")),
      shedNo: txt(formData.get("shed_no")),
      party: txt(formData.get("party")),
      doParty: txt(formData.get("do_party")),
      thanQty: num(formData.get("than_qty")),
      convRate: num(formData.get("conv_rate")),
      // amnt / gst / further / amt_tot are always recomputed server-side below.
      amnt: 0 as number | null,
      gst: 0 as number | null,
      further: 0 as number | null,
      gpNo: txt(formData.get("gp_no")),
      gpDate: txt(formData.get("gp_date")),
      dateFrom: txt(formData.get("date_from")),
      dateTo: txt(formData.get("date_to")),
      amtTot: 0 as number | null,
      ftWeave: txt(formData.get("ft_weave")),
      designNo: txt(formData.get("design_no")),
      lbMtr: num(formData.get("lb_mtr")),
      encCode: txt(formData.get("enc_code")),
      supervisor: txt(formData.get("supervisor")),
      vehicleNo: txt(formData.get("vehicle_no")),
      driver: txt(formData.get("driver")),
      transAdda: txt(formData.get("trans_adda")),
      silvagQuality: txt(formData.get("silvag_quality")),
      brkgPerMtr: num(formData.get("brkg_per_mtr")),
      agePercent: num(formData.get("age_percent")),
      comm: num(formData.get("comm")),
      productBrand: txt(formData.get("product_brand")),
      loomType: txt(formData.get("loom_type")),
      blend: txt(formData.get("blend")),
      greyCode: txt(formData.get("grey_code")),
      width: num(formData.get("width")),
      type: txt(formData.get("type")) ?? "FRS",
      remarks: txt(formData.get("remarks")),
      updateCountBlock: txt(formData.get("update_count_block")),
      billNo: txt(formData.get("bill_no")),
      billDate: txt(formData.get("bill_date")),
      billingStatus: txt(formData.get("billing_status")),
      modifiedDate: new Date().toISOString(),
    };

    // Collect line rows once so we can validate + drive than consumption below.
    type LineIn = { i: number; tSrNo: string | null; a: number | null; b: number | null; c: number | null; cp: number | null; rej: number | null; lengthMtrs: number | null };
    const inLines: LineIn[] = [];
    let maxLineIdx = LINE_ROWS;
    for (const key of formData.keys()) {
      const m = key.match(/^line_t_sr_(\d+)$/);
      if (m) maxLineIdx = Math.max(maxLineIdx, parseInt(m[1], 10));
    }
    for (let i = 1; i <= maxLineIdx; i++) {
      const raw = (formData.get(`line_t_sr_${i}`) as string | null)?.trim() ?? "";
      const tSrNo = raw || null;
      const a = num(formData.get(`line_a_${i}`));
      const b = num(formData.get(`line_b_${i}`));
      const c = num(formData.get(`line_c_${i}`));
      const cp = num(formData.get(`line_cp_${i}`));
      const rej = num(formData.get(`line_rej_${i}`));
      const lengthMtrs = num(formData.get(`line_len_${i}`));
      if (tSrNo || a !== null || b !== null || c !== null || cp !== null || rej !== null || lengthMtrs !== null) {
        inLines.push({ i, tSrNo, a, b, c, cp, rej, lengthMtrs });
      }
    }
    const filledLineCount = inLines.length;
    const summedMtrs = inLines.reduce((acc, l) => acc + (l.lengthMtrs ?? 0), 0);
    if (data.thanQty != null && Math.round((data.thanQty as number) * 100) !== Math.round(filledLineCount * 100)) {
      const q = isUpdate ? `?id=${id}&error=than_count` : `?adding=1&error=than_count`;
      redirect("/inventory/grey-despatch" + q);
    }
    if (data.thanQty != null && Math.round(summedMtrs * 100) === 0 && data.thanQty > 0) {
      const q = isUpdate ? `?id=${id}&error=mtrs_zero` : `?adding=1&error=mtrs_zero`;
      redirect("/inventory/grey-despatch" + q);
    }
    // Optional explicit qty_mtrs form field (from live calc) may override; otherwise use summedMtrs.
    const declaredMtrs = num(formData.get("qty_mtrs_calc"));
    if (declaredMtrs != null && Math.round(declaredMtrs * 100) !== Math.round(summedMtrs * 100)) {
      const q = isUpdate ? `?id=${id}&error=mtrs_mismatch` : `?adding=1&error=mtrs_mismatch`;
      redirect("/inventory/grey-despatch" + q);
    }

    // Server-authoritative recompute — ignore any amnt/gst/further/amt_tot the
    // client submitted. Meters come from summedMtrs (Σ line lengths).
    const gstRate = num(formData.get("gst_rate")) ?? 0;
    const ftxRate = num(formData.get("ftx_rate")) ?? 0;
    const convRateVal = data.convRate ?? 0;
    const amntVal = round2(summedMtrs * convRateVal);
    const gstVal = round2((amntVal * gstRate) / 100);
    const furtherVal = round2((amntVal * ftxRate) / 100);
    const amtTotVal = round2(amntVal + gstVal + furtherVal);
    data.amnt = amntVal;
    data.gst = gstVal;
    data.further = furtherVal;
    data.amtTot = amtTotVal;

    // Ledger description, same wording the grey-purchase and packi-sale posts
    // use: "<than> THAN <mtr> MTR @ <rate>, <quality> (GREY DESPATCH)".
    const narrQuality = txt(formData.get("grey_quality_disp")) ?? "";
    const despNarr = `${data.thanQty ?? filledLineCount} THAN ${round2(summedMtrs)} MTR @ ${convRateVal}${
      narrQuality ? `, ${narrQuality}` : ""
    } (GREY DESPATCH)`.trim();

    const inputThanSerials = inLines.map((l) => l.tSrNo).filter((s): s is string => !!s);
    const prodSerials = inputThanSerials.filter((s) => !s.startsWith("OPN-"));
    const opnSerials = inputThanSerials.filter((s) => s.startsWith("OPN-"));
    const opnIds = opnSerials.map((s) => parseInt(s.replace("OPN-", ""), 10)).filter((n) => !isNaN(n));
    const seenSerials = new Set<string>();
    for (const s of inputThanSerials) {
      if (seenSerials.has(s)) {
        const q = isUpdate ? `?id=${id}&error=dup_than_line` : `?adding=1&error=dup_than_line`;
        redirect("/inventory/grey-despatch" + q);
      }
      seenSerials.add(s);
    }

    // For UPDATE we need to know which serials THIS voucher previously consumed so we
    // don't flag them as "used by another voucher". Fetch old lines up-front.
    let previouslyConsumed: string[] = [];
    if (isUpdate) {
      const oldLines = await db
        .select({ tSrNo: schema.intGreyDespatchLine.tSrNo })
        .from(schema.intGreyDespatchLine)
        .where(eq(schema.intGreyDespatchLine.despatchId, id));
      previouslyConsumed = oldLines
        .map((r) => (r.tSrNo as unknown as string | null))
        .filter((s): s is string => !!s);
    }
    // A than already on ANOTHER despatch is taken whatever its delivered flag
    // says — the flag is a cache, and a production edit once wiped it (IDP-0431/B
    // became pickable again while still on IGD-0014).
    if (inputThanSerials.length) {
      const elsewhere = await db
        .select({ t: schema.intGreyDespatchLine.tSrNo })
        .from(schema.intGreyDespatchLine)
        .where(
          and(
            inArray(schema.intGreyDespatchLine.tSrNo, inputThanSerials as unknown as number[]),
            isUpdate ? ne(schema.intGreyDespatchLine.despatchId, id) : undefined,
          ),
        )
        .limit(1);
      if (elsewhere.length) {
        const q = isUpdate ? `?id=${id}&error=than_used` : `?adding=1&error=than_used`;
        redirect("/inventory/grey-despatch" + q);
      }
    }
    if (prodSerials.length) {
      const existing = await db
        .select({ mm: schema.intDailyProductionSet.mmThanSrNo, dlv: schema.intDailyProductionSet.dlvStatus })
        .from(schema.intDailyProductionSet)
        .where(inArray(schema.intDailyProductionSet.mmThanSrNo, prodSerials));
      for (const row of existing) {
        if (!row.mm) continue;
        const isDelivered = row.dlv === "Y";
        const ours = previouslyConsumed.includes(row.mm);
        if (isDelivered && !ours) {
          const q = isUpdate ? `?id=${id}&error=than_used` : `?adding=1&error=than_used`;
          redirect("/inventory/grey-despatch" + q);
        }
      }
    }
    // A than cannot leave before it was woven (IGD-0011 / IGD-0015 carried thans
    // produced after their despatch date).
    if (prodSerials.length && data.vDate) {
      const late = await db
        .select({ mm: schema.intDailyProductionSet.mmThanSrNo, made: schema.intDailyProduction.vDate })
        .from(schema.intDailyProductionSet)
        .innerJoin(schema.intDailyProduction, eq(schema.intDailyProduction.id, schema.intDailyProductionSet.productionId))
        .where(and(inArray(schema.intDailyProductionSet.mmThanSrNo, prodSerials), sql`${schema.intDailyProduction.vDate} > ${data.vDate}`));
      if (late.length) {
        const list = late.map((r) => `${r.mm} (woven ${r.made})`).join(", ");
        const q = isUpdate ? `?id=${id}&error=than_after_date` : `?adding=1&error=than_after_date`;
        redirect("/inventory/grey-despatch" + q + `&thans=${encodeURIComponent(list)}`);
      }
    }
    if (opnIds.length) {
      const existing = await db
        .select({ id: schema.inventoryOpening.id, dlv: schema.inventoryOpening.dlvStatus })
        .from(schema.inventoryOpening)
        .where(inArray(schema.inventoryOpening.id, opnIds));
      for (const row of existing) {
        const isDelivered = row.dlv === "Y";
        const ours = previouslyConsumed.includes(`OPN-${row.id}`);
        if (isDelivered && !ours) {
          const q = isUpdate ? `?id=${id}&error=than_used` : `?adding=1&error=than_used`;
          redirect("/inventory/grey-despatch" + q);
        }
      }
    }

    const fyCode = await fyCodeForDate(data.vDate);

    const partyRowsAll = await db
      .select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description })
      .from(schema.chartOfAccounts)
      .where(sql`${schema.chartOfAccounts.level} >= 5`);
    const codeByDescGl = new Map(partyRowsAll.map((p) => [p.description, p.code]));
    const resolvePartyCoa = (partyDesc: string | null | undefined): string => {
      if (!partyDesc) return "";
      const s = partyDesc.trim();
      if (!s) return "";
      if (/^\d+(\.\d+)+$/.test(s)) return s;
      return codeByDescGl.get(s) ?? "";
    };
    const partyCoa = resolvePartyCoa(data.party);
    const greySaleAcc = await acc("GREY_SALE_INCOME");
    const gstOutAcc = await acc("GST_OUTPUT");
    const furtherTaxAcc = await acc("FURTHER_TAX");

    let uniqueError = false;
    let savedId: number | null = null;

    try {
      savedId = await db.transaction(async (tx) => {
        let did: number;
        let vno = 0;
        if (isUpdate) {
          if (data.lNo == null) {
            const [existingRow] = await tx
              .select({ lNo: schema.intGreyDespatch.lNo })
              .from(schema.intGreyDespatch)
              .where(eq(schema.intGreyDespatch.id, id));
            vno = Number(existingRow?.lNo ?? 0);
          } else {
            vno = data.lNo;
          }
          if (vno <= 0) {
            // Vouchers written before L.No was assigned properly carry 0, and the
            // GL post below is guarded on vno > 0 — they would stay unposted for
            // ever. Hand out the next number on the first edit.
            const [lRowUp] = await tx
              .select({ m: sql<number>`COALESCE(MAX(${schema.intGreyDespatch.lNo}),0)` })
              .from(schema.intGreyDespatch);
            vno = Number(lRowUp?.m ?? 0) + 1;
          }
          data.lNo = vno;
          await tx.update(schema.intGreyDespatch).set(data).where(eq(schema.intGreyDespatch.id, id));
          did = id;
          if (previouslyConsumed.length) {
            const prevProd = previouslyConsumed.filter((s) => !s.startsWith("OPN-"));
            const prevOpnIds = previouslyConsumed.filter((s) => s.startsWith("OPN-")).map((s) => parseInt(s.replace("OPN-", ""), 10)).filter((n) => !isNaN(n));
            if (prevProd.length) {
              await tx
                .update(schema.intDailyProductionSet)
                .set({ dlvStatus: null })
                .where(inArray(schema.intDailyProductionSet.mmThanSrNo, prevProd));
            }
            if (prevOpnIds.length) {
              await tx
                .update(schema.inventoryOpening)
                .set({ dlvStatus: null })
                .where(inArray(schema.inventoryOpening.id, prevOpnIds));
            }
          }
          await tx.delete(schema.intGreyDespatchLine).where(eq(schema.intGreyDespatchLine.despatchId, did));
          await tx.delete(schema.intGreyDespatchUpdateCount).where(eq(schema.intGreyDespatchUpdateCount.despatchId, did));
        } else {
          const existing = await tx.select({ vNo: schema.intGreyDespatch.vNo }).from(schema.intGreyDespatch);
          const [lRowIn] = await tx
            .select({ m: sql<number>`COALESCE(MAX(${schema.intGreyDespatch.lNo}),0)` })
            .from(schema.intGreyDespatch);
          const nextLNo = Number(lRowIn?.m ?? 0) + 1;
          const providedVNo = txt(formData.get("v_no"));
          const vNo = providedVNo ?? nextVNoFromRows(existing, "IGD");
          const savedLNo = data.lNo && data.lNo > 0 ? data.lNo : nextLNo;
          const [ins] = await tx
            .insert(schema.intGreyDespatch)
            .values({
              ...data,
              vNo,
              lNo: savedLNo,
              postedDate: new Date().toISOString(),
            })
            .returning({ id: schema.intGreyDespatch.id });
          did = ins.id;
          vno = savedLNo;
        }

        const lineValues: (typeof schema.intGreyDespatchLine.$inferInsert)[] = [];
        for (const l of inLines) {
          lineValues.push({
            despatchId: did,
            srNo: l.i,
            // SQLite has dynamic type affinity; we intentionally store the full mm/Than
            // Sr No text here so `dlvStatus` can be matched precisely.
            tSrNo: (l.tSrNo as unknown) as number | null,
            a: l.a,
            b: l.b,
            c: l.c,
            cp: l.cp,
            rej: l.rej,
            cpRej: l.cp != null || l.rej != null ? (l.cp ?? 0) + (l.rej ?? 0) : null,
            lengthMtrs: l.lengthMtrs,
          });
        }
        if (lineValues.length) await tx.insert(schema.intGreyDespatchLine).values(lineValues);

        if (prodSerials.length) {
          await tx
            .update(schema.intDailyProductionSet)
            .set({ dlvStatus: "Y" })
            .where(inArray(schema.intDailyProductionSet.mmThanSrNo, prodSerials));
        }
        if (opnIds.length) {
          await tx
            .update(schema.inventoryOpening)
            .set({ dlvStatus: "Y" })
            .where(inArray(schema.inventoryOpening.id, opnIds));
        }

        const countValues: (typeof schema.intGreyDespatchUpdateCount.$inferInsert)[] = [];
        let maxCountIdx = COUNT_ROWS;
        for (const key of formData.keys()) {
          const mm = key.match(/^uc_code_(\d+)$/);
          if (mm) maxCountIdx = Math.max(maxCountIdx, parseInt(mm[1], 10));
        }
        for (let i = 1; i <= maxCountIdx; i++) {
          const countCode = txt(formData.get(`uc_code_${i}`));
          let countDescription = txt(formData.get(`uc_desc_${i}`));
          let ucTypeVal = txt(formData.get(`uc_type_${i}`));
          if (countCode && !countDescription) {
            countDescription = descByCode.get(String(countCode)) ?? countDescription;
          }
          if (countCode && !ucTypeVal) {
            ucTypeVal = typeByCode.get(String(countCode)) ?? ucTypeVal;
          }
          const type = ucTypeVal;
          const calCount = num(formData.get(`uc_cal_${i}`));
          const ends = intVal(formData.get(`uc_ends_${i}`));
          const ratePerLbs = num(formData.get(`uc_rate_${i}`));
          const wtPerMtr = num(formData.get(`uc_wt_${i}`));
          const costPerMtr = num(formData.get(`uc_cost_${i}`));
          const totLbs = num(formData.get(`uc_tot_${i}`));
          const amount = num(formData.get(`uc_amt_${i}`));
          const typeRej = txt(formData.get(`uc_typerej_${i}`));
          if (
            countCode ||
            countDescription ||
            type ||
            calCount !== null ||
            ends !== null ||
            ratePerLbs !== null ||
            wtPerMtr !== null ||
            costPerMtr !== null ||
            totLbs !== null ||
            amount !== null ||
            typeRej
          ) {
            countValues.push({
              despatchId: did,
              countCode,
              countDescription,
              type,
              calCount,
              ends,
              ratePerLbs,
              wtPerMtr,
              costPerMtr,
              totLbs,
              amount,
              typeRej,
            });
          }
        }
        if (countValues.length) await tx.insert(schema.intGreyDespatchUpdateCount).values(countValues);

        if (vno > 0) {
          // Always clear prior GL rows, THEN re-post only if it still qualifies — so
          // de-posting an edited despatch reverses the ledger instead of orphaning it.
          const mainId = await clearVoucher(tx, VTYPE, vno);

          if (partyCoa && fyCode) {
          await tx.insert(schema.transMain).values({
            id: mainId,
            fyCode,
            vtype: VTYPE,
            vno,
            vdate: data.vDate,
            accCode: partyCoa,
            narration: despNarr,
            vtime: nowTime(),
            balanceAmount: data.amtTot,
          });

          const details: (typeof schema.transDetail.$inferInsert)[] = [];
          details.push({
            fyCode,
            vtype: VTYPE,
            vno,
            srno: 1,
            accCode: partyCoa,
            partyCode: partyCoa,
            contNo: data.convContNo,
            narration: despNarr,
            debit: data.amtTot ?? 0,
            credit: 0,
          });
          details.push({
            fyCode,
            vtype: VTYPE,
            vno,
            srno: 2,
            accCode: greySaleAcc,
            partyCode: partyCoa,
            narration: despNarr,
            debit: 0,
            credit: data.amnt ?? 0,
          });
          if ((data.gst ?? 0) > 0) {
            details.push({
              fyCode,
              vtype: VTYPE,
              vno,
              srno: 3,
              accCode: gstOutAcc,
              partyCode: partyCoa,
              debit: 0,
              credit: data.gst ?? 0,
            });
          }
          if ((data.further ?? 0) > 0) {
            details.push({
              fyCode,
              vtype: VTYPE,
              vno,
              srno: 4,
              accCode: furtherTaxAcc,
              partyCode: partyCoa,
              debit: 0,
              credit: data.further ?? 0,
            });
          }
          const totalDebit = details.reduce((s, x) => s + (x.debit ?? 0), 0);
          const totalCredit = details.reduce((s, x) => s + (x.credit ?? 0), 0);
          if (Math.abs(totalDebit - totalCredit) >= 0.01) throw new Error("Unbalanced voucher");
          await tx.insert(schema.transDetail).values(details);
          }

          // The folding-stock reversal is gone with its counterpart in daily
          // production: the cloth is the party's under a conversion contract, so
          // neither holding it nor releasing it belongs on the mill's books, and
          // routing it through the party's receivable is what put a second
          // identical debit beside the conversion bill. The deletes remain so a
          // voucher posted under the old behaviour is cleaned on its next save.
          await clearVoucher(tx, "DPR", vno);
                  }

        return did;
      });
    } catch (e: unknown) {
      const msg = String((e as { message?: string })?.message ?? "");
      const errCode = String((e as { code?: string })?.code ?? "");
      if (msg.includes("UNIQUE") || errCode === "SQLITE_CONSTRAINT_UNIQUE") {
        uniqueError = true;
      } else {
        throw e;
      }
    }

    if (uniqueError) {
      const q = isUpdate ? `?id=${id}&error=code_exists` : `?adding=1&error=code_exists`;
      redirect("/inventory/grey-despatch" + q);
    }
    if (savedId === null) return;

    revalidatePath("/inventory/grey-despatch");
    redirect(`/inventory/grey-despatch?id=${savedId}`);
    } catch (e) {
      const err = e as { message?: string; digest?: string };
      if (err.digest && err.digest.startsWith("NEXT_REDIRECT")) throw e;
      const thru = parseLockedThroughFromError(err.message ?? "");
      if (thru) redirect(`/inventory/grey-despatch?error=period_locked&thru=${thru}`);
      throw e;
    }
  }

  // EDIT releases this voucher's thans so daily production can be corrected;
  // FINAL locks them again. Nothing else about the voucher changes.
  async function setLockState(formData: FormData) {
    "use server";
    const id = parseInt((formData.get("id") as string) ?? "", 10);
    const next = ((formData.get("state") as string) ?? "").toUpperCase() === "EDIT" ? "EDIT" : "FINAL";
    if (!Number.isFinite(id) || id <= 0) return;
    // Releasing a despatch lets production rewrite its thans and amounts, so it
    // is gated like delete.
    const session = await getSession();
    if (session?.roleName !== "ADMIN") redirect(`/inventory/grey-despatch?id=${id}&error=admin_only`);
    await db
      .update(schema.intGreyDespatch)
      .set({ lockState: next })
      .where(eq(schema.intGreyDespatch.id, id));
    revalidatePath("/inventory/grey-despatch");
    revalidatePath("/inventory/daily-production");
    redirect(`/inventory/grey-despatch?id=${id}`);
  }

  async function deleteDespatch(formData: FormData) {
    "use server";
    const session = await getSession();
    if (session?.roleName !== "ADMIN") redirect("/inventory/grey-despatch?error=admin_only");
    const id = parseInt(formData.get("id") as string, 10);
    if (!Number.isFinite(id)) return;
    const [dated] = await db.select({ d: schema.intGreyDespatch.vDate }).from(schema.intGreyDespatch).where(eq(schema.intGreyDespatch.id, id));
    await refuseIfLocked(dated?.d, "INVENTORY", `/inventory/grey-despatch?id=${id}`);
    await db.transaction(async (tx) => {
      const [voucherRow] = await tx
        .select({ lNo: schema.intGreyDespatch.lNo })
        .from(schema.intGreyDespatch)
        .where(eq(schema.intGreyDespatch.id, id));
      const vno = Number(voucherRow?.lNo ?? 0);
      if (vno > 0) {
        await clearVoucher(tx, VTYPE, vno);
        // Folding grey stock reversal voucher (DPR) — remove on delete too.
        await clearVoucher(tx, "DPR", vno);
      }
      const oldLines = await tx
        .select({ tSrNo: schema.intGreyDespatchLine.tSrNo })
        .from(schema.intGreyDespatchLine)
        .where(eq(schema.intGreyDespatchLine.despatchId, id));
      const serials = oldLines
        .map((r) => (r.tSrNo as unknown as string | null))
        .filter((s): s is string => !!s);
      const delProd = serials.filter((s) => !s.startsWith("OPN-"));
      const delOpnIds = serials.filter((s) => s.startsWith("OPN-")).map((s) => parseInt(s.replace("OPN-", ""), 10)).filter((n) => !isNaN(n));
      if (delProd.length) {
        await tx
          .update(schema.intDailyProductionSet)
          .set({ dlvStatus: null })
          .where(inArray(schema.intDailyProductionSet.mmThanSrNo, delProd));
      }
      if (delOpnIds.length) {
        await tx
          .update(schema.inventoryOpening)
          .set({ dlvStatus: null })
          .where(inArray(schema.inventoryOpening.id, delOpnIds));
      }
      await tx.delete(schema.intGreyDespatchLine).where(eq(schema.intGreyDespatchLine.despatchId, id));
      await tx.delete(schema.intGreyDespatchUpdateCount).where(eq(schema.intGreyDespatchUpdateCount.despatchId, id));
      await tx.delete(schema.intGreyDespatch).where(eq(schema.intGreyDespatch.id, id));
    });
    revalidatePath("/inventory/grey-despatch");
    redirect("/inventory/grey-despatch");
  }

  const formatNum = (n?: number | null) =>
    n == null ? "" : new Intl.NumberFormat("en-PK", { maximumFractionDigits: 2 }).format(n);

  const totals = despatches.reduce(
    (a, d) => {
      a.than += d.thanQty ?? 0;
      a.amt += d.amtTot ?? 0;
      return a;
    },
    { than: 0, amt: 0 }
  );

  const gCls = "input-box mono text-[13px] py-1";
  const gCellNum = "input-box mono text-[13px] py-1 text-right";

  return (
    <Shell active="grey-despatch">
      <div className="animate-in">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between mb-3 gap-4">
          <div>
            <h1 className="page-title">GREY CLOTH DESPATCH (WVG)</h1>
            <p className="text-[13px] text-[var(--muted)] mt-2">
              {despatches.length} despatch{despatches.length === 1 ? "" : "es"}
              {findFilter ? ` matching "${findFilter}"` : ""}
            </p>
          </div>
          <ExcelExportButton
            rows={despatches.map((d) => ({
              vNo: d.vNo,
              vDate: d.vDate,
              party: d.party,
              doParty: d.doParty,
              despatchTo: d.despatchTo,
              thanQty: d.thanQty,
              convRate: d.convRate,
              amtTot: d.amtTot,
              gpNo: d.gpNo,
            }))}
            columns={[
              { key: "vNo", label: "V.No" },
              { key: "vDate", label: "Date" },
              { key: "party", label: "Party" },
              { key: "despatchTo", label: "Despatch To" },
              { key: "thanQty", label: "Than" },
              { key: "convRate", label: "Conv Rate" },
              { key: "amtTot", label: "Amt Tot" },
              { key: "gpNo", label: "GP No" },
            ]}
            filename="grey-cloth-despatch"
            sheetName="GreyDespatch"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-px bg-black border border-black mb-3">
          <div className="bg-white p-4">
            <div className="mono text-xl font-bold">{despatches.length}</div>
            <div className="stat-label">Total Despatches</div>
          </div>
          <div className="bg-white p-4">
            <div className="mono text-xl font-bold">{formatNum(totals.than)}</div>
            <div className="stat-label">Total Than</div>
          </div>
          <div className="bg-white p-4">
            <div className="mono text-xl font-bold">{formatNum(totals.amt)}</div>
            <div className="stat-label">Amt Total</div>
          </div>
        </div>

        {params.error === "code_exists" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            V.No already exists. Try again.
          </div>
        )}
        {params.error === "than_used" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            One of the entered mm/Than Sr No values is already delivered on another despatch.
          </div>
        )}
        {params.error === "than_after_date" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Not saved: {params.thans ?? "a than"} was woven after this despatch date. Change the despatch date or remove that than.
          </div>
        )}
        {params.error === "than_count" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Than/Qty must equal the number of filled line rows.
          </div>
        )}
        {params.error === "mtrs_zero" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Line lengths sum to zero — enter Length (Mtrs) on the line rows.
          </div>
        )}
        {params.error === "mtrs_mismatch" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            qty (Mtrs) does not equal Σ line lengths.
          </div>
        )}
        {params.error === "dup_than_line" && (
          <div className="border-2 border-[var(--danger)] px-4 py-2 mb-4 text-[12px] text-[var(--danger)] font-semibold mono">
            Duplicate mm/Than Sr No entered in line grid.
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
            Only ADMIN can delete vouchers or switch them between Edit and Final.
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

        <form id="gd-find-form" method="GET" action="/inventory/grey-despatch" className="hidden"></form>

        {pendingContract && (
          <div className="border border-black mb-3">
            <div className="flex items-center justify-between px-4 py-2 border-b-2 border-black bg-gray-50">
              <div className="text-[11px] uppercase tracking-[0.1em] font-semibold">
                Pending Thans — contract {pendingContract} · party {pendingParty ?? "-"}
              </div>
              <div className="text-[10px] text-[var(--muted)] mono">
                {pendingThans.length} pending. Copy the mm/Than Sr No values into the line grid&apos;s T.Sr# column.
              </div>
            </div>
            <div className="overflow-x-auto" style={{ maxHeight: "30vh", overflowY: "auto" }}>
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="bg-yellow-50">
                    <th className="px-2 py-1 border-b border-black">mm/Than Sr No</th>
                    <th className="px-2 py-1 border-b border-black text-right">Total</th>
                    <th className="px-2 py-1 border-b border-black">Beam#</th>
                    <th className="px-2 py-1 border-b border-black">Set#</th>
                    <th className="px-2 py-1 border-b border-black">Prod V.No</th>
                    <th className="px-2 py-1 border-b border-black">Prod Date</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingThans.map((p) => (
                    <tr key={p.mm ?? ""}>
                      <td className="px-2 py-0.5 mono font-bold">{p.mm}</td>
                      <td className="px-2 py-0.5 mono text-right">{p.totalCount ?? "-"}</td>
                      <td className="px-2 py-0.5 mono">{p.beamNo ?? "-"}</td>
                      <td className="px-2 py-0.5 mono">{p.setHash ?? "-"}</td>
                      <td className="px-2 py-0.5 mono">{p.vNo}</td>
                      <td className="px-2 py-0.5 mono">{p.vDate}</td>
                    </tr>
                  ))}
                  {pendingThans.length === 0 && (
                    <tr>
                      <td colSpan={6} className="text-center text-[12px] text-[var(--muted)] py-4">
                        No pending thans for this contract&apos;s party.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="border border-black p-4 mb-3">
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div className="text-[11px] uppercase tracking-[0.1em] font-semibold">
              {isAdding
                ? "New — GREY CLOTH DESPATCH (WVG)"
                : formItem
                ? `Edit — ${formItem.vNo}`
                : "GREY CLOTH DESPATCH (WVG)"}
              {formItem && (
                <span
                  className="ml-2 text-[10px] uppercase tracking-[0.1em] px-2 py-0.5"
                  style={
                    formItem.lockState === "EDIT"
                      ? { background: "#fff7ed", color: "#b45309", border: "1px solid #b45309" }
                      : { background: "#0f172a", color: "#fff" }
                  }
                  title={
                    formItem.lockState === "EDIT"
                      ? "Thans released — daily production can be corrected"
                      : "Thans locked in daily production"
                  }
                >
                  {formItem.lockState === "EDIT" ? "Edit — thans released" : "Final — thans locked"}
                </span>
              )}
            </div>
            <div className="flex gap-2 no-print flex-wrap">
              <a href="/inventory/grey-despatch?adding=1" className="btn btn-outline btn-sm">New</a>
              <button type="submit" form="gd-save-form" className="btn btn-sm">Save</button>
              {formItem && (
                <form action={setLockState} className="inline flex gap-2">
                  <input type="hidden" name="id" value={formItem.id} />
                  <input type="hidden" name="state" value={formItem.lockState === "EDIT" ? "FINAL" : "EDIT"} />
                  <button
                    type="submit"
                    className={formItem.lockState === "EDIT" ? "btn btn-sm" : "btn btn-outline btn-sm"}
                    title={
                      formItem.lockState === "EDIT"
                        ? "Lock these thans again in daily production"
                        : "Release these thans so daily production can be corrected"
                    }
                  >
                    {formItem.lockState === "EDIT" ? "Final" : "Edit"}
                  </button>
                </form>
              )}
              <PrintButton label="Print" />
              <a href="/inventory/grey-despatch" className="btn btn-outline btn-sm">Exit</a>
              {formItem ? (
                <form action={deleteDespatch} className="inline">
                  <input type="hidden" name="id" value={formItem.id} />
                  <ConfirmButton message={`Delete despatch ${formItem.vNo}? This releases its consumed than serials.`}>Delete</ConfirmButton>
                </form>
              ) : (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled
                  title="Save the despatch first to enable delete"
                  style={{ opacity: 0.5, cursor: "not-allowed" }}
                >
                  Delete
                </button>
              )}
            </div>
          </div>

          <PasswordGuard formId="gd-save-form" checkAction={checkSavePasswordAction} />
          <form id="gd-save-form" action={saveDespatch}>
            {formItem && <input type="hidden" name="id" value={formItem.id} />}
            <DespatchAmountCalc countRows={COUNT_ROWS} lineRows={LINE_ROWS} />
            <CountGridFiller contractRows={contractRowsByContNo} rows={COUNT_ROWS} />
            <AutoFill
              watch="conv_cont_no"
              map={contractFillMap}
              combos={["party"]}
              inputs={["conv_rate", "grey_code", "grey_quality_disp", "width", "product_brand", "loom_type", "ft_weave", "gst_rate", "ftx_rate", "design_no"]}
            />
            <input type="hidden" name="qty_mtrs_calc" defaultValue="" />
            <input type="hidden" name="than_qty_calc" defaultValue="" />
            <datalist id="thans-list">
              {pendingThans.map((t) => (
                <option key={t.mm ?? ""} value={t.mm ?? ""}>
                  {t.beamNo ?? ""} · {t.totalCount ?? 0}m · {t.vNo}
                </option>
              ))}
            </datalist>
            <datalist id="supervisors-list">
              {priorSup.map((r) => (
                <option key={r.v ?? ""} value={r.v ?? ""} />
              ))}
            </datalist>
            <datalist id="vehicles-list">
              {priorVeh.map((r) => (
                <option key={r.v ?? ""} value={r.v ?? ""} />
              ))}
            </datalist>
            <datalist id="drivers-list">
              {priorDrv.map((r) => (
                <option key={r.v ?? ""} value={r.v ?? ""} />
              ))}
            </datalist>
            <datalist id="gp-list">
              {priorGp.map((r) => (
                <option key={r.v ?? ""} value={r.v ?? ""} />
              ))}
            </datalist>
            <datalist id="sheds-list">
              {shedList.map((r) => (
                <option key={r.v ?? ""} value={r.v ?? ""} />
              ))}
            </datalist>
            <datalist id="gd-yarn-counts">
              {yarnCountList.map((c) => (
                <option key={c.countCode} value={c.countCode}>{c.countCode} — {c.description}{c.type ? ` ${c.type}` : ""}</option>
              ))}
            </datalist>
            <datalist id="gd-blends">
              {blendList.map((b) => (
                <option key={b.description} value={b.description} />
              ))}
            </datalist>
            <datalist id="gd-brands">
              {brandList.map((b) => (
                <option key={b.name} value={b.name} />
              ))}
            </datalist>
            {Array.from({ length: 12 }, (_, k) => k + 1).map((i) => (
              <RowAutoFill key={`uc-cf-${i}`} watch={`uc_code_${i}`} map={ucCountFillMap} />
            ))}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 mb-2 gform">
              <div className="lg:col-span-2">
                <label className="label block mb-1">Date</label>
                <DateBox name="v_date" className="input-box mono" defaultValue={formItem?.vDate ?? today()} required />
              </div>
              <div className="lg:col-span-1">
                <label className="label block mb-1">Time</label>
                <input name="time" className="input-box mono" defaultValue={formItem?.time ?? nowTime()} />
              </div>
              <div className="lg:col-span-2">
                <label className="label block mb-1">V.No</label>
                <input name="v_no" className="input-box mono bg-gray-100" defaultValue={formItem?.vNo ?? upcomingVNo} readOnly />
              </div>
              <div className="lg:col-span-1">
                <label className="label block mb-1">LNo</label>
                <input name="l_no" type="number" className="input-box mono bg-gray-100 text-center" defaultValue={formItem?.lNo || nextLNoDisplay} readOnly tabIndex={-1} />
              </div>
              <div className="lg:col-span-1 flex items-end">
                <button type="button" className="btn btn-outline btn-sm w-full" title="Clear OK">OK</button>
              </div>
              <div className="lg:col-span-2">
                <label className="label block mb-1">Posted Date</label>
                <input className="input-box mono bg-gray-100 text-[11px]" defaultValue={formItem?.postedDate?.slice(0, 10) ?? ""} readOnly tabIndex={-1} />
              </div>
              <div className="lg:col-span-3">
                <label className="label block mb-1">Find</label>
                <div className="flex gap-2">
                  <input form="gd-find-form" name="find" className="input-box mono flex-1" defaultValue={params.find ?? ""} placeholder="V.No / party / GP" />
                  <button form="gd-find-form" type="submit" className="btn btn-outline btn-sm">Find</button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 mb-2 items-stretch">
              {/* flex column so the panel grows into the space the taller right
                  column leaves under it instead of stranding a blank gap */}
              <div className="lg:col-span-7 flex flex-col min-h-0">
                {/* The thaans panel IS the line list (owner) — the separate editable
                    grid repeated the same rows, so it is gone. Its inputs stay as
                    hidden fields: DesignThansFill writes the picked thaans into them
                    and saveAction still reads them to build the despatch lines. */}
                <DesignThansFill
                  lineRows={LINE_ROWS}
                  savedContNo={formItem?.convContNo ?? ""}
                  savedThans={savedThanSerials}
                />
                {lineGrid.map((r, idx) => {
                  const i = idx + 1;
                  const cpDefault = r?.cp ?? (r?.cpRej != null && r?.rej == null ? r.cpRej : "");
                  return (
                    <div key={i}>
                      <input type="hidden" name={`line_t_sr_${i}`} defaultValue={(r?.tSrNo as unknown as string) ?? ""} />
                      <input type="hidden" name={`line_a_${i}`} defaultValue={r?.a ?? ""} />
                      <input type="hidden" name={`line_b_${i}`} defaultValue={r?.b ?? ""} />
                      <input type="hidden" name={`line_c_${i}`} defaultValue={r?.c ?? ""} />
                      <input type="hidden" name={`line_cp_${i}`} defaultValue={cpDefault} />
                      <input type="hidden" name={`line_rej_${i}`} defaultValue={r?.rej ?? ""} />
                      <input type="hidden" name={`line_len_${i}`} defaultValue={r?.lengthMtrs ?? ""} />
                    </div>
                  );
                })}
              </div>

              <div className="lg:col-span-5 space-y-2">
                {/* Party FIRST (owner): it scopes the contract list under it. Post
                    Lot No and Shed No are off the form; kept as hidden fields so a
                    saved voucher does not lose them on an edit. */}
                <div className="gform">
                  <div>
                    <label className="label block mb-1">Party</label>
                    <Combobox name="party" options={partyOpts} defaultValue={formItem?.party ?? ""} placeholder="Select party" className="input-box mono text-[12px]" />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 gform">
                  <div>
                    <label className="label block mb-1">Despatch To</label>
                    <input name="despatch_to" className="input-box mono text-[12px]" defaultValue={formItem?.despatchTo ?? ""} />
                  </div>
                  <div>
                    <label className="label block mb-1">Despatch Location</label>
                    <Combobox name="despatch_location" options={printingOpts} defaultValue={formItem?.despatchLocation ?? ""} placeholder="Select printing party" className="input-box mono text-[12px]" />
                  </div>
                </div>
                <div className="gform">
                  <div>
                    <label className="label block mb-1">
                      Conv.Cont No <span className="text-[9px] text-[var(--muted)]">F9 — running contracts of the picked party</span>
                    </label>
                    <FindingPicker
                      name="conv_cont_no"
                      defaultValue={formItem?.convContNo ?? ""}
                      rows={contractPickerRows}
                      columns={contractCols}
                      filterByField="party"
                      title="CONV. CONT LIST"
                      placeholder="F9 grey conversion contract"
                      className="input-box mono text-[12px] cursor-pointer"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 gform">
                  <div>
                    <label className="label block mb-1">Despatch From</label>
                    <Combobox name="despatch_from" options={godownOpts} defaultValue={formItem?.despatchFrom ?? "1.01.25.01.0037"} placeholder="Select godown" className="input-box mono text-[12px]" />
                  </div>
                  <div>
                    <label className="label block mb-1">Type</label>
                    <select name="type" className="input-box mono text-[12px]" defaultValue={formItem?.type ?? "FRS"}>
                      <option value="FRS">FRS</option>
                      <option value="REJ">REJ</option>
                    </select>
                  </div>
                </div>
                <input type="hidden" name="post_lot_no" defaultValue={formItem?.postLotNo ?? ""} />
                <input type="hidden" name="shed_no" defaultValue={formItem?.shedNo ?? ""} />
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 gform">
                  <div>
                    <label className="label block mb-1">Than / Qty</label>
                    <input name="than_qty" type="number" step="any" className="input-box mono text-right text-[12px] bg-gray-100" defaultValue={formItem?.thanQty ?? ""} readOnly tabIndex={-1} title="Auto: number of filled than rows in the grid" />
                  </div>
                  <div>
                    <label className="label block mb-1">Qty Mtrs</label>
                    <input name="qty_mtrs" type="number" step="any" className="input-box mono text-right text-[12px] bg-gray-100" defaultValue={savedQtyMtrs} readOnly tabIndex={-1} title="Auto: Σ length of the than rows in the grid" />
                  </div>
                  <div>
                    <label className="label block mb-1">Conv Rate</label>
                    <input name="conv_rate" type="number" step="any" className="input-box mono text-right text-[12px]" defaultValue={formItem?.convRate ?? ""} />
                  </div>
                  <div>
                    <label className="label block mb-1">Amnt</label>
                    <input name="amnt" type="number" step="any" className="input-box mono text-right text-[12px] bg-gray-100" defaultValue={formItem?.amnt ?? ""} readOnly tabIndex={-1} />
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 gform">
                  <div>
                    <label className="label block mb-1">GST %</label>
                    <input name="gst_rate" type="number" step="any" className="input-box mono text-right text-[12px]" defaultValue={rateOf(formItem?.gst)} />
                  </div>
                  <div>
                    <label className="label block mb-1">Ftx %</label>
                    <input name="ftx_rate" type="number" step="any" className="input-box mono text-right text-[12px]" defaultValue={rateOf(formItem?.further)} />
                  </div>
                  <div>
                    <label className="label block mb-1">GST</label>
                    <input name="gst" type="number" step="any" className="input-box mono text-right text-[12px] bg-gray-100" defaultValue={formItem?.gst ?? ""} readOnly tabIndex={-1} />
                  </div>
                  <div>
                    <label className="label block mb-1">Further</label>
                    <input name="further" type="number" step="any" className="input-box mono text-right text-[12px] bg-gray-100" defaultValue={formItem?.further ?? ""} readOnly tabIndex={-1} />
                  </div>
                </div>
                <div className="gform">
                  <div>
                    <label className="label block mb-1">Amt Tot</label>
                    <input name="amt_tot" type="number" step="any" className="input-box mono text-right text-[12px] bg-red-50" defaultValue={formItem?.amtTot ?? ""} readOnly tabIndex={-1} />
                  </div>
                </div>
                <div className="gform">
                  <div>
                    <label className="label block mb-1">GP No</label>
                    <input name="gp_no" list="gp-list" className="input-box mono text-[12px]" defaultValue={formItem?.gpNo ?? ""} />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 gform">
                  <div>
                    <label className="label block mb-1">Date From</label>
                    <DateBox name="date_from" className="input-box mono text-[12px]" defaultValue={formItem?.dateFrom ?? "2020-11-01"} />
                  </div>
                  <div>
                    <label className="label block mb-1">Date To</label>
                    <DateBox name="date_to" className="input-box mono text-[12px]" defaultValue={formItem?.dateTo ?? today()} />
                  </div>
                </div>
                <div className="flex items-end gap-2 pt-1">
                  <button type="button" className="btn btn-outline btn-sm">Post Lot No</button>
                </div>
              </div>
            </div>

            {/* Owner: F.T Weave, L.B/Mtr, Brk Code, Supervisor, Brkg Per Mtr,
                %age, Comm, Loom Type, Bill No/Date/Status are off the form. They
                stay as hidden inputs so a saved voucher keeps its values through
                an edit; the DB columns are untouched. */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 mb-3 gform">
              <div className="lg:col-span-4">
                <label className="label block mb-1">Product Brand</label>
                <input name="product_brand" list="gd-brands" className="input-box mono text-[12px]" defaultValue={formItem?.productBrand ?? ""} />
              </div>
              <div className="lg:col-span-4">
                <label className="label block mb-1">Blend</label>
                <input name="blend" list="gd-blends" className="input-box mono text-[12px]" defaultValue={formItem?.blend ?? ""} />
              </div>
              <div className="lg:col-span-4">
                <label className="label block mb-1">Width</label>
                <input name="width" type="number" step="any" className="input-box mono text-right text-[12px]" defaultValue={formItem?.width ?? ""} />
              </div>
              <div className="lg:col-span-6">
                <label className="label block mb-1">Gray Code</label>
                <GreyQualityPicker name="grey_code" defaultValue={formItem?.greyCode ?? ""} rows={greyPickerRows} countLabels={greyCountLabels} />
              </div>
              <div className="lg:col-span-6">
                <label className="label block mb-1">Quality (from contract)</label>
                <input
                  name="grey_quality_disp"
                  className="input-box mono text-[12px] bg-gray-100"
                  defaultValue={formItem?.convContNo ? (qualityByCont[formItem.convContNo] ?? "") : ""}
                  readOnly
                  tabIndex={-1}
                  placeholder="124 X 88  36/s PV 90;10 - 36/s PV 90;10"
                />
              </div>
              <div className="lg:col-span-12">
                <label className="label block mb-1">Remarks</label>
                <input name="remarks" className="input-box text-[12px]" defaultValue={formItem?.remarks ?? ""} />
              </div>
              <input type="hidden" name="design_no" defaultValue={formItem?.designNo ?? ""} />
              <input type="hidden" name="ft_weave" defaultValue={formItem?.ftWeave ?? ""} />
              <input type="hidden" name="lb_mtr" defaultValue={formItem?.lbMtr ?? ""} />
              <input type="hidden" name="enc_code" defaultValue={formItem?.encCode ?? ""} />
              <input type="hidden" name="supervisor" defaultValue={formItem?.supervisor ?? ""} />
              <input type="hidden" name="brkg_per_mtr" defaultValue={formItem?.brkgPerMtr ?? ""} />
              <input type="hidden" name="age_percent" defaultValue={formItem?.agePercent ?? ""} />
              <input type="hidden" name="comm" defaultValue={formItem?.comm ?? ""} />
              <input type="hidden" name="loom_type" defaultValue={formItem?.loomType ?? ""} />
              <input type="hidden" name="bill_no" defaultValue={formItem?.billNo ?? ""} />
              <input type="hidden" name="bill_date" defaultValue={formItem?.billDate ?? ""} />
              <input type="hidden" name="billing_status" defaultValue={formItem?.billingStatus ?? ""} />
            </div>

            <div className="border border-black">
              <div className="bg-gray-100 border-b border-black px-3 py-1 flex items-center justify-between">
                <div className="text-[11px] uppercase tracking-[0.1em] font-bold">Update Count</div>
                <div className="text-[10px] text-[var(--muted)] mono">
                  Ycg Lotno
                  <input name="update_count_block" className="input-box mono ml-2 text-[11px]" style={{ display: "inline-block", width: 140, padding: "2px 4px" }} defaultValue={formItem?.updateCountBlock ?? ""} />
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className="px-1 py-1 border-b border-black">Count Code</th>
                      <th className="px-1 py-1 border-b border-black">Count Description</th>
                      <th className="px-1 py-1 border-b border-black">Type</th>
                      <th className="px-1 py-1 border-b border-black text-right">Cal Count</th>
                      <th className="px-1 py-1 border-b border-black text-right">Ends</th>
                      <th className="px-1 py-1 border-b border-black text-right">Rate Per Lbs</th>
                      <th className="px-1 py-1 border-b border-black text-right">WT Per Mtr</th>
                      <th className="px-1 py-1 border-b border-black text-right">Cost Per Mtr</th>
                      <th className="px-1 py-1 border-b border-black text-right">TOT Lbs</th>
                      <th className="px-1 py-1 border-b border-black text-right">Amount</th>
                      <th className="px-1 py-1 border-b border-black">Type Rej</th>
                    </tr>
                  </thead>
                  <tbody>
                    {countGrid.map((r, idx) => {
                      const i = idx + 1;
                      return (
                        <tr key={i}>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_code_${i}`} list="gd-yarn-counts" className={gCls} defaultValue={r?.countCode ?? ""} style={{ width: 60 }} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_desc_${i}`} className={gCls} defaultValue={r?.countDescription || descByCode.get(String(r?.countCode ?? "")) || ""} readOnly tabIndex={-1} style={{ minWidth: 140, background: "#f3f4f6" }} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_type_${i}`} className={gCls} defaultValue={r?.type || typeByCode.get(String(r?.countCode ?? "")) || ""} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_cal_${i}`} type="number" step="any" className={gCellNum} defaultValue={r?.calCount ?? ""} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_ends_${i}`} type="number" step="1" className={gCellNum} defaultValue={r?.ends ?? ""} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_rate_${i}`} type="number" step="any" className={gCellNum} defaultValue={r?.ratePerLbs ?? ""} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_wt_${i}`} type="number" step="any" className={gCellNum} defaultValue={r?.wtPerMtr ?? ""} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_cost_${i}`} type="number" step="any" className={gCellNum} defaultValue={r?.costPerMtr ?? ""} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_tot_${i}`} type="number" step="any" className={`${gCellNum} bg-gray-100`} defaultValue={r?.totLbs ?? ""} readOnly tabIndex={-1} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_amt_${i}`} type="number" step="any" className={`${gCellNum} bg-gray-100`} defaultValue={r?.amount ?? ""} readOnly tabIndex={-1} />
                          </td>
                          <td className="px-0.5 py-0.5 border-b border-[var(--border-light)]">
                            <input name={`uc_typerej_${i}`} className={gCls} defaultValue={r?.typeRej ?? ""} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-black font-semibold">
                      <td className="px-1 py-1 text-[11px] uppercase tracking-[0.08em]" colSpan={9}>Total</td>
                      <td className="px-0.5 py-0.5">
                        <input name="uc_amt_tot" type="number" step="any" className={`${gCellNum} bg-gray-100 font-bold`} readOnly tabIndex={-1} />
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            <div className="flex items-end gap-2 mt-5 flex-wrap">
              <input type="password" name="save_password" placeholder="Password" required className="input-box mono" style={{ width: 120, height: 28 }} autoComplete="off" />
              <button type="submit" className="btn btn-sm">Save</button>
              <a href="/inventory/grey-despatch?adding=1" className="btn btn-outline btn-sm">New</a>
              <PrintButton />
              <a href="/inventory/grey-despatch" className="btn btn-outline btn-sm">Exit</a>
              <div className="ml-auto flex items-end gap-2">
                {formItem ? (
                  <form action={deleteDespatch} className="inline">
                    <input type="hidden" name="id" value={formItem.id} />
                    <ConfirmButton message={`Delete despatch ${formItem.vNo}? This releases its consumed than serials.`}>Delete</ConfirmButton>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled
                    title="Save the despatch first to enable delete"
                    style={{ opacity: 0.5, cursor: "not-allowed" }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>

        <div className="border border-black">
          <div className="px-4 py-3 border-b-2 border-black text-[11px] uppercase tracking-[0.1em] font-semibold">
            Despatch Records
          </div>
          <div className="overflow-x-auto" style={{ maxHeight: "60vh", overflowY: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>V.No</th>
                  <th>Date</th>
                  <th>Party</th>
                  <th>Despatch To</th>
                  <th className="text-right">Than</th>
                  <th className="text-right">Conv Rate</th>
                  <th className="text-right">Amt Tot</th>
                  <th>GP No</th>
                  <th>Bill Status</th>
                  <th>Vehicle</th>
                  <th className="text-right">Voucher</th>
                </tr>
              </thead>
              <tbody>
                {despatches.map((d) => {
                  const isSel = d.id === selected?.id;
                  const href = `/inventory/grey-despatch?id=${d.id}`;
                  const linkStyle = { color: isSel ? "white" : "inherit" } as const;
                  return (
                    <tr key={d.id} className={isSel ? "bg-black text-white" : "cursor-pointer hover:bg-gray-50"}>
                      <td className="mono font-bold text-[13px]"><a href={href} className="no-underline block" style={linkStyle}>{d.vNo}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={linkStyle}>{d.vDate}</a></td>
                      <td className="text-[13px]"><a href={href} className="no-underline block" style={linkStyle}>
                        <div>{d.party ?? "-"}</div>
                        {d.party && partyCodeByDesc.get(d.party) && (
                          <div className="text-[11px] text-[var(--muted)]">{partyCodeByDesc.get(d.party)}</div>
                        )}
                      </a></td>
                      <td className="text-[13px]"><a href={href} className="no-underline block" style={linkStyle}>{d.despatchTo ?? "-"}</a></td>
                      <td className="text-right mono text-[13px]"><a href={href} className="no-underline block" style={linkStyle}>{formatNum(d.thanQty)}</a></td>
                      <td className="text-right mono text-[13px]"><a href={href} className="no-underline block" style={linkStyle}>{formatNum(d.convRate)}</a></td>
                      <td className="text-right mono text-[13px] font-bold"><a href={href} className="no-underline block" style={linkStyle}>{formatNum(d.amtTot)}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={linkStyle}>{d.gpNo ?? "-"}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={linkStyle}>{d.billingStatus ?? "-"}</a></td>
                      <td className="mono text-[12px]"><a href={href} className="no-underline block" style={linkStyle}>{d.vehicleNo ?? "-"}</a></td>
                      <td className="text-right">
                        <a
                          href={`/inventory/grey-despatch/${d.id}/chalan`}
                          target="_blank"
                          className="btn btn-outline btn-sm"
                        >
                          Chalan
                        </a>
                      </td>
                    </tr>
                  );
                })}
                {despatches.length === 0 && (
                  <tr>
                    <td colSpan={11} className="text-center text-[13px] text-[var(--muted)] py-6">
                      No despatches. Click <b>New</b> to create one.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Shell>
  );
}
