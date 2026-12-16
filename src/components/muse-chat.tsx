"use client";

import { useEffect, useRef, useState } from "react";
import type { MuseBlock } from "@/lib/muse/answer";
import { ASK_EVENT, BriefCard, karachiDay, loadBrief, suggestions } from "./muse-manager";
import type { Briefing } from "@/lib/muse/briefing";

/**
 * Muse, the ERP's own assistant (no AI, no outside service). A floating chat on
 * every page, or the whole /muse page with `inline`. The conversation lives in
 * this browser tab only (sessionStorage); the server keeps nothing.
 */

type Msg = { from: "me" | "muse"; text?: string; blocks?: MuseBlock[]; id: number };
type CardState = { busy?: boolean; done?: { ok: boolean; message: string; href?: string } };

const KEY = "muse-chat-v1";
/** Fired by MuseTrigger (top bar, beside Search) to open the chat. */
const OPEN_EVENT = "muse:open";

/**
 * The Muse button in the top bar, beside Search. It used to float bottom-right
 * and sat on top of the last row / closing balance of long pages like the
 * ledger (owner 2026-12-09).
 */
export function MuseTrigger({ compact = false }: { compact?: boolean }) {
  const [badge, setBadge] = useState<{ count: number; high: number } | null>(null);
  useEffect(() => {
    let live = true;
    loadBrief().then((r) => { if (live && r) setBadge({ count: r.count, high: r.high }); });
    return () => { live = false; };
  }, []);
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))}
      aria-label="Open Muse assistant"
      title="Muse — ERP assistant"
      className={`no-print shrink-0 rounded-md bg-[var(--accent)] text-white h-9 flex items-center gap-2 cursor-pointer hover:opacity-90 ${compact ? "px-2.5" : "px-3"}`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
      {!compact && <span className="font-semibold text-[13px]">Muse</span>}
      {badge && badge.count > 0 && (
        <span
          className="mono text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center"
          style={{ background: badge.high ? "#dc2626" : "#fff", color: badge.high ? "#fff" : "var(--accent)" }}
          title={`${badge.count} thing${badge.count > 1 ? "s" : ""} need attention`}
        >
          {badge.count > 99 ? "99+" : badge.count}
        </span>
      )}
    </button>
  );
}
/** Last day Muse opened itself, and the urgent count it showed then (so a NEW urgent problem pops it open again). */
const SEEN = "muse-auto-v1";
let seq = 0;

