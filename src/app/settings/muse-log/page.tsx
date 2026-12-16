import { Shell } from "@/components/shell";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { ensureMuseLog } from "@/lib/muse/log";
import { addDays } from "@/lib/muse/parse";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

type Row = { id: number; at: string; login: string | null; user_name: string | null; kind: string; text: string | null; intent: string | null; reply: string | null; ok: number; ms: number | null; path: string | null };

const KIND: Record<string, string> = { ask: "Message", task: "Task confirmed", briefing_shown: "Briefing opened itself", push: "Morning push" };
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
/** Karachi day `d` as a UTC ISO lower bound (log timestamps are UTC). */
const startOf = (d: string) => new Date(`${d}T00:00:00+05:00`).toISOString();

export default async function MuseLogPage({ searchParams }: { searchParams: Promise<{ q?: string; kind?: string; from?: string; to?: string; miss?: string }> }) {
  await requireAdmin("/");
  await ensureMuseLog();
  const p = await searchParams;
  const day = today();
  const iso = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const from = iso(p.from) ?? addDays(day, -6);
  const to = iso(p.to) ?? day;
  const q = (p.q ?? "").trim().slice(0, 100);
  const kind = p.kind && KIND[p.kind] ? p.kind : "";
  const miss = p.miss === "1";
  const lo = startOf(from), hi = startOf(addDays(to, 1));

  const [stats] = await db.all<{ today: number; d7: number; d30: number; users7: number; miss7: number; brief7: number; task7: number; ms: number | null }>(sql`
    SELECT
      sum(CASE WHEN kind='ask' AND at >= ${startOf(day)} THEN 1 ELSE 0 END) today,
      sum(CASE WHEN kind='ask' AND at >= ${startOf(addDays(day, -6))} THEN 1 ELSE 0 END) d7,
      sum(CASE WHEN kind='ask' THEN 1 ELSE 0 END) d30,
      count(DISTINCT CASE WHEN kind IN ('ask','task') AND at >= ${startOf(addDays(day, -6))} THEN user_id END) users7,
      sum(CASE WHEN kind='ask' AND ok=0 AND at >= ${startOf(addDays(day, -6))} THEN 1 ELSE 0 END) miss7,
      sum(CASE WHEN kind='briefing_shown' AND at >= ${startOf(addDays(day, -6))} THEN 1 ELSE 0 END) brief7,
      sum(CASE WHEN kind='task' AND ok=1 AND at >= ${startOf(addDays(day, -6))} THEN 1 ELSE 0 END) task7,
      avg(CASE WHEN kind='ask' AND at >= ${startOf(addDays(day, -6))} THEN ms END) ms
    FROM muse_log WHERE at >= ${startOf(addDays(day, -29))}`);

  const people = await db.all<{ name: string; login: string; asks: number; tasks: number; briefs: number; misses: number; last: string }>(sql`
    SELECT coalesce(user_name, login, '—') name, coalesce(login,'') login,
      sum(CASE WHEN kind='ask' THEN 1 ELSE 0 END) asks, sum(CASE WHEN kind='task' AND ok=1 THEN 1 ELSE 0 END) tasks,
      sum(CASE WHEN kind='briefing_shown' THEN 1 ELSE 0 END) briefs, sum(CASE WHEN kind='ask' AND ok=0 THEN 1 ELSE 0 END) misses, max(at) last
    FROM muse_log WHERE at >= ${lo} AND at < ${hi} AND kind <> 'push' GROUP BY user_id ORDER BY asks DESC, last DESC`);

  const intents = await db.all<{ intent: string; n: number }>(sql`
    SELECT CASE WHEN instr(intent,' ') > 0 THEN substr(intent, 1, instr(intent,' ') - 1) ELSE intent END intent, count(*) n
    FROM muse_log WHERE kind='ask' AND at >= ${lo} AND at < ${hi} GROUP BY 1 ORDER BY n DESC`);

  const rows = await db.all<Row>(sql`
    SELECT id, at, login, user_name, kind, text, intent, reply, ok, ms, path FROM muse_log
    WHERE at >= ${lo} AND at < ${hi}
      AND (${kind} = '' OR kind = ${kind})
      AND (${miss ? 1 : 0} = 0 OR (kind = 'ask' AND ok = 0))
      AND (${q} = '' OR instr(lower(coalesce(text,'')), lower(${q})) > 0 OR instr(lower(coalesce(user_name,'')), lower(${q})) > 0
        OR instr(lower(coalesce(login,'')), lower(${q})) > 0 OR instr(lower(coalesce(reply,'')), lower(${q})) > 0)
    ORDER BY id DESC LIMIT 300`);

  const tile = (v: number | string, label: string) => (
    <div className="bg-white p-4"><div className="stat-value">{v}</div><div className="stat-label">{label}</div></div>
  );
  const n = (v: unknown) => Number(v ?? 0);

  return (
    <Shell active="muse-log">
      <h1 className="page-title mb-2">Muse Log</h1>
      <p className="text-[13px] text-[var(--muted)] mb-4">
        Everything people asked Muse, how it read each message and what it answered, tasks confirmed through it, briefings it opened by itself and morning pushes.
        “Not understood” rows show what people expect Muse to know.
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-black border-2 border-black mb-6">
        {tile(n(stats?.today), "Messages today")}
        {tile(n(stats?.d7), "Messages · 7 days")}
        {tile(n(stats?.d30), "Messages · 30 days")}
        {tile(n(stats?.users7), "People using it · 7d")}
        {tile(n(stats?.brief7), "Briefings opened · 7d")}
        {tile(n(stats?.task7), "Tasks via Muse · 7d")}
        {tile(n(stats?.miss7), "Not understood · 7d")}
        {tile(stats?.ms == null ? "—" : `${Math.round(n(stats.ms))} ms`, "Avg reply time · 7d")}
      </div>

      <form className="flex flex-wrap gap-2 mb-5 items-end">
        <label className="text-[11px]">From<input type="date" name="from" defaultValue={from} className="input-box block" /></label>
        <label className="text-[11px]">To<input type="date" name="to" defaultValue={to} className="input-box block" /></label>
        <label className="text-[11px]">Type
          <select name="kind" defaultValue={kind} className="input-box block">
            <option value="">All</option>
            {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="text-[11px] flex-1 min-w-[180px]">Find<input name="q" defaultValue={q} placeholder="User, message or reply" className="input-box block w-full" /></label>
        <label className="text-[12px] flex items-center gap-1 pb-2"><input type="checkbox" name="miss" value="1" defaultChecked={miss} /> Not understood only</label>
        <button className="btn">Show</button>
      </form>

      <div className="grid lg:grid-cols-[2fr_1fr] gap-6 mb-6">
        <div>
          <div className="label mb-1">Who uses it ({from} to {to})</div>
          <table className="w-full text-[12px]">
            <thead><tr><th>User</th><th className="text-right">Messages</th><th className="text-right">Tasks</th><th className="text-right">Briefings</th><th className="text-right">Not understood</th><th>Last used</th></tr></thead>
            <tbody>
              {people.map((u) => (
                <tr key={u.login + u.name}><td>{u.name} <span className="text-[var(--muted)]">{u.login}</span></td><td className="text-right mono">{n(u.asks)}</td><td className="text-right mono">{n(u.tasks)}</td><td className="text-right mono">{n(u.briefs)}</td><td className="text-right mono">{n(u.misses)}</td><td>{when(u.last)}</td></tr>
              ))}
              {!people.length && <tr><td colSpan={6} className="text-[var(--muted)]">Nobody used Muse in this period.</td></tr>}
            </tbody>
          </table>
        </div>
        <div>
          <div className="label mb-1">What people ask for</div>
          <table className="w-full text-[12px]">
            <thead><tr><th>Kind</th><th className="text-right">Messages</th></tr></thead>
            <tbody>
              {intents.map((i) => <tr key={i.intent}><td>{i.intent === "open" ? "page search / not understood" : i.intent}</td><td className="text-right mono">{n(i.n)}</td></tr>)}
              {!intents.length && <tr><td colSpan={2} className="text-[var(--muted)]">—</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="label mb-1">Messages and replies (latest {rows.length}{rows.length === 300 ? ", narrow the filter for older" : ""})</div>
      <div className="space-y-1.5">
        {rows.map((r) => (
          <details key={r.id} className="border px-3 py-2" style={{ borderColor: r.ok ? "var(--border)" : "#b91c1c" }}>
            <summary className="cursor-pointer text-[12.5px] flex flex-wrap gap-x-3">
              <span className="mono text-[var(--muted)]">{when(r.at)}</span>
              <span className="font-semibold">{r.user_name ?? r.login ?? "—"}</span>
              <span className="text-[var(--muted)]">{KIND[r.kind] ?? r.kind}</span>
              {r.text && <span>“{r.text}”</span>}
              {!r.ok && <span className="text-[#b91c1c] font-semibold">{r.kind === "ask" ? "not understood" : "failed"}</span>}
            </summary>
            <table className="text-[12px] mt-2">
              <tbody>
                {r.intent && <tr><td className="pr-3 text-[var(--muted)] align-top">Read as</td><td className="mono">{r.intent}</td></tr>}
                <tr><td className="pr-3 text-[var(--muted)] align-top">Reply</td><td className="whitespace-pre-wrap">{r.reply || "—"}</td></tr>
                {r.ms != null && <tr><td className="pr-3 text-[var(--muted)]">Time</td><td className="mono">{r.ms} ms</td></tr>}
                {r.path && <tr><td className="pr-3 text-[var(--muted)]">On page</td><td className="mono">{r.path}</td></tr>}
              </tbody>
            </table>
          </details>
        ))}
        {!rows.length && <p className="text-[13px] text-[var(--muted)]">Nothing logged for this filter.</p>}
      </div>
    </Shell>
  );
}
