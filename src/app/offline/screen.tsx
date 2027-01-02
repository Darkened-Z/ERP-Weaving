"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Combobox } from "@/components/combobox";
import { DateBox } from "@/components/date-box";
import { FormKeyboard } from "@/components/form-keyboard";
import { BRAND } from "@/lib/brand";
import { fmtMoney, num } from "@/lib/form";
import { CASH_TRN_TYPES, MAX_LINES, OFFLINE_LABEL, entryTotal, isCash, isReceipt, readEntry, type OfflineType } from "@/lib/offline-entry";
import {
  checkConnection, deleteEntry, dropOldEntries, isManualOffline, isOfflineOn, listEntries, onOfflineChange, prepareOffline,
  readOfflineData, saveEntry, setManualOffline, syncEntries, type Connection, type LocalEntry, type OfflineData,
} from "@/lib/offline-store";
import { today } from "@/lib/time";

const ERRORS: Record<string, string> = {
  signed_out: "You are signed out. Sign in again, then come back here to sync. Your vouchers are still on this PC.",
  wrong_password: "Wrong password. Nothing was sent.",
  no_connection: "The connection dropped. Press Sync again when it is back. Nothing will be entered twice.",
  failed: "The server could not take the vouchers. They are still on this PC. Try again in a minute.",
};
/** Short form of the entry's ID, for writing on the paper slip. */
const slip = (uid: string) => uid.slice(0, 6).toUpperCase();
const dmy = (iso: string) => iso.split("-").reverse().join("/");
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

type Row = { key: number; accCode: string; narration: string; chqNo: string; chqDate: string; amount: string };
let rowKey = 0;
const blank = (): Row => ({ key: ++rowKey, accCode: "", narration: "", chqNo: "", chqDate: "", amount: "" });

