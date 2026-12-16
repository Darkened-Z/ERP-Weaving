"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { Briefing } from "@/lib/muse/briefing";
import type { Severity } from "@/lib/muse/checks";

/**
 * Muse as the mill's manager (owner 2026-12-16, rules only — no AI): the daily
 * briefing card, the badge data for the top-bar button, and live hints on the
 * page being worked on.
 */

export type BriefResp = { briefing: Briefing; count: number; high: number };

/** Ask Muse something from anywhere: opens the panel and sends the line. */
export const ASK_EVENT = "muse:ask";
export const askMuse = (text: string) => window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: text }));

const CACHE = "muse-brief-cache-v1";
const TTL = 3 * 60_000;
let pending: Promise<BriefResp | null> | null = null;

/** The briefing, shared by the badge and the panel; kept 3 minutes in this tab. */
export function loadBrief(force = false): Promise<BriefResp | null> {
  if (!force) {
    try {
      const c = JSON.parse(sessionStorage.getItem(CACHE) ?? "null") as { at: number; data: BriefResp } | null;
      if (c && Date.now() - c.at < TTL) return Promise.resolve(c.data);
    } catch { /* ignore a broken copy */ }
    if (pending) return pending;
  }
  pending = fetch("/muse/brief", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    .then((r) => (r.ok ? (r.json() as Promise<BriefResp>) : null))
    .then((data) => {
      if (data) try { sessionStorage.setItem(CACHE, JSON.stringify({ at: Date.now(), data })); } catch { /* storage full */ }
      return data;
    })
    .catch(() => null)
    .finally(() => { pending = null; });
  return pending;
}

export const karachiDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());

const SEV: Record<Severity, { label: string; color: string }> = {
  high: { label: "Fix now", color: "#b91c1c" },
  medium: { label: "Check", color: "#b45309" },
  low: { label: "Tidy up", color: "#57534e" },
};

const SHOW = 5;

export type Suggestion = { label: string; ask: string; fill?: boolean };

const GENERAL: Suggestion[] = [
  { label: "Today's briefing", ask: "brief" },
  { label: "Who is late?", ask: "scores" },
  { label: "My tasks", ask: "my tasks" },
  { label: "Overdue tasks", ask: "overdue" },
  { label: "Production yesterday", ask: "production yesterday" },
  { label: "Yarn stock", ask: "yarn stock" },
  { label: "A party's balance…", ask: "balance ", fill: true },
  { label: "What can you ask?", ask: "help" },
];

/** Tap-to-ask questions: about today's top problems first, then the everyday ones. */
export function suggestions(b?: Briefing | null): Suggestion[] {
  const mine: Suggestion[] = [];
  for (const g of b?.groups.slice(0, 4) ?? []) {
    const it = g.items[0];
    if (it) mine.push({ label: `Why: ${it.label.split(" — ")[0]}`, ask: `why ${it.label}` });
  }
  if (b?.groups.length) mine.push({ label: `Explain: ${b.groups[0].title.split(" ").slice(0, 5).join(" ")}…`, ask: `explain ${b.groups[0].id}` });
  return [...mine, ...GENERAL];
}

/** Suggested questions as a list (Muse page) — each tap asks the inline chat. */
export function SuggestedQuestions() {
  const [b, setB] = useState<Briefing | null>(null);
  useEffect(() => {
    let live = true;
    loadBrief().then((r) => { if (live && r) setB(r.briefing); });
    return () => { live = false; };
  }, []);
  return (
    <div className="flex flex-wrap gap-1.5">
      {suggestions(b).filter((x) => !x.fill).map((x) => (
        <button key={x.ask} type="button" onClick={() => askMuse(x.ask)} className="text-[12px] border border-[var(--border)] px-2.5 py-1 cursor-pointer hover:bg-[var(--bg)] text-left">
          {x.label}
        </button>
      ))}
    </div>
  );
}

/** Red count beside "Muse Assistant" in the sidebar, same number as the top-bar button. */
export function MuseNavBadge() {
  const [b, setB] = useState<{ count: number; high: number } | null>(null);
  useEffect(() => {
    let live = true;
    loadBrief().then((r) => { if (live && r) setB({ count: r.count, high: r.high }); });
    return () => { live = false; };
  }, []);
  if (!b || !b.count) return null;
  return (
    <span
      className="mono text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center text-white"
      style={{ background: "#dc2626" }}
      title={`${b.count} thing${b.count > 1 ? "s" : ""} need attention${b.high ? ` · ${b.high} to fix now` : ""}`}
    >
      {b.count > 99 ? "99+" : b.count}
    </span>
  );
}

