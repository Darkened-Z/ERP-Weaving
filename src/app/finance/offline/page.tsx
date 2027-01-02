import { Shell } from "@/components/shell";
import { Combobox } from "@/components/combobox";
import { ConfirmButton } from "@/components/confirm-button";
import { DateBox } from "@/components/date-box";
import { db, schema } from "@/db";
import { getSession, requireSession, verifySavePassword } from "@/lib/auth";
import { fmtMoney, num, txt } from "@/lib/form";
import { OFFLINE_LABEL, OFFLINE_PAGE, entryTotal, isCash, isReceipt, readEntry, type OfflineEntry, type OfflineType } from "@/lib/offline-entry";
import { discardOfflineEntry, offlineRow, offlineRows, receiveOfflineEntry } from "@/lib/offline-vouchers";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

const BASE = "/finance/offline";
const isAdmin = (role?: string) => role === "ADMIN" || role === "superadmin";
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const dmy = (iso: string) => iso.split("-").reverse().join("/");

async function postEntry(formData: FormData) {
  "use server";
  const session = await verifySavePassword(formData.get("save_password") as string, BASE);
  const row = await offlineRow(String(formData.get("uid") ?? ""));
  if (!row) redirect(BASE);
  const old = JSON.parse(row.payload) as OfflineEntry;
  const col = (k: string) => formData.getAll(k).map((v) => String(v).trim());
  const [accs, narrs, chqNos, chqDates, amounts] = ["line_acc", "line_narr", "line_chq_no", "line_chq_date", "amount"].map(col);
  const read = readEntry({
    ...old,
    vdate: txt(formData.get("vdate")),
    contraAcc: txt(formData.get("contra_acc")),
    lines: accs.map((accCode, i) => ({ accCode, narration: narrs[i], chqNo: chqNos[i], chqDate: chqDates[i], amount: num(amounts[i]) })),
  });
  if ("error" in read) redirect(`${BASE}?error=${encodeURIComponent(read.error)}`);
  const r = await receiveOfflineEntry(session, read.entry, { force: formData.get("force") === "1" });
  revalidatePath(BASE);
  redirect(r.status === "POSTED" ? `${BASE}?posted=${row.vtype}-${r.vno}` : BASE);
}

async function discardEntry(formData: FormData) {
  "use server";
  const session = await getSession();
  if (!session || !isAdmin(session.roleName)) redirect(`${BASE}?error=admin_only`);
  await discardOfflineEntry(String(formData.get("uid") ?? ""), session.fullName);
  revalidatePath(BASE);
  redirect(BASE);
}

const ERRORS: Record<string, string> = {
  no_password: "Enter your password to post.",
  wrong_password: "Wrong password. Nothing was posted.",
  admin_only: "Only an admin can discard an entry.",
};

