// Shape and checks of a voucher entered without internet. Used by the browser
// before saving it on the PC and again by the server before posting it.

export const OFFLINE_TYPES = ["CR", "CP", "BR", "BP"] as const;
export type OfflineType = (typeof OFFLINE_TYPES)[number];

export const OFFLINE_LABEL: Record<OfflineType, string> = {
  CR: "Cash Receipt",
  CP: "Cash Payment",
  BR: "Bank Receipt",
  BP: "Bank Payment",
};
export const OFFLINE_PAGE: Record<OfflineType, string> = { CR: "/finance/cr", CP: "/finance/cp", BR: "/finance/br", BP: "/finance/bp" };
export const CASH_TRN_TYPES = ["CASH", "CHEQUE", "ONLINE", "ADJUSTMENT"];

/** The voucher pages keep party lines below srno 50, where the cash/bank side starts. */
export const MAX_LINES = 40;
export const MAX_BATCH = 50;

export const isCash = (t: OfflineType) => t === "CR" || t === "CP";
export const isReceipt = (t: OfflineType) => t === "CR" || t === "BR";

export type OfflineLine = {
  accCode: string;
  narration: string | null;
  chqNo: string | null;
  chqDate: string | null;
  amount: number;
};
export type OfflineEntry = {
  uid: string;
  userId: number;
  vtype: OfflineType;
  vdate: string;
  enteredAt: string;
  contraAcc: string;
  trnType: string | null;
  narration: string | null;
  lines: OfflineLine[];
};

export const entryTotal = (e: Pick<OfflineEntry, "lines">) => Math.round(e.lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;

const isDate = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** A clean entry, or the reason it cannot be one. */
export function readEntry(raw: unknown): { entry: OfflineEntry } | { error: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.uid !== "string" || !/^[0-9a-f-]{36}$/.test(r.uid)) return { error: "This entry has no valid ID." };
  if (!Number.isInteger(r.userId)) return { error: "This entry does not say who made it." };
  if (!OFFLINE_TYPES.includes(r.vtype as OfflineType)) return { error: "This kind of voucher cannot be entered offline." };
  const vtype = r.vtype as OfflineType;
  if (!isDate(r.vdate)) return { error: "Enter a valid date." };
  const contraAcc = text(r.contraAcc, 40);
  if (!contraAcc) return { error: `Choose the ${isCash(vtype) ? "cash" : "bank"} account.` };
  const lines: OfflineLine[] = [];
  for (const x of Array.isArray(r.lines) ? (r.lines as Record<string, unknown>[]) : []) {
    const accCode = text(x?.accCode, 40);
    const amount = typeof x?.amount === "number" ? Math.round(x.amount * 100) / 100 : NaN;
    if (!accCode) return { error: `Line ${lines.length + 1}: choose an account.` };
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) return { error: `Line ${lines.length + 1}: enter an amount above zero.` };
    if (x.chqDate && !isDate(x.chqDate)) return { error: `Line ${lines.length + 1}: the cheque date is not valid.` };
    lines.push({ accCode, narration: text(x.narration, 500), chqNo: text(x.chqNo, 60), chqDate: (x.chqDate as string) || null, amount });
  }
  if (!lines.length) return { error: "Add at least one line." };
  if (lines.length > MAX_LINES) return { error: `One offline voucher can have up to ${MAX_LINES} lines.` };
  const enteredAt = typeof r.enteredAt === "string" && !Number.isNaN(Date.parse(r.enteredAt)) ? new Date(r.enteredAt).toISOString() : new Date().toISOString();
  return {
    entry: {
      uid: r.uid, userId: r.userId as number, vtype, vdate: r.vdate, enteredAt, contraAcc,
      trnType: text(r.trnType, 30), narration: text(r.narration, 500), lines,
    },
  };
}