export function OfflineScreen() {
  const [ready, setReady] = useState(false);
  const [on, setOn] = useState(false);
  const [manual, setManual] = useState(false);
  const [data, setData] = useState<OfflineData | null>(null);
  const [entries, setEntries] = useState<LocalEntry[]>([]);
  const [conn, setConn] = useState<Connection | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [editing, setEditing] = useState<LocalEntry | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [type, setType] = useState<OfflineType>("CP");

  const load = useCallback(async () => {
    try {
      const [d, list] = await Promise.all([readOfflineData(), listEntries()]);
      setData(d);
      setEntries(list);
      if (d) setType((t) => (d.types.includes(t) ? t : d.types[0]));
    } catch {
      setMessage({ text: "This browser did not open its storage. Do not enter vouchers here until it is fixed.", bad: true });
    }
    setOn(isOfflineOn());
    setManual(isManualOffline());
    setReady(true);
  }, []);

  useEffect(() => {
    let live = true;
    const check = async () => {
      const c = await checkConnection();
      if (live) setConn(c);
      return c;
    };
    void (async () => {
      await dropOldEntries().catch(() => {});
      await load();
      const c = await check();
      if (c.userId && isOfflineOn()) await prepareOffline().catch(() => {});
    })();
    const stop = onOfflineChange(load);
    const timer = setInterval(check, 30_000);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      live = false;
      stop();
      clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, [load]);

  const names = useMemo(() => new Map(data?.accounts.map((a) => [a.code, a.name])), [data]);
  const waiting = entries.filter((e) => e.status === "WAITING" || e.status === "SENT");
  const done = entries.filter((e) => e.status !== "WAITING" && e.status !== "SENT").reverse();
  const mine = waiting.filter((e) => e.userId === data?.user.id);
  const online = !!conn?.up && !manual;

  const setUp = async () => {
    setBusy("setup");
    setMessage(null);
    try {
      await prepareOffline();
      setMessage({ text: "This PC is ready. If the internet goes, the ERP opens this page by itself.", bad: false });
    } catch (e) {
      const m = (e as Error).message;
      setMessage({ text: m === "signed_out" ? "Sign in first, then turn this on." : m === "failed" ? "The account list could not be downloaded. Try again." : m, bad: true });
    }
    setBusy("");
  };

  const flip = async () => {
    setBusy("manual");
    try {
      await setManualOffline(!manual);
      setMessage(null);
    } catch (e) {
      setMessage({ text: (e as Error).message, bad: true });
    }
    setBusy("");
  };

  const sync = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    const password = String(new FormData(form).get("sync_password") ?? "");
    if (!data || !password.trim()) return setMessage({ text: "Enter your password to sync.", bad: true });
    setBusy("sync");
    setMessage(null);
    try {
      const r = await syncEntries(data.user.id, password);
      const parts = [r.posted && `${r.posted} posted to the books`, r.review && `${r.review} kept for review`, r.left && `${r.left} still on this PC`].filter(Boolean);
      setMessage({ text: `${r.error ? ERRORS[r.error] + " " : ""}${parts.length ? parts.join(", ") + "." : ""}`.trim(), bad: !!r.error || r.review > 0 || r.left > 0 });
      if (r.error !== "wrong_password") form.reset();
    } catch {
      setMessage({ text: "Sync stopped. Your vouchers are still on this PC.", bad: true });
    }
    setBusy("");
  };

  const edit = (e: LocalEntry | null) => {
    setEditing(e);
    if (e) setType(e.vtype);
    setFormKey((k) => k + 1);
  };

  if (!ready) return <p className="p-8 text-sm">Opening…</p>;

  return (
    <div className="min-h-screen">
      <header className="bg-[var(--sidebar-bg)] text-[var(--sidebar-fg)] px-4 sm:px-8 py-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="mr-auto">
          <div className="text-[10px] uppercase tracking-[0.15em] text-[var(--sidebar-muted)]">{BRAND.name}</div>
          <h1 className="text-[20px] font-extrabold tracking-tight leading-tight">Offline Entry</h1>
        </div>
        {data && <span className="text-[12px]">{data.user.name}</span>}
        <span className="mono text-[11px] uppercase tracking-[0.06em] border border-[var(--sidebar-border)] px-3 py-1.5" role="status">
          {manual ? "Working offline" : conn === null ? "Checking connection" : conn.up ? "Connected" : "No connection"}
        </span>
        {on && (
          <button type="button" role="switch" aria-checked={manual} onClick={flip} disabled={!!busy} className="flex items-center gap-2 text-[12px] font-semibold cursor-pointer">
            <span>Work offline</span>
            <span className={`w-10 h-5 border border-[var(--sidebar-fg)] flex ${manual ? "justify-end bg-[var(--sidebar-active-bg)]" : "justify-start"}`}>
              <span className="w-4 h-full bg-[var(--sidebar-fg)]" />
            </span>
          </button>
        )}
        {online && (
          // eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load, so the service worker decides which page opens
          <a href="/" className="text-[12px] font-semibold border border-[var(--sidebar-fg)] px-3 py-1.5">Back to the ERP</a>
        )}
      </header>

      <main className="p-4 sm:p-8 max-w-[1320px] mx-auto">
        {message && (
          <div role="alert" className="border-2 bg-white px-4 py-3 mb-5 text-[13px] font-semibold" style={{ borderColor: message.bad ? "var(--danger)" : "var(--accent)", color: message.bad ? "var(--danger)" : "var(--accent)" }}>
            {message.text}
          </div>
        )}

        {!on ? (
          <section className="bg-white border border-[var(--border)] p-6 max-w-[640px]">
            <h2 className="text-[16px] font-bold mb-2">Set this PC up to work without internet</h2>
            <p className="text-[13px] leading-relaxed mb-4">
              The voucher screen and the account names are saved in this browser. If the internet or the server goes off, you can still enter cash and bank vouchers here and send them once it is back. Do this only on an office PC.
            </p>
            <button type="button" className="btn" onClick={setUp} disabled={!!busy}>{busy === "setup" ? "Setting up…" : "Turn on for this PC"}</button>
          </section>
        ) : !data ? (
          <section className="bg-white border border-[var(--border)] p-6 max-w-[640px]">
            <h2 className="text-[16px] font-bold mb-2">Sign in to continue</h2>
            <p className="text-[13px] leading-relaxed">
              The last person signed out on this PC, so the account names were removed. Sign in once while there is internet.
              {waiting.length > 0 && ` ${waiting.length === 1 ? "1 voucher is" : `${waiting.length} vouchers are`} still saved here, waiting to sync.`}
            </p>
            {online && <a href="/login" className="btn mt-4">Sign in</a>}
          </section>
        ) : (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px] items-start">
            <section className="bg-white border border-[var(--border)]">
              <div className="flex flex-wrap border-b border-[var(--border)]">
                {data.types.map((t) => (
                  <button key={t} type="button" aria-pressed={t === type} disabled={!!editing} onClick={() => { setType(t); setFormKey((k) => k + 1); }}
                    className={`px-4 py-3 text-[12px] font-bold uppercase tracking-[0.04em] cursor-pointer disabled:cursor-not-allowed ${t === type ? "bg-[var(--accent)] text-white" : "text-[var(--muted)]"}`}>
                    {OFFLINE_LABEL[t]}
                  </button>
                ))}
              </div>
              <VoucherForm
                key={`${type}-${formKey}`} type={type} data={data} editing={editing}
                onCancel={() => edit(null)}
                onSaved={(text) => { edit(null); setMessage({ text, bad: false }); }}
                onError={(text) => setMessage({ text, bad: true })}
              />
            </section>

            <div className="space-y-6">
              <section className="bg-white border border-[var(--border)] p-4">
                <h2 className="text-[13px] font-bold mb-3">{waiting.length ? `${waiting.length} waiting to sync` : "Nothing waiting to sync"}</h2>
                {waiting.length > 0 && !online && (
                  <p className="text-[12px] text-[var(--muted)] mb-3">{manual ? "Turn off Work offline to sync." : "You can sync as soon as the connection is back."}</p>
                )}
                {mine.length > 0 && online && (conn?.userId === data.user.id ? (
                  <form onSubmit={sync} className="flex gap-2 mb-4">
                    <input type="password" name="sync_password" className="input-box" placeholder="Your password" aria-label="Your password" autoComplete="off" />
                    <button className="btn whitespace-nowrap" disabled={!!busy}>{busy === "sync" ? "Syncing…" : "Sync now"}</button>
                  </form>
                ) : (
                  <p className="text-[12px] mb-4"><a href="/login" className="underline font-semibold">Sign in as {data.user.name}</a> to sync.</p>
                ))}
                <ul className="divide-y divide-[var(--border-light)]">
                  {waiting.map((e) => (
                    <li key={e.uid} className="py-3">
                      <EntryLine e={e} names={names} />
                      {e.note && <p className="text-[12px] mt-1 font-semibold text-[var(--danger)]">{e.note}</p>}
                      {e.userId !== data.user.id ? (
                        <p className="text-[11px] mt-1 text-[var(--muted)]">Entered by {e.userName}. They need to sign in to sync it.</p>
                      ) : e.status === "SENT" ? (
                        <p className="text-[11px] mt-1 text-[var(--muted)]">Sent, no answer yet. Sync again to confirm it. It cannot be entered twice.</p>
                      ) : (
                        <div className="flex gap-2 mt-2">
                          <button type="button" className="btn btn-outline btn-sm" onClick={() => edit(e)}>Change</button>
                          <button type="button" className="btn btn-outline btn-sm" onClick={async () => {
                            if (!window.confirm("Remove this voucher from the PC? It has not been synced, so it will be gone.")) return;
                            if (editing?.uid === e.uid) edit(null);
                            if (!(await deleteEntry(e.uid).catch(() => false))) setMessage({ text: "It was not removed. It may already have been sent.", bad: true });
                          }}>Remove</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>

              {done.length > 0 && (
                <section className="bg-white border border-[var(--border)] p-4">
                  <h2 className="text-[13px] font-bold mb-1">Synced from this PC</h2>
                  <ul className="divide-y divide-[var(--border-light)] max-h-[420px] overflow-y-auto">
                    {done.map((e) => (
                      <li key={e.uid} className="py-3">
                        <EntryLine e={e} names={names} />
                        {e.status === "POSTED"
                          ? <p className="text-[12px] mt-1 font-semibold">Posted as <span className="mono">{e.vtype}-{e.vno}</span></p>
                          : e.status === "REVIEW"
                            ? <p className="text-[12px] mt-1 font-semibold text-[var(--danger)]">Needs review. {e.note} See Offline Entries in the Finance menu.</p>
                            : <p className="text-[12px] mt-1">Discarded by the office</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <p className="text-[11px] text-[var(--muted)]">Account names last updated {when(data.at)}. Vouchers are kept in this browser only. Do not clear its data while any are waiting.</p>
            </div>
          </div>
        )}
      </main>
      <FormKeyboard />
    </div>
  );
}

function EntryLine({ e, names }: { e: LocalEntry; names: Map<string, string> }) {
  const first = e.lines[0];
  return (
    <div className="text-[12px]">
      <div className="flex justify-between gap-3 font-semibold">
        <span>{OFFLINE_LABEL[e.vtype]}</span>
        <span className="mono">{fmtMoney(entryTotal(e))}</span>
      </div>
      <div className="truncate">{names.get(first.accCode) ?? first.accCode}{e.lines.length > 1 && ` and ${e.lines.length - 1} more`}</div>
      <div className="mono text-[11px] text-[var(--muted)]">{dmy(e.vdate)} · Slip {slip(e.uid)}</div>
    </div>
  );
}

function VoucherForm({ type, data, editing, onCancel, onSaved, onError }: {
  type: OfflineType; data: OfflineData; editing: LocalEntry | null;
  onCancel: () => void; onSaved: (text: string) => void; onError: (text: string) => void;
}) {
  const cash = isCash(type);
  const [rows, setRows] = useState<Row[]>(() => editing
    ? editing.lines.map((l) => ({ key: ++rowKey, accCode: l.accCode, narration: l.narration ?? "", chqNo: l.chqNo ?? "", chqDate: l.chqDate ?? "", amount: String(l.amount) }))
    : Array.from({ length: 5 }, blank));
  const [total, setTotal] = useState(() => (editing ? entryTotal(editing) : 0));
  const [saving, setSaving] = useState(false);
  const options = useMemo(() => data.accounts.map((a) => ({ value: a.code, label: a.name, desc: a.code })), [data]);
  const known = useMemo(() => new Set(data.accounts.map((a) => a.code)), [data]);

  const addUp = (form: HTMLFormElement) => setTotal(new FormData(form).getAll("amount").reduce((s, v) => s + (num(v) ?? 0), 0));

  const save = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (saving) return;
    const f = new FormData(ev.currentTarget);
    const col = (k: string) => f.getAll(k).map((v) => String(v).trim());
    const [accs, narrs, chqNos, chqDates, amounts] = ["line_acc", "line_narr", "line_chq_no", "line_chq_date", "amount"].map(col);
    const used = accs.map((_, i) => i).filter((i) => accs[i] || narrs[i] || chqNos[i] || amounts[i]);
    const contraAcc = String(f.get("contra_acc") ?? "").trim();
    const read = readEntry({
      uid: editing?.uid ?? crypto.randomUUID(),
      userId: data.user.id,
      vtype: type,
      vdate: String(f.get("vdate") ?? ""),
      enteredAt: editing?.enteredAt ?? new Date().toISOString(),
      contraAcc,
      trnType: f.get("trn_type"),
      narration: f.get("narration"),
      lines: used.map((i) => ({ accCode: accs[i], narration: narrs[i], chqNo: chqNos[i], chqDate: chqDates[i], amount: num(amounts[i]) })),
    });
    if ("error" in read) return onError(read.error);
    const unknown = [contraAcc, ...used.map((i) => accs[i])].find((c) => !known.has(c));
    if (unknown) return onError(`"${unknown}" is not in the account list. Pick the account from the list.`);
    setSaving(true);
    try {
      if (await saveEntry(read.entry, data.user.name)) return onSaved(`Saved on this PC. Slip ${slip(read.entry.uid)}, ${fmtMoney(entryTotal(read.entry))}. It gets its voucher number when it syncs.`);
      onError("This voucher was already sent, so it cannot be changed here.");
    } catch {
      onError("This PC could not save the voucher. Write it on paper and check the free space on the disk.");
    }
    setSaving(false);
  };

  return (
    <form onSubmit={save} onInput={(e) => addUp(e.currentTarget)} className="p-4 sm:p-5" autoComplete="off">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block"><span className="label block mb-1">Date</span><DateBox name="vdate" defaultValue={editing?.vdate ?? today()} /></label>
        <div className="lg:col-span-2">
          <span className="label block mb-1">{cash ? "Cash account" : "Bank account"}</span>
          <Combobox name="contra_acc" options={options} defaultValue={editing?.contraAcc ?? (cash ? data.cashAcc : "")} placeholder={cash ? "Choose the cash account" : "Choose the bank account"} />
        </div>
        <label className="block">
          <span className="label block mb-1">Type</span>
          <select name="trn_type" className="input-box mono" defaultValue={editing?.trnType ?? (cash ? "CASH" : "")}>
            {(cash ? CASH_TRN_TYPES : ["", "ADJUSTMENT"]).map((t) => <option key={t} value={t}>{t || "NORMAL"}</option>)}
          </select>
        </label>
        {cash && (
          <label className="block sm:col-span-2 lg:col-span-4"><span className="label block mb-1">Narration</span><input name="narration" className="input-box" defaultValue={editing?.narration ?? ""} /></label>
        )}
      </div>

      <div className="mt-5 max-lg:overflow-x-auto max-lg:pb-60 max-lg:-mb-56">
        <table style={{ minWidth: 690 }}>
          <thead><tr><th style={{ width: "30%" }}>{isReceipt(type) ? "Received from" : "Paid to"}</th><th>Narration</th><th style={{ width: 100 }}>Cheque no.</th><th style={{ width: 142 }}>Cheque date</th><th style={{ width: 116 }}>Amount</th><th style={{ width: 34 }} /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key}>
                <td><Combobox name="line_acc" options={options} defaultValue={r.accCode} placeholder="Account" /></td>
                <td><input name="line_narr" className="input-box" defaultValue={r.narration} aria-label={`Line ${i + 1} narration`} /></td>
                <td><input name="line_chq_no" className="input-box mono" defaultValue={r.chqNo} aria-label={`Line ${i + 1} cheque number`} /></td>
                <td><DateBox name="line_chq_date" defaultValue={r.chqDate} title={`Line ${i + 1} cheque date`} /></td>
                <td><input name="amount" type="number" step="0.01" min="0" className="input-box mono text-right" defaultValue={r.amount} aria-label={`Line ${i + 1} amount`} /></td>
                <td>
                  <button type="button" tabIndex={-1} aria-label={`Remove line ${i + 1}`} className="px-2 cursor-pointer text-[var(--muted)]" onClick={(ev) => {
                    const form = ev.currentTarget.form!;
                    setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : [blank()]));
                    setTimeout(() => addUp(form));
                  }}>×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="relative flex flex-wrap items-center gap-3 mt-4">
        <button type="button" className="btn btn-outline btn-sm" disabled={rows.length >= MAX_LINES} onClick={() => setRows((rs) => [...rs, blank()])}>Add line</button>
        <span className="ml-auto text-[12px] text-[var(--muted)]">Total <strong className="mono text-[16px] text-[var(--fg)] ml-2">{fmtMoney(total) || "0"}</strong></span>
        {editing && <button type="button" className="btn btn-outline" onClick={onCancel}>Cancel change</button>}
        <button className="btn" disabled={saving}>{editing ? "Save change" : "Save on this PC"}</button>
      </div>
      <p className="text-[11px] text-[var(--muted)] mt-3">Photos cannot be added offline. Open the voucher after it syncs and add them there.</p>
    </form>
  );
}