export default async function OfflineEntriesPage({ searchParams }: { searchParams: Promise<{ error?: string; posted?: string }> }) {
  const session = await requireSession();
  const { error, posted } = await searchParams;
  const { review, done } = await offlineRows();
  const accounts = await db.select({ code: schema.chartOfAccounts.code, name: schema.chartOfAccounts.description })
    .from(schema.chartOfAccounts).where(eq(schema.chartOfAccounts.level, 5)).orderBy(schema.chartOfAccounts.code);
  const options = accounts.map((a) => ({ value: a.code, label: a.name, desc: a.code }));
  const admin = isAdmin(session.roleName);

  return (
    <Shell active="fin-offline">
      <h1 className="page-title mb-1">Offline Entries</h1>
      <p className="text-[13px] text-[var(--muted)] mb-5">Vouchers entered while the internet was off. The ones that could not be posted wait here until someone fixes or discards them.</p>
      {error && <div role="alert" className="border-2 px-4 py-2 mb-4 text-[13px] font-semibold" style={{ borderColor: "var(--danger)", color: "var(--danger)" }}>{ERRORS[error] ?? error}</div>}
      {posted && <div role="status" className="border-2 px-4 py-2 mb-4 text-[13px] font-semibold" style={{ borderColor: "var(--accent)", color: "var(--accent)" }}>Posted as {posted}.</div>}

      <h2 className="section-title">To review ({review.length})</h2>
      {!review.length && <p className="text-[13px] mb-8">Nothing to review.</p>}
      <div className="space-y-5 mb-10">
        {review.map((r) => {
          const e = JSON.parse(r.payload) as OfflineEntry;
          const type = r.vtype as OfflineType;
          return (
            <form key={`${r.uid}-${r.payload}`} action={postEntry} className="bg-white border border-[var(--border)] p-4" autoComplete="off">
              <input type="hidden" name="uid" value={r.uid} />
              <div className="flex flex-wrap justify-between gap-2 mb-1">
                <strong className="text-[14px]">{OFFLINE_LABEL[type]}</strong>
                <span className="mono text-[12px]">Slip {r.uid.slice(0, 6).toUpperCase()} · {r.user_name} · {when(r.entered_at)}</span>
              </div>
              <p className="text-[13px] font-semibold mb-4 text-[var(--danger)]">{r.reason}</p>
              <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,360px)] mb-3">
                <label className="block"><span className="label block mb-1">Date</span><DateBox name="vdate" defaultValue={e.vdate} /></label>
                <div><span className="label block mb-1">{isCash(type) ? "Cash account" : "Bank account"}</span><Combobox name="contra_acc" options={options} defaultValue={e.contraAcc} /></div>
              </div>
              <div className="max-lg:overflow-x-auto max-lg:pb-60 max-lg:-mb-56">
                <table style={{ minWidth: 690 }}>
                  <thead><tr><th style={{ width: "30%" }}>{isReceipt(type) ? "Received from" : "Paid to"}</th><th>Narration</th><th style={{ width: 100 }}>Cheque no.</th><th style={{ width: 142 }}>Cheque date</th><th style={{ width: 116 }}>Amount</th></tr></thead>
                  <tbody>
                    {e.lines.map((l, i) => (
                      <tr key={i}>
                        <td><Combobox name="line_acc" options={options} defaultValue={l.accCode} /></td>
                        <td><input name="line_narr" className="input-box" defaultValue={l.narration ?? ""} aria-label={`Line ${i + 1} narration`} /></td>
                        <td><input name="line_chq_no" className="input-box mono" defaultValue={l.chqNo ?? ""} aria-label={`Line ${i + 1} cheque number`} /></td>
                        <td><DateBox name="line_chq_date" defaultValue={l.chqDate ?? ""} title={`Line ${i + 1} cheque date`} /></td>
                        <td><input name="amount" type="number" step="0.01" min="0" className="input-box mono text-right" defaultValue={l.amount} aria-label={`Line ${i + 1} amount`} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="relative flex flex-wrap items-center gap-3 mt-4">
                <span className="text-[12px] text-[var(--muted)] mr-auto">Total <strong className="mono text-[14px] text-[var(--fg)]">{fmtMoney(entryTotal(e))}</strong></span>
                <input type="password" name="save_password" className="input-box" style={{ width: 180 }} placeholder="Your password" aria-label="Your password" autoComplete="off" />
                <button className="btn">Post voucher</button>
                {!!r.can_force && <button className="btn btn-outline" name="force" value="1">Post anyway</button>}
                {admin && <ConfirmButton className="btn btn-outline" formAction={discardEntry} message="Discard this entry? It will not be posted to the books. The record stays in the list.">Discard</ConfirmButton>}
              </div>
            </form>
          );
        })}
      </div>

      <h2 className="section-title">Finished</h2>
      <div className="overflow-x-auto">
        <table>
          <thead><tr><th>Voucher</th><th>Date</th><th>Type</th><th className="text-right">Amount</th><th>Entered by</th><th>Entered offline</th><th>Synced</th><th>Reviewed by</th></tr></thead>
          <tbody>
            {done.map((r) => (
              <tr key={r.uid}>
                <td className="mono">{r.status === "POSTED" ? <a className="underline" href={`${OFFLINE_PAGE[r.vtype as OfflineType]}?id=${r.main_id}`}>{r.vtype}-{r.vno}</a> : "Discarded"}</td>
                <td className="mono">{dmy(r.vdate)}</td>
                <td>{OFFLINE_LABEL[r.vtype as OfflineType]}</td>
                <td className="mono text-right">{fmtMoney(r.total)}</td>
                <td>{r.user_name}</td>
                <td className="mono">{when(r.entered_at)}</td>
                <td className="mono">{when(r.received_at)}</td>
                <td>{r.resolved_by ?? ""}</td>
              </tr>
            ))}
            {!done.length && <tr><td colSpan={8}>No offline vouchers yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