/** `all` = list every item (the Muse page); the panel shows the first few of each group. */
export function BriefCard({ b, all = false }: { b: Briefing; all?: boolean }) {
  const show = all ? Infinity : SHOW;
  const total = b.counts.high + b.counts.medium + b.counts.low;
  const summary = [
    b.counts.high && `${b.counts.high} to fix now`,
    b.counts.medium && `${b.counts.medium} to check`,
    b.counts.low && `${b.counts.low} to tidy up`,
  ].filter(Boolean).join(" · ");
  const days = (d?: number) => (d == null ? "" : d === 0 ? "new today" : `${d} day${d > 1 ? "s" : ""} open`);

  return (
    <div className="space-y-3">
      <div>
        <div className="font-semibold">{b.greeting}, {b.name}.</div>
        <div className="text-[12px] mt-0.5">
          {total ? `Here's what needs attention in your areas: ${summary}.` : "All clear — nothing needs fixing in your areas right now."}
        </div>
      </div>

      {b.groups.map((g) => (
        <div key={g.id} className="border-l-2 pl-2" style={{ borderColor: SEV[g.severity].color }}>
          <div className="flex items-baseline gap-2">
            <span className="text-[9px] uppercase tracking-[0.1em] font-bold" style={{ color: SEV[g.severity].color }}>{SEV[g.severity].label}</span>
            <span className="font-semibold text-[12.5px]">{g.title}</span>
            <span className="mono text-[12px] ml-auto">{g.items.length}</span>
          </div>
          <ul className="mt-1 space-y-0.5">
            {g.items.slice(0, show).map((it) => (
              <li key={it.key} className="text-[12px] flex gap-2">
                <a href={it.href} className="underline decoration-[var(--border)] hover:decoration-current flex-1 min-w-0">{it.label}</a>
                {it.days != null && <span className="text-[10.5px] text-[var(--muted)] whitespace-nowrap">{days(it.days)}</span>}
                <button type="button" onClick={() => askMuse(`why ${it.label}`)} title="Ask Muse about this" className="text-[10.5px] font-semibold text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap">Ask</button>
              </li>
            ))}
          </ul>
          {g.items.length > show && <a href={g.page} className="text-[11px] underline text-[var(--muted)]">+ {g.items.length - show} more on the page</a>}
          <div className="text-[11px] text-[var(--muted)] mt-0.5">{g.advice}</div>
        </div>
      ))}

      {(b.tasks.overdue.length > 0 || b.tasks.today.length > 0 || (b.tasks.teamOverdue ?? 0) > 0) && (
        <div className="border-l-2 border-[var(--accent)] pl-2">
          <div className="font-semibold text-[12.5px]">Tasks</div>
          {b.tasks.overdue.slice(0, show).map((t) => (
            <div key={t.id} className="text-[12px]"><Link href={`/tasks/${t.id}`} className="underline">{t.no}</Link> {t.title} <span className="text-[#b91c1c] text-[10.5px]">overdue since {t.date}</span></div>
          ))}
          {b.tasks.today.slice(0, show).map((t) => (
            <div key={t.id} className="text-[12px]"><Link href={`/tasks/${t.id}`} className="underline">{t.no}</Link> {t.title} <span className="text-[var(--muted)] text-[10.5px]">due today</span></div>
          ))}
          {b.tasks.scope === "mill" && (b.tasks.teamOverdue ?? 0) > 0 && (
            <div className="text-[12px] mt-0.5"><Link href="/tasks?view=list" className="underline">Team: {b.tasks.teamOverdue} task{b.tasks.teamOverdue! > 1 ? "s" : ""} overdue</Link> — type <b>scores</b> to see who.</div>
          )}
        </div>
      )}

      {(b.stats.fixed7 > 0 || b.stats.open > 0) && (
        <div className="text-[11px] text-[var(--muted)] border-t border-[var(--border-light)] pt-1.5">
          Fixed in the last 7 days: <b>{b.stats.fixed7}</b>
          {b.stats.open > 0 && <> · oldest still open: <b>{b.stats.oldestDays}</b> day{b.stats.oldestDays === 1 ? "" : "s"}</>}
          {b.stats.avgFixDays != null && <> · average fix: <b>{b.stats.avgFixDays}</b> days</>}
        </div>
      )}
    </div>
  );
}

type Hint = { id: string; title: string; severity: Severity; advice: string; total: number };
type RecordHint = { key: string; label: string; title: string; advice: string; severity: Severity };

function Hints() {
  const path = usePathname();
  const params = useSearchParams();
  const id = params.get("id");
  const [data, setData] = useState<{ checks: Hint[]; record: RecordHint[] } | null>(null);
  const at = `${path}|${id ?? ""}`;
  // Hiding lasts for this page/record only; the next one shows its own hints.
  const [hiddenAt, setHiddenAt] = useState<string | null>(null);
  const hidden = hiddenAt === at;

  useEffect(() => {
    let live = true;
    fetch("/muse/hints", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, id }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setData(j); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [path, id]);

  if (hidden || !data || (!data.checks.length && !data.record.length)) return null;
  const rec = data.record[0];
  const color = SEV[rec?.severity ?? data.checks[0].severity].color;
  return (
    <div className="no-print mb-4 border px-3 py-2 text-[12px] flex gap-3 items-start bg-white" style={{ borderColor: color }}>
      <div className="font-bold text-[10px] uppercase tracking-[0.12em] pt-0.5 whitespace-nowrap" style={{ color }}>Muse</div>
      <div className="flex-1 min-w-0">
        {rec ? (
          <>
            {data.record.map((r) => <div key={r.key}><b>This record:</b> {r.label}. <span className="text-[var(--muted)]">{r.advice}</span></div>)}
          </>
        ) : (
          <div>
            {data.checks.map((c, i) => (
              <span key={c.id}>{i > 0 && " · "}<b>{c.total}</b> {c.title.toLowerCase()}</span>
            ))}
            {" "}
            <button type="button" className="underline cursor-pointer" onClick={() => askMuse("brief")}>Show list</button>
          </div>
        )}
      </div>
      <button type="button" aria-label="Hide" className="text-[var(--muted)] hover:text-black cursor-pointer leading-none text-base" onClick={() => setHiddenAt(at)}>&times;</button>
    </div>
  );
}

/** Live hints for the page being worked on (fresh each time the page or record changes). */
export function MuseHints() {
  return <Hints />;
}