export function MuseChat({ inline = false }: { inline?: boolean }) {
  const [open, setOpen] = useState(inline);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [brief, setBrief] = useState<Briefing | null>(null);
  useEffect(() => { if (open) loadBrief().then((r) => r && setBrief(r.briefing)); }, [open]);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Msg[] | null;
      if (saved?.length) {
        setMsgs(saved);
        seq = Math.max(...saved.map((m) => m.id)) + 1;
      }
    } catch { /* a broken copy is simply dropped */ }
  }, []);
  useEffect(() => {
    try { sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-40))); } catch { /* storage full: keep chatting */ }
    // A Muse reply starts at its own top (a long briefing reads from the greeting down).
    const all = list.current?.querySelectorAll<HTMLElement>("[data-msg]");
    const last = all?.[all.length - 1];
    if (last && msgs[msgs.length - 1]?.from === "muse") list.current?.scrollTo({ top: last.offsetTop - 8 });
    else list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [msgs]);
  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  useEffect(() => {
    if (inline) return;
    const show = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, [inline]);
  useEffect(() => {
    const ask = (e: Event) => { setOpen(true); const t = (e as CustomEvent<string>).detail; if (t) void send(t); };
    window.addEventListener(ASK_EVENT, ask);
    return () => window.removeEventListener(ASK_EVENT, ask);
  });

  // Muse speaks first: the first page of the day opens the briefing on its own,
  // and so does any later page where the urgent count has gone up since.
  useEffect(() => {
    if (inline) return;
    let live = true;
    loadBrief().then((r) => {
      if (!live || !r) return;
      const day = karachiDay();
      let seen: { day: string; high: number } | null = null;
      try { seen = JSON.parse(localStorage.getItem(SEEN) ?? "null"); } catch { /* none */ }
      const firstToday = seen?.day !== day;
      const moreUrgent = !firstToday && r.high > (seen?.high ?? 0);
      try { localStorage.setItem(SEEN, JSON.stringify({ day, high: r.high })); } catch { /* storage full */ }
      if (!firstToday && !moreUrgent) return;
      if (!r.count && !firstToday) return;
      setMsgs((m) => [...m, { from: "muse", id: seq++, blocks: [
        ...(moreUrgent ? [{ t: "text" as const, text: "Something new needs fixing:" }] : []),
        { t: "brief", b: r.briefing },
      ] }]);
      setOpen(true);
      const g = r.briefing.groups.map((x) => `${x.items.length} ${x.title.toLowerCase()}`).join("; ");
      void fetch("/muse/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: window.location.pathname, summary: `${moreUrgent ? "new urgent problem; " : ""}${g || "all clear"}` }) }).catch(() => {});
    });
    return () => { live = false; };
  }, [inline]);

  async function send(text: string) {
    const t = text.trim();
    if (!t || busy) return;
    setInput("");
    setMsgs((m) => [...m, { from: "me", text: t, id: seq++ }]);
    setBusy(true);
    try {
      const r = await fetch("/muse/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: t, path: window.location.pathname }) });
      const j = (await r.json().catch(() => ({}))) as { blocks?: MuseBlock[]; error?: string };
      setMsgs((m) => [...m, { from: "muse", id: seq++, blocks: j.blocks ?? [{ t: "text", text: j.error ?? "Something went wrong — try again." }] }]);
    } catch {
      setMsgs((m) => [...m, { from: "muse", id: seq++, blocks: [{ t: "text", text: "Couldn't reach the server. Check the connection and try again." }] }]);
    } finally {
      setBusy(false);
      box.current?.focus();
    }
  }

  async function confirm(key: string, body: Record<string, unknown>) {
    setCards((c) => ({ ...c, [key]: { busy: true } }));
    try {
      const r = await fetch("/muse/task", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; href?: string; error?: string };
      setCards((c) => ({ ...c, [key]: { done: { ok: !!j.ok, message: j.message ?? j.error ?? "Failed.", href: j.href } } }));
    } catch {
      setCards((c) => ({ ...c, [key]: { done: { ok: false, message: "Couldn't reach the server." } } }));
    }
  }
  const cancel = (key: string) => setCards((c) => ({ ...c, [key]: { done: { ok: false, message: "Cancelled — nothing was changed." } } }));

  function renderBlock(b: MuseBlock, k: string) {
    const card = cards[k];
    const outcome = card?.done && (
      <div className="mt-2 text-[12px]" style={{ color: card.done.ok ? "#15803d" : "var(--muted)" }}>
        {card.done.ok ? "✓ " : ""}{card.done.message}{" "}
        {card.done.href && <a href={card.done.href} className="underline">Open</a>}
      </div>
    );
    const buttons = (body: Record<string, unknown>) =>
      !card?.done && (
        <div className="flex gap-2 mt-2">
          <button type="button" className="btn btn-sm" disabled={card?.busy} onClick={() => confirm(k, body)}>{card?.busy ? "Saving…" : "Confirm"}</button>
          <button type="button" className="btn btn-outline btn-sm" disabled={card?.busy} onClick={() => cancel(k)}>Cancel</button>
        </div>
      );

    switch (b.t) {
      case "brief":
        return <BriefCard b={b.b} />;
      case "text":
        return <div className="whitespace-pre-wrap">{b.text}</div>;
      case "table":
        return (
          <div className="overflow-x-auto my-1">
            <table className="w-full text-[11.5px] border-collapse">
              <thead>
                <tr>{b.head.map((h, i) => <th key={i} className="text-left px-1.5 py-1 border-b border-[var(--border)] font-semibold" style={b.num?.includes(i) ? { textAlign: "right" } : undefined}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {b.rows.map((r, ri) => (
                  <tr key={ri}>{r.map((c, ci) => <td key={ci} className="px-1.5 py-1 border-b border-[var(--border-light)] align-top" style={b.num?.includes(ci) ? { textAlign: "right", whiteSpace: "nowrap" } : undefined}>{c}</td>)}</tr>
                ))}
              </tbody>
              {b.foot && (
                <tfoot>
                  <tr>{b.foot.map((c, ci) => <td key={ci} className="px-1.5 py-1 font-semibold" style={b.num?.includes(ci) ? { textAlign: "right", whiteSpace: "nowrap" } : undefined}>{c}</td>)}</tr>
                </tfoot>
              )}
            </table>
          </div>
        );
      case "links":
        return (
          <div className="flex flex-wrap gap-1.5 mt-1">
            {b.links.map((l, i) => <a key={i} href={l.href} className="btn btn-outline btn-sm" style={{ textTransform: "none" }}>{l.label} →</a>)}
          </div>
        );
      case "choices":
        return (
          <div className="flex flex-col gap-1 mt-1">
            {b.items.map((c, i) => <button key={i} type="button" className="text-left underline text-[12px] cursor-pointer" onClick={() => send(c.ask)}>{c.label}</button>)}
          </div>
        );
      case "task_create":
        return (
          <div className="border border-[var(--border)] rounded p-2 mt-1 bg-[var(--bg)]">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">New task — confirm to assign</div>
            <div className="font-semibold mt-0.5">{b.title}</div>
            <div className="text-[12px] mt-0.5">To: {b.assignees.map((a) => a.name).join(", ")}</div>
            <div className="text-[12px]">Date: {b.date ?? "none"} · Priority: {b.priority}</div>
            {buttons({ action: "create", title: b.title, date: b.date, priority: b.priority, assignees: b.assignees.map((a) => a.id) })}
            {outcome}
          </div>
        );
      case "task_update":
        return (
          <div className="border border-[var(--border)] rounded p-2 mt-1 bg-[var(--bg)]">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">Update {b.taskNo} — confirm</div>
            <div className="font-semibold mt-0.5">{b.title}</div>
            {b.status && <div className="text-[12px]">Status → {b.status.replace("_", " ")}</div>}
            {b.comment && <div className="text-[12px]">Comment: “{b.comment}”</div>}
            {buttons({ action: "update", taskId: b.taskId, status: b.status, comment: b.comment })}
            {outcome}
          </div>
        );
      case "draft":
        return (
          <div className="border border-dashed border-[var(--border)] rounded p-2 mt-1">
            <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]">{b.vtype === "CP" ? "Cash payment" : "Cash receipt"} draft — not saved</div>
            <table className="text-[12px] mt-1">
              <tbody>
                <tr><td className="pr-3 text-[var(--muted)]">Date</td><td>{b.date}</td></tr>
                <tr><td className="pr-3 text-[var(--muted)]">{b.vtype === "CP" ? "Paid to" : "Received from"}</td><td>{b.accountName} <span className="text-[var(--muted)]">({b.account})</span></td></tr>
                <tr><td className="pr-3 text-[var(--muted)]">Amount</td><td className="font-semibold">{b.amount.toLocaleString("en-PK", { minimumFractionDigits: 2 })}</td></tr>
                {b.narration && <tr><td className="pr-3 text-[var(--muted)]">Narration</td><td>{b.narration}</td></tr>}
              </tbody>
            </table>
            <div className="text-[11px] text-[var(--muted)] mt-1">Muse never saves vouchers. Enter it on the form, check it, and save it yourself.</div>
            <div className="flex gap-2 mt-2">
              <a href={b.href} className="btn btn-sm" style={{ textTransform: "none" }}>Open {b.vtype} form →</a>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => navigator.clipboard?.writeText(`${b.accountName} (${b.account})\t${b.amount}\t${b.narration}`)}>Copy</button>
            </div>
          </div>
        );
    }
  }

  const panel = (
    <div
      role="dialog"
      aria-label="Muse assistant"
      className={`no-print bg-white flex flex-col ${inline ? "border border-[var(--border)] h-[70vh]" : "fixed z-[60] shadow-2xl border border-[var(--border)] rounded-lg right-3 top-[68px] sm:right-5 w-[calc(100vw-1.5rem)] sm:w-[400px] h-[min(70vh,calc(100vh-80px))] sm:h-[min(560px,calc(100vh-80px))]"}`}
    >
      <div className="flex items-center justify-between px-3 py-2 bg-[var(--accent)] text-white rounded-t-lg">
        <div>
          <div className="font-semibold text-[14px]">Muse</div>
          <div className="text-[10px] opacity-80">Your mill manager · watches the books, asks before changing anything</div>
        </div>
        <div className="flex gap-2 items-center">
          {msgs.length > 0 && <button type="button" className="text-[11px] opacity-80 hover:opacity-100 cursor-pointer" onClick={() => { setMsgs([]); setCards({}); }}>Clear</button>}
          {!inline && <button type="button" aria-label="Close" className="text-xl leading-none cursor-pointer px-1" onClick={() => setOpen(false)}>&times;</button>}
        </div>
      </div>

      <div ref={list} className="relative flex-1 overflow-y-auto p-3 space-y-3 text-[13px]">
        {msgs.length === 0 && (
          <div className="text-[var(--muted)]">
            <div>Assalam o alaikum! I keep an eye on the books for you. Type <b>brief</b> for today&apos;s problems and tasks, or ask about balances, ledgers, yarn stock, production or vouchers.</div>
            <div className="mt-1">Type <b>help</b> for examples. Messages are kept in the Muse Log, which admins can read.</div>
          </div>
        )}
        {msgs.map((m) =>
          m.from === "me" ? (
            <div key={m.id} data-msg className="flex justify-end">
              <div className="bg-[var(--accent)] text-white rounded-lg px-3 py-1.5 max-w-[85%] whitespace-pre-wrap">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} data-msg className="bg-[var(--bg)] rounded-lg px-3 py-2 max-w-[100%] space-y-1">
              {m.blocks?.map((b, i) => <div key={i}>{renderBlock(b, `${m.id}:${i}`)}</div>)}
            </div>
          ),
        )}
        {busy && <div className="text-[var(--muted)] text-[12px]">Muse is looking…</div>}
      </div>

      <div className="border-t border-[var(--border-light)] p-2">
        <div className="flex gap-1 mb-2 overflow-x-auto pb-0.5" aria-label="Suggested questions">
          {suggestions(brief).map((s) => (
            <button key={s.ask} type="button" disabled={busy} className="text-[11px] border border-[var(--border)] rounded-full px-2 py-0.5 cursor-pointer hover:bg-[var(--bg)] whitespace-nowrap shrink-0" onClick={() => (s.fill ? (setInput(s.ask), box.current?.focus()) : send(s.ask))}>{s.label}</button>
          ))}
        </div>
        <div className="flex gap-2">
          <input
            ref={box}
            value={input}
            maxLength={500}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); send(input); }
              if (e.key === "Escape" && !inline) setOpen(false);
            }}
            placeholder="Ask Muse… e.g. balance noor"
            aria-label="Message Muse"
            autoComplete="off"
            className="input-box flex-1"
            style={{ height: 34 }}
          />
          <button type="button" className="btn btn-sm" disabled={busy || !input.trim()} onClick={() => send(input)}>Send</button>
        </div>
      </div>
    </div>
  );

  if (inline) return panel;
  // Closed: nothing on the page — the button lives in the top bar (MuseTrigger).
  return open ? panel : null;
}
