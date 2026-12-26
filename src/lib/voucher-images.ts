import { db, schema } from "@/db";
import { and, eq, gte, lt, lte, or, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { parseImages } from "@/lib/attachments";

type Slot = {
  type: string;
  table: SQLiteTable;
  id: SQLiteColumn;
  no: SQLiteColumn;
  date: SQLiteColumn;
  party: SQLiteColumn[];
  img: SQLiteColumn;
  tag?: string;
};

const s = schema;

/** Every document column that holds photos. Voucher lines (trans_detail) are handled apart. */
const SLOTS: Record<string, Slot> = {
  YPV: { type: "YPV", table: s.extYarnPurVoucher, id: s.extYarnPurVoucher.id, no: s.extYarnPurVoucher.vNo, date: s.extYarnPurVoucher.vDate, party: [s.extYarnPurVoucher.party], img: s.extYarnPurVoucher.img },
  YSV: { type: "YSV", table: s.extYarnSalVoucher, id: s.extYarnSalVoucher.id, no: s.extYarnSalVoucher.vNo, date: s.extYarnSalVoucher.vDate, party: [s.extYarnSalVoucher.party], img: s.extYarnSalVoucher.img },
  YPC: { type: "YPC", table: s.extYarnPurContract, id: s.extYarnPurContract.id, no: s.extYarnPurContract.contNo, date: s.extYarnPurContract.contDate, party: [s.extYarnPurContract.partyCode], img: s.extYarnPurContract.img },
  YSC: { type: "YSC", table: s.extYarnSalContract, id: s.extYarnSalContract.id, no: s.extYarnSalContract.contNo, date: s.extYarnSalContract.contDate, party: [s.extYarnSalContract.partyCode], img: s.extYarnSalContract.img },
  GSC: { type: "GSC", table: s.extGreySalContract, id: s.extGreySalContract.id, no: s.extGreySalContract.contractNo, date: s.extGreySalContract.contractDate, party: [s.extGreySalContract.party], img: s.extGreySalContract.img },
  GCC: { type: "GCC", table: s.extGreyConvContract, id: s.extGreyConvContract.id, no: s.extGreyConvContract.contNo, date: s.extGreyConvContract.contDate, party: [s.extGreyConvContract.party], img: s.extGreyConvContract.img },
  PP: { type: "PP", table: s.extPackiParchi, id: s.extPackiParchi.id, no: s.extPackiParchi.vNo, date: s.extPackiParchi.vDate, party: [s.extPackiParchi.purchaseParty, s.extPackiParchi.saleParty], img: s.extPackiParchi.imgNo },
  KP: { type: "KP", table: s.extKachiParchi, id: s.extKachiParchi.id, no: s.extKachiParchi.vNo, date: s.extKachiParchi.vDate, party: [s.extKachiParchi.purchaseParty, s.extKachiParchi.saleParty], img: s.extKachiParchi.imgNo },
  DAMI: { type: "DAMI", table: s.intGreyDespatchDami, id: s.intGreyDespatchDami.id, no: s.intGreyDespatchDami.vNo, date: s.intGreyDespatchDami.vDate, party: [s.intGreyDespatchDami.saleParty, s.intGreyDespatchDami.party], img: s.intGreyDespatchDami.img },
  YRGP: { type: "YR", tag: "Gate pass", table: s.intYarnReceipt, id: s.intYarnReceipt.id, no: s.intYarnReceipt.vNo, date: s.intYarnReceipt.vDate, party: [s.intYarnReceipt.party], img: s.intYarnReceipt.imgGp },
  YRBAG: { type: "YR", tag: "Bags", table: s.intYarnReceipt, id: s.intYarnReceipt.id, no: s.intYarnReceipt.vNo, date: s.intYarnReceipt.vDate, party: [s.intYarnReceipt.party], img: s.intYarnReceipt.imgBlock },
  EOD: { type: "EOD", table: s.endOfDayImages, id: s.endOfDayImages.id, no: s.endOfDayImages.id, date: s.endOfDayImages.imgDate, party: [s.endOfDayImages.category], img: s.endOfDayImages.img },
  GCCI: { type: "GCCI", table: s.intGreyConversionContract, id: s.intGreyConversionContract.id, no: s.intGreyConversionContract.contNo, date: s.intGreyConversionContract.contDate, party: [s.intGreyConversionContract.party], img: s.intGreyConversionContract.img },
};

const VOUCHER_TYPES = ["BP", "BR", "CP", "CR", "JV"];

export type VoucherImage = {
  key: string; type: string; slot: string; imgId: number; openId: number;
  vno: string; date: string; party: string; tag: string; count: number;
};

const isPhoto = (c: SQLiteColumn) => or(sql`${c} LIKE 'data:%'`, sql`${c} LIKE 'http%'`, sql`${c} LIKE '[%'`);
const photoCount = (c: SQLiteColumn) => sql<number>`CASE WHEN substr(${c}, 1, 1) = '[' THEN json_array_length(${c}) ELSE 1 END`;

/** Which photos exist, newest first. Never selects the photos themselves (~70 KB each). */
export async function listVoucherImages({ from, to, type }: { from?: string; to?: string; type?: string }): Promise<VoucherImage[]> {
  const want = (t: string) => !type || type === t;
  const between = (d: SQLiteColumn) => [from ? gte(d, from) : undefined, to ? lte(d, to) : undefined];

  const docs = Object.entries(SLOTS).filter(([, x]) => want(x.type)).map(async ([slot, x]) => {
    const rows = await db
      .select({ id: x.id, no: x.no, date: x.date, party: sql<string | null>`COALESCE(${sql.join(x.party.map((c) => sql`NULLIF(${c}, '')`), sql`, `)}, '')`, count: photoCount(x.img) })
      .from(x.table)
      .where(and(isPhoto(x.img), ...between(x.date)));
    return rows.map((r): VoucherImage => ({
      key: `${slot}-${r.id}`, type: x.type, slot, imgId: Number(r.id), openId: Number(r.id),
      vno: slot === "EOD" ? `EOD#${r.id}` : String(r.no), date: String(r.date ?? ""), party: r.party ?? "", tag: x.tag ?? "", count: Number(r.count),
    }));
  });

  const vtypes = VOUCHER_TYPES.filter(want);
  const m = s.transMain, d = s.transDetail;
  const inTypes = (c: SQLiteColumn) => or(...vtypes.map((t) => eq(c, t)));
  const heads = vtypes.length === 0 ? [] : [
    db.select({ id: m.id, vtype: m.vtype, vno: m.vno, date: m.vdate, party: m.accCode, count: photoCount(m.img) })
      .from(m).where(and(inTypes(m.vtype), isPhoto(m.img), ...between(m.vdate)))
      .then((rows) => rows.map((r): VoucherImage => ({ key: `TM-${r.id}`, type: r.vtype, slot: "TM", imgId: r.id, openId: r.id, vno: `${r.vtype}-${r.vno}`, date: r.date, party: r.party ?? "", tag: "", count: Number(r.count) }))),
    // Cash/bank vouchers copy a line's photo onto the counter-line (srno 50+),
    // and one slip is often attached to both lines of a JV pair: show it once.
    db.select({ id: sql<number>`MIN(${d.id})`, openId: m.id, vtype: m.vtype, vno: m.vno, date: m.vdate, party: d.accCode, narration: d.narration, count: photoCount(d.img) })
      .from(d).innerJoin(m, and(eq(d.fyCode, m.fyCode), eq(d.vtype, m.vtype), eq(d.vno, m.vno)))
      .where(and(inTypes(m.vtype), isPhoto(d.img), or(eq(d.vtype, "JV"), lt(d.srno, 50)), ...between(m.vdate)))
      .groupBy(m.id, d.img)
      .then((rows) => rows.map((r): VoucherImage => ({ key: `TD-${r.id}`, type: r.vtype, slot: "TD", imgId: Number(r.id), openId: r.openId, vno: `${r.vtype}-${r.vno}`, date: r.date, party: r.party ?? "", tag: r.narration ?? "", count: Number(r.count) }))),
  ];

  const all = (await Promise.all([...docs, ...heads])).flat();
  const names = new Map((await db.select({ code: s.chartOfAccounts.code, name: s.chartOfAccounts.description }).from(s.chartOfAccounts)).map((a) => [a.code, a.name]));
  for (const r of all) r.party = names.get(r.party) ?? r.party;
  return all.sort((a, b) => b.date.localeCompare(a.date) || b.openId - a.openId || a.key.localeCompare(b.key));
}

/** One photo of one record. */
export async function voucherImage(slot: string, id: number, n: number): Promise<string | null> {
  const x = slot === "TM" ? { table: s.transMain, id: s.transMain.id, img: s.transMain.img }
    : slot === "TD" ? { table: s.transDetail, id: s.transDetail.id, img: s.transDetail.img }
    : SLOTS[slot];
  if (!x) return null;
  const [row] = await db.select({ img: x.img }).from(x.table as SQLiteTable).where(eq(x.id, id)).limit(1);
  return parseImages(row?.img as string | null | undefined)[n] ?? null;
}
