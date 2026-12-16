import { db, schema } from "@/db";
import { and, asc, desc, eq, gte, inArray, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { SECTIONS, canAccess } from "@/lib/nav";
import { escLike, fmtMoney } from "@/lib/form";
import { FINISHED, ensureTaskTables, isOverdue, isTaskAdmin, statusLabel, visibleTaskIds } from "@/lib/tasks";
import { parseWithFixes, type Intent } from "@/lib/muse/parse";
import { isSlip, nameFit, nameWords } from "@/lib/muse/fuzzy";
import type { Session } from "@/lib/session-token";
import { buildBriefing, type Briefing } from "@/lib/muse/briefing";
import { checksFor, fixStats, type CheckResult, type IssueItem } from "@/lib/muse/checks";
import { taskDashboard } from "@/lib/task-dashboard";

/**
 * Muse's answers. Read-only lookups against the ERP's own tables, each behind
 * the same menu permission as the page it summarises (`canAccess`), so Muse
 * never shows a restricted user anything their menu would not. Writes are
 * never done here: a task change comes back as a card the user confirms,
 * and the confirm route re-checks everything. Vouchers are drafts only.
 */

export type MuseBlock =
  | { t: "text"; text: string }
  | { t: "brief"; b: Briefing }
  | { t: "table"; head: string[]; rows: (string | number)[][]; foot?: (string | number)[]; num?: number[] }
  | { t: "links"; links: { label: string; href: string }[] }
  | { t: "choices"; items: { label: string; ask: string }[] }
  | { t: "task_create"; title: string; date: string | null; priority: string; assignees: { id: number; name: string }[] }
  | { t: "task_update"; taskId: number; taskNo: string; title: string; status: string | null; comment: string | null }
  | { t: "draft"; vtype: "CP" | "CR"; date: string; amount: number; account: string; accountName: string; narration: string; href: string };

const ROWS = 15;
const text = (s: string): MuseBlock => ({ t: "text", text: s });
const money = (n: number) => fmtMoney(Math.abs(n)) + (n < 0 ? " Cr" : n > 0 ? " Dr" : "");
const qs = (o: Record<string, string | null | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();

const HREF = {
  ledger: "/ledger",
  yarn: "/reports/yarn/stock",
  production: "/inventory/daily-production",
  tasks: "/tasks",
  myTasks: "/my-tasks",
  vouchers: "/vouchers",
} as const;

function noAccess(what: string): MuseBlock[] {
  return [text(`You don't have access to ${what}. Ask an admin to tick it on your user.`)];
}

export const HELP: MuseBlock[] = [
  text("I'm Muse, the ERP's assistant. I read the ERP for you, but I never save or change anything without your OK. Try:"),
  {
    t: "table",
    head: ["Type", "You get"],
    rows: [
      ["balance noor", "A party's balance (Dr/Cr)"],
      ["ledger sunrise this month", "Latest ledger lines + link to the full ledger"],
      ["yarn stock 30/s", "Yarn bought, sold and left, per count"],
      ["production yesterday shed 2", "Thans, metres and rejection by day"],
      ["CR 3  ·  jv 5", "Open a voucher"],
      ["my tasks  ·  overdue", "Your tasks"],
      ["assign Ali: check loom 7 tomorrow urgent", "A new task for you to confirm (admins)"],
      ["TSK-12 done  ·  comment TSK-12 parts ordered", "Update a task (you confirm)"],
      ["pay 5000 to sunrise for freight", "A CP draft to enter yourself"],
      ["brief  ·  problems  ·  aaj ka kaam", "Today's briefing: what needs fixing, cheques due, your tasks"],
      ["scores", "Team on-time scores and how fast problems get fixed"],
      ["why 1.02.01  ·  LV 59 kya hai", "Ask about anything Muse flagged — or tap Ask next to it"],
      ["open trial balance", "Find any page"],
    ],
  },
  text("Roman Urdu works too: “noor ka baqaya”, “paidawar kal”, “mere kaam”. Small typos are fine — I say how I read them."),
];

/* ---------------- accounts ---------------- */

async function findAccounts(q: string) {
  const words = q.split(/\s+/).filter((w) => w.length > 0).slice(0, 5);
  if (!words.length) return [];
  const c = schema.chartOfAccounts;
  const conds = words.map((w) => {
    const pat = `%${escLike(w)}%`;
    return or(sql`${c.description} LIKE ${pat} ESCAPE '\\'`, sql`${c.code} LIKE ${pat} ESCAPE '\\'`, sql`${c.descShort} LIKE ${pat} ESCAPE '\\'`)!;
  });
  return db
    .select({ code: c.code, name: c.description, level: c.level })
    .from(c)
    .where(and(gte(c.level, 4), ...conds))
    .orderBy(desc(c.level), asc(c.description))
    .limit(9);
}

async function balancesOf(codes: string[], before?: string) {
  if (!codes.length) return new Map<string, number>();
  const d = schema.transDetail, m = schema.transMain;
  const rows = await db
    .select({ code: d.accCode, bal: sql<number>`coalesce(sum(${d.debit}),0) - coalesce(sum(${d.credit}),0)` })
    .from(d)
    .innerJoin(m, and(eq(d.fyCode, m.fyCode), eq(d.vtype, m.vtype), eq(d.vno, m.vno)))
    .where(and(inArray(d.accCode, codes), before ? lt(m.vdate, before) : undefined))
    .groupBy(d.accCode);
  return new Map(rows.map((r) => [r.code, Math.round(Number(r.bal) * 100) / 100]));
}

/**
 * Nothing matched the name as typed: look for close spellings ("nur" → NOOR,
 * "sunrse" → SUNRISE) and offer them as buttons, or say so.
 */
async function noAccount(party: string, redo: (code: string) => string): Promise<MuseBlock[]> {
  const c = schema.chartOfAccounts;
  const all = await db.select({ code: c.code, name: c.description }).from(c).where(gte(c.level, 4));
  const near = all
    .map((a) => ({ ...a, fit: nameFit(party, a.name ?? "") }))
    .filter((a) => a.fit > 0)
    .sort((a, b) => b.fit - a.fit || (a.name ?? "").localeCompare(b.name ?? ""))
    .slice(0, 6);
  if (!near.length) return [text(`No account matches “${party}”. Check the spelling, or type part of the name or the account code.`)];
  return [
    text(`No account is called “${party}”. Did you mean:`),
    { t: "choices", items: near.map((a) => ({ label: `${a.name} (${a.code})`, ask: redo(a.code) })) },
  ];
}

/** One account for the name typed, or a reply explaining why not. */
async function oneAccount(party: string, redo: (code: string) => string): Promise<{ code: string; name: string } | MuseBlock[]> {
  if (!party) return [text("Which party? e.g. “balance noor”.")];
  const hits = await findAccounts(party);
  if (!hits.length) return noAccount(party, redo);
  const exact = hits.filter((h) => (h.name ?? "").toLowerCase() === party.toLowerCase() || h.code === party);
  if (exact.length === 1) return { code: exact[0].code, name: exact[0].name ?? exact[0].code };
  if (hits.length === 1) return { code: hits[0].code, name: hits[0].name ?? hits[0].code };
  return [
    text(`“${party}” matches ${hits.length > 8 ? "more than 8" : hits.length} accounts — which one?`),
    { t: "choices", items: hits.slice(0, 8).map((h) => ({ label: `${h.name} (${h.code})`, ask: redo(h.code) })) },
  ];
}

async function balance(party: string): Promise<MuseBlock[]> {
  if (!party) return [text("Which party? e.g. “balance noor”.")];
  const hits = await findAccounts(party);
  if (!hits.length) return noAccount(party, (code) => `balance ${code}`);
  const bal = await balancesOf(hits.map((h) => h.code));
  const shown = hits.slice(0, 8);
  return [
    { t: "table", head: ["Account", "Code", "Balance"], num: [2], rows: shown.map((h) => [h.name ?? "", h.code, money(bal.get(h.code) ?? 0)]) },
    ...(hits.length > 8 ? [text("More accounts match — type more of the name.")] : []),
    { t: "links", links: shown.slice(0, 3).map((h) => ({ label: `Ledger: ${h.name}`, href: `${HREF.ledger}?${qs({ account: h.code })}` })) },
  ];
}

async function ledger(party: string, range: { from: string; to: string; label: string } | null): Promise<MuseBlock[]> {
  const acc = await oneAccount(party, (code) => `ledger ${code}${range ? ` ${range.from} to ${range.to}` : ""}`);
  if (Array.isArray(acc)) return acc;
  const d = schema.transDetail, m = schema.transMain;
  const where = and(eq(d.accCode, acc.code), range ? gte(m.vdate, range.from) : undefined, range ? lte(m.vdate, range.to) : undefined);
  const lines = await db
    .select({ date: m.vdate, vtype: d.vtype, vno: d.vno, narration: d.narration, dr: d.debit, cr: d.credit })
    .from(d)
    .innerJoin(m, and(eq(d.fyCode, m.fyCode), eq(d.vtype, m.vtype), eq(d.vno, m.vno)))
    .where(where)
    .orderBy(desc(m.vdate), desc(d.vno), desc(d.srno))
    .limit(ROWS);
  const closing = (await balancesOf([acc.code], range ? (await nextDay(range.to)) : undefined)).get(acc.code) ?? 0;
  const href = `${HREF.ledger}?${qs({ account: acc.code, from: range?.from, to: range?.to })}`;
  if (!lines.length) return [text(`${acc.name}: no entries${range ? ` ${range.label}` : ""}. Balance ${money(closing)}.`), { t: "links", links: [{ label: "Open ledger", href }] }];
  return [
    text(`${acc.name} (${acc.code})${range ? ` — ${range.label}` : ""}. Latest ${lines.length} entries, newest first:`),
    {
      t: "table",
      head: ["Date", "Voucher", "Narration", "Dr", "Cr"],
      num: [3, 4],
      rows: lines.map((l) => [l.date ?? "", `${l.vtype}-${l.vno}`, (l.narration ?? "").slice(0, 70), l.dr ? fmtMoney(l.dr) : "", l.cr ? fmtMoney(l.cr) : ""]),
    },
    text(`Balance${range ? ` at ${range.to}` : ""}: ${money(closing)}`),
    { t: "links", links: [{ label: "Open full ledger", href }] },
  ];
}
async function nextDay(day: string) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/* ---------------- yarn ---------------- */

async function yarnStock(count: string): Promise<MuseBlock[]> {
  const counts = await db.select({ code: schema.yarnCounts.countCode, desc: schema.yarnCounts.description }).from(schema.yarnCounts);
  const label = new Map(counts.map((c) => [c.code, c.desc ?? ""]));
  const want = count
    ? counts.filter((c) => c.code === count || (c.desc ?? "").toLowerCase().includes(count.toLowerCase())).map((c) => c.code)
    : null;
  if (want && !want.length) return [text(`No yarn count matches “${count}”.`)];
  const P = schema.extYarnPurVoucherLine, S = schema.extYarnSalVoucherLine;
  const bags = (t: typeof P | typeof S) => sql<number>`coalesce(sum(coalesce(nullif(${t.bag}, 0), ${t.qty}, 0)), 0)`;
  const [pur, sal] = await Promise.all([
    db.select({ count: P.count, bags: bags(P), lbs: sql<number>`coalesce(sum(${P.lbs}),0)` }).from(P).where(want ? inArray(P.count, want) : undefined).groupBy(P.count),
    db.select({ count: S.count, bags: bags(S), lbs: sql<number>`coalesce(sum(${S.lbs}),0)` }).from(S).where(want ? inArray(S.count, want) : undefined).groupBy(S.count),
  ]);
  const rows = new Map<string, { pb: number; pl: number; sb: number; sl: number }>();
  const at = (c: string) => rows.get(c) ?? rows.set(c, { pb: 0, pl: 0, sb: 0, sl: 0 }).get(c)!;
  for (const r of pur) if (r.count) Object.assign(at(r.count), { pb: Number(r.bags), pl: Number(r.lbs) });
  for (const r of sal) if (r.count) Object.assign(at(r.count), { sb: Number(r.bags), sl: Number(r.lbs) });
  const list = Array.from(rows.entries()).sort((a, b) => (b[1].pl - b[1].sl) - (a[1].pl - a[1].sl));
  if (!list.length) return [text("No yarn purchases or sales recorded" + (count ? ` for “${count}”.` : "."))];
  const f = (n: number) => fmtMoney(n).replace(/\.00$/, "");
  const tot = list.reduce((t, [, r]) => ({ b: t.b + r.pb - r.sb, l: t.l + r.pl - r.sl }), { b: 0, l: 0 });
  return [
    {
      t: "table",
      head: ["Count", "Bought lbs", "Sold lbs", "Balance bags", "Balance lbs"],
      num: [1, 2, 3, 4],
      rows: list.slice(0, ROWS).map(([c, r]) => [`${c} — ${label.get(c) ?? ""}`, f(r.pl), f(r.sl), f(r.pb - r.sb), f(r.pl - r.sl)]),
      foot: list.length > 1 ? ["Total", "", "", f(tot.b), f(tot.l)] : undefined,
    },
    { t: "links", links: [{ label: "Open Yarn Stock (Count)", href: `${HREF.yarn}?${qs({ count: want?.length === 1 ? want[0] : null })}` }] },
  ];
}

/* ---------------- production ---------------- */

async function production(range: { from: string; to: string; label: string }, shed: string | null): Promise<MuseBlock[]> {
  const H = schema.intDailyProduction, L = schema.intDailyProductionSet;
  const rows = await db
    .select({
      date: H.vDate,
      thans: sql<number>`sum(case when coalesce(${L.totalCount},0) > 0 then 1 else 0 end)`,
      mtr: sql<number>`coalesce(sum(${L.totalCount}),0)`,
      rej: sql<number>`coalesce(sum(${L.rejCount}),0)`,
    })
    .from(H)
    .innerJoin(L, eq(L.productionId, H.id))
    .where(and(gte(H.vDate, range.from), lte(H.vDate, range.to), shed ? eq(H.shedNo, shed) : undefined))
    .groupBy(H.vDate)
    .orderBy(desc(H.vDate));
  const what = `Production ${range.label}${shed ? `, shed ${shed}` : ""}`;
  if (!rows.length) return [text(`${what}: nothing entered.`), { t: "links", links: [{ label: "Daily Production Entries", href: HREF.production }] }];
  const t = rows.reduce((a, r) => ({ th: a.th + Number(r.thans), m: a.m + Number(r.mtr), r: a.r + Number(r.rej) }), { th: 0, m: 0, r: 0 });
  return [
    text(`${what}: ${t.th} thans, ${fmtMoney(t.m)} m${t.r ? `, ${fmtMoney(t.r)} m rejected` : ""}.`),
    {
      t: "table",
      head: ["Date", "Thans", "Metres", "Rejected"],
      num: [1, 2, 3],
      rows: rows.slice(0, ROWS).map((r) => [r.date ?? "", Number(r.thans), fmtMoney(Number(r.mtr)), Number(r.rej) ? fmtMoney(Number(r.rej)) : ""]),
      foot: rows.length > 1 ? ["Total", t.th, fmtMoney(t.m), t.r ? fmtMoney(t.r) : ""] : undefined,
    },
    ...(rows.length > ROWS ? [text(`Showing the latest ${ROWS} days.`)] : []),
    { t: "links", links: [{ label: "Daily Production Entries", href: HREF.production }, { label: "Daily Folding Stock", href: "/reports/weaving/folding-stock" }] },
  ];
}

/* ---------------- tasks ---------------- */

async function tasks(s: Session, scope: "mine" | "open" | "overdue", today: string): Promise<MuseBlock[]> {
  await ensureTaskTables();
  const T = schema.tasks;
  let ids: number[] | null = null;
  if (scope === "mine") {
    ids = (await db.select({ id: schema.taskUsers.taskId }).from(schema.taskUsers).where(and(eq(schema.taskUsers.userId, s.userId), eq(schema.taskUsers.role, "ASSIGNEE")))).map((r) => r.id);
  } else if (!isTaskAdmin(s.roleName)) {
    ids = Array.from(await visibleTaskIds(s.userId));
  }
  if (ids && !ids.length) return [text(scope === "mine" ? "Nothing is assigned to you." : "You have no tasks.")];
  const rows = await db
    .select({ id: T.id, no: T.taskNo, title: T.title, status: T.status, date: T.startDate, priority: T.priority })
    .from(T)
    .where(and(notInArray(T.status, FINISHED), ids ? inArray(T.id, ids) : undefined))
    .orderBy(asc(sql`coalesce(${T.startDate}, '9999')`), asc(T.id))
    .limit(200);
  const list = scope === "overdue" ? rows.filter((r) => isOverdue({ status: r.status, startDate: r.date }, today)) : rows;
  const name = scope === "mine" ? "Open tasks assigned to you" : scope === "overdue" ? "Overdue tasks" : "Open tasks";
  if (!list.length) return [text(`${name}: none. 👍`)];
  return [
    text(`${name}: ${list.length}${list.length > ROWS ? ` (first ${ROWS})` : ""}`),
    {
      t: "table",
      head: ["Task", "Title", "Date", "Status"],
      rows: list.slice(0, ROWS).map((r) => [r.no, r.title.slice(0, 60), r.date ?? "", `${statusLabel(r.status)}${r.priority === "URGENT" ? " · URGENT" : ""}`]),
    },
    { t: "links", links: list.slice(0, 3).map((r) => ({ label: r.no, href: `/tasks/${r.id}` })).concat([{ label: "All tasks", href: scope === "mine" ? HREF.myTasks : HREF.tasks }]) },
  ];
}

async function taskCreate(s: Session, i: Extract<Intent, { kind: "task_create" }>): Promise<MuseBlock[]> {
  if (!isTaskAdmin(s.roleName)) return [text("Only an admin can assign tasks.")];
  const users = (await db.select({ id: schema.users.id, name: schema.users.fullName, login: schema.users.login, status: schema.users.status, role: schema.users.roleName }).from(schema.users))
    .filter((u) => u.status === "A" && u.role !== "superadmin");
  const picked: { id: number; name: string }[] = [];
  for (const n of i.names) {
    const q = n.toLowerCase();
    const hits = users.filter((u) => u.login.toLowerCase() === q || u.name.toLowerCase() === q);
    const loose = hits.length ? hits : users.filter((u) => u.name.toLowerCase().split(/\s+/).includes(q) || u.name.toLowerCase().includes(q));
    if (loose.length !== 1) {
      // Not found as typed: offer close spellings ("abas" → Abbas) as ready-made retries.
      const near = loose.length ? loose : users.filter((u) => nameFit(n, u.name) > 0 || isSlip(q, u.login.toLowerCase()));
      if (near.length && near.length <= 6) {
        const retry = (name: string) =>
          `assign ${i.names.map((x) => (x === n ? name : x)).join(", ")}: ${i.title}${i.date ? ` ${i.date}` : ""}${i.priority === "NORMAL" ? "" : ` ${i.priority.toLowerCase()}`}`;
        return [
          text(loose.length ? `“${n}” could be more than one person — which one?` : `No user called “${n}”. Did you mean:`),
          { t: "choices", items: near.map((u) => ({ label: u.name, ask: retry(u.name) })) },
        ];
      }
      const who = users.map((u) => u.name).slice(0, 20).join(", ");
      return [text(loose.length ? `“${n}” matches too many people. Type the full name.` : `No user called “${n}”. Users: ${who}.`)];
    }
    if (!picked.some((p) => p.id === loose[0].id)) picked.push({ id: loose[0].id, name: loose[0].name });
  }
  return [{ t: "task_create", title: i.title, date: i.date, priority: i.priority, assignees: picked }];
}

async function taskUpdate(s: Session, i: Extract<Intent, { kind: "task_update" }>): Promise<MuseBlock[]> {
  await ensureTaskTables();
  const [t] = await db.select({ id: schema.tasks.id, no: schema.tasks.taskNo, title: schema.tasks.title, status: schema.tasks.status }).from(schema.tasks).where(eq(schema.tasks.taskNo, i.taskNo));
  if (!t || (!isTaskAdmin(s.roleName) && !(await visibleTaskIds(s.userId)).has(t.id))) return [text(`No task ${i.taskNo} that you can see.`)];
  if (!i.status && !i.comment) {
    return [
      text(`${t.no} — ${t.title} (${statusLabel(t.status)}). Say “${t.no} done”, “${t.no} start”, or “comment ${t.no} …”.`),
      { t: "links", links: [{ label: `Open ${t.no}`, href: `/tasks/${t.id}` }] },
    ];
  }
  if (i.status && i.status === t.status) return [text(`${t.no} is already ${statusLabel(t.status)}.`)];
  return [{ t: "task_update", taskId: t.id, taskNo: t.no, title: t.title, status: i.status, comment: i.comment }];
}

/* ---------------- vouchers ---------------- */

const FINANCE_PAGES: Record<string, string> = { CR: "/finance/cr", CP: "/finance/cp", BR: "/finance/br", BP: "/finance/bp", JV: "/finance/jv" };

async function voucher(s: Session, vtype: string, vno: number): Promise<MuseBlock[]> {
  const page = FINANCE_PAGES[vtype] ?? HREF.vouchers;
  if (!canAccess(s, page)) return noAccess(`${vtype} vouchers`);
  const m = schema.transMain, d = schema.transDetail;
  const heads = await db.select().from(m).where(and(eq(m.vtype, vtype), eq(m.vno, vno))).orderBy(desc(m.fyCode)).limit(3);
  if (!heads.length) return [text(`No ${vtype}-${vno} in the ledger.`)];
  const h = heads[0];
  const lines = await db
    .select({ acc: d.accCode, narration: d.narration, dr: d.debit, cr: d.credit, name: schema.chartOfAccounts.description })
    .from(d)
    .leftJoin(schema.chartOfAccounts, eq(schema.chartOfAccounts.code, d.accCode))
    .where(and(eq(d.fyCode, h.fyCode), eq(d.vtype, vtype), eq(d.vno, vno)))
    .orderBy(asc(d.srno))
    .limit(30);
  const dr = lines.reduce((a, l) => a + (l.dr ?? 0), 0);
  const href = FINANCE_PAGES[vtype] ? `${page}?${qs({ id: String(h.id), fy: vtype === "JV" ? h.fyCode : null })}` : `${HREF.vouchers}?${qs({ type: vtype })}`;
  return [
    text(`${vtype}-${vno} · ${h.vdate ?? ""} · FY ${h.fyCode}${heads.length > 1 ? ` (also in ${heads.length - 1} other year${heads.length > 2 ? "s" : ""})` : ""}${h.narration ? ` — ${h.narration}` : ""}`),
    {
      t: "table",
      head: ["Account", "Narration", "Dr", "Cr"],
      num: [2, 3],
      rows: lines.map((l) => [l.name ?? l.acc, (l.narration ?? "").slice(0, 60), l.dr ? fmtMoney(l.dr) : "", l.cr ? fmtMoney(l.cr) : ""]),
      foot: ["Total", "", fmtMoney(dr), fmtMoney(lines.reduce((a, l) => a + (l.cr ?? 0), 0))],
    },
    { t: "links", links: [{ label: `Open ${vtype}-${vno}`, href }] },
  ];
}

async function draft(s: Session, i: Extract<Intent, { kind: "draft" }>, today: string): Promise<MuseBlock[]> {
  const href = FINANCE_PAGES[i.vtype];
  if (!canAccess(s, href)) return noAccess(i.vtype === "CP" ? "Cash Payment vouchers" : "Cash Receipt vouchers");
  const acc = await oneAccount(i.party, (code) => `${i.vtype === "CP" ? "pay" : "received"} ${i.amount} ${i.vtype === "CP" ? "to" : "from"} ${code}${i.narration ? ` for ${i.narration}` : ""}`);
  if (Array.isArray(acc)) return acc;
  return [{ t: "draft", vtype: i.vtype, date: today, amount: i.amount, account: acc.code, accountName: acc.name, narration: i.narration, href: `${href}?adding=1` }];
}

/* ---------------- menu search ---------------- */

type Item = { href: string; label: string; key: string };
const ITEMS: Item[] = SECTIONS.flatMap((sec) => [
  ...((sec as { items?: Item[] }).items ?? []),
  ...((sec as { subsections?: { items: Item[] }[] }).subsections ?? []).flatMap((sub) => sub.items),
]);

/** Menu pages the user may open, best match first. `every`: each typed word must fit the page name. */
export function searchMenu(s: Session, q: string, every = false): Item[] {
  const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return [];
  return ITEMS.filter((it) => canAccess(s, it.href.split("?")[0]))
    .map((it) => {
      const l = it.label.toLowerCase();
      const lw = nameWords(l);
      const fits = words.map((w) => (lw.includes(w) ? 3 : l.includes(w) ? 1 : lw.some((x) => isSlip(w, x)) ? 2 : 0));
      return { it, score: every && fits.includes(0) ? 0 : fits.reduce((a: number, b) => a + b, 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.it.label.length - b.it.label.length)
    .slice(0, 6)
    .map((x) => x.it);
}

/* ---------------- manager: scores ---------------- */

async function scores(s: Session, today: string): Promise<MuseBlock[]> {
  const out: MuseBlock[] = [];
  if (canAccess(s, HREF.tasks) || canAccess(s, HREF.myTasks)) {
    const d = await taskDashboard(s.userId, isTaskAdmin(s.roleName));
    const team = d.team.filter((m) => m.total > 0).sort((a, b) => (b.onTimePct ?? -1) - (a.onTimePct ?? -1));
    if (team.length) {
      out.push(text(isTaskAdmin(s.roleName) ? "Team task scores (tasks due in the last 30 days and the next week):" : "Your task score (last 30 days and the next week):"));
      out.push({
        t: "table",
        head: ["Person", "Tasks", "On time", "Late", "Overdue", "On-time %"],
        rows: team.map((m) => [m.name, m.total, m.onTime, m.late, m.overdue, m.onTimePct == null ? "—" : `${m.onTimePct}%`]),
        num: [1, 2, 3, 4, 5],
      });
    }
  }
  const groups = await checksFor(s, today);
  const areas = await Promise.all(groups.map(async (g) => ({ g, st: await fixStats([g.id], today) })));
  const all = await fixStats(groups.map((g) => g.id), today);
  if (areas.length) {
    out.push(text(`Problems in your areas: ${all.open} open, ${all.fixed7} fixed in the last 7 days${all.avgFixDays != null ? `, ${all.avgFixDays} days on average to fix` : ""}.`));
    out.push({
      t: "table",
      head: ["Area", "Open", "Oldest (days)", "Fixed 7d"],
      rows: areas.map(({ g, st }) => [g.title, g.items.length, st.oldestDays, st.fixed7]),
      num: [1, 2, 3],
    });
  }
  if (!out.length) out.push(text("Nothing to score yet: no tasks due and no open problems in your areas."));
  return out;
}

/* ---------------- asking about a flagged problem ---------------- */

const SEV_LABEL = { high: "Fix now", medium: "Check", low: "Tidy up" } as const;
const flat = (s: string) => s.toLowerCase().replace(/[·—–,#()"“”']/g, " ").replace(/\s+/g, " ").trim();
const ASK_FILLER = /\b(?:this|that|the|is|a|an|ye|yeh|wo|woh|kya|hai|he|about|problem|issue|item|masla|ka|ki|ke)\b/g;
const isCode = (q: string) => /^\d{1,2}(?:\.\d{1,5}){1,5}$/.test(q);

async function explain(s: Session, q: string, today: string): Promise<MuseBlock[]> {
  const nq = flat(q.replace(ASK_FILLER, " "));
  if (!nq) return [text("Which one? e.g. “why 1.02.01” — or tap Ask next to an item in the briefing.")];
  const checks = await checksFor(s, today);
  const words = nq.split(" ");
  const hits: { c: CheckResult; it: IssueItem; score: number }[] = [];
  for (const c of checks) for (const it of c.items) {
    const label = flat(it.label);
    const score = it.key.toLowerCase() === nq || flat(it.label.split(" — ")[0]) === nq || label === nq ? 3
      : label.startsWith(nq) ? 2
      : words.every((w) => label.includes(w)) ? 1 : 0;
    if (score) hits.push({ c, it, score });
  }
  const best = Math.max(0, ...hits.map((h) => h.score));
  const top = hits.filter((h) => h.score === best);
  if (top.length === 1) return explainItem(s, top[0].c, top[0].it);
  if (top.length > 1) {
    return [
      text(`“${q}” matches ${top.length} flagged items — which one?`),
      { t: "choices", items: top.slice(0, 8).map((h) => ({ label: `${h.it.label} (${SEV_LABEL[h.c.severity]})`, ask: `why ${h.it.label}` })) },
    ];
  }
  const group = checks.find((c) => c.id === nq.replace(/ /g, "_") || words.every((w) => flat(c.title).includes(w)));
  if (group) return explainGroup(group);
  if (isCode(nq)) return canAccess(s, HREF.ledger) ? codeEntries(nq) : noAccess("the General Ledger");
  // Not a flagged item: "what is balance noor" is still a normal question.
  const inner = parseWithFixes(q, today).intent;
  if (inner.kind !== "open" && inner.kind !== "help" && inner.kind !== "explain") return reply(s, inner, q, today);
  return [text(`Nothing on today's list matches “${q}”. Type “brief” to see the list, then tap Ask next to an item.`)];
}

function explainGroup(c: CheckResult): MuseBlock[] {
  return [
    text(`${SEV_LABEL[c.severity]} · ${c.title} — ${c.items.length} open.`),
    text(`What to do: ${c.advice}`),
    {
      t: "table",
      head: ["Item", "Open"],
      rows: c.items.slice(0, 30).map((it) => [it.label, it.days == null ? "" : it.days === 0 ? "today" : `${it.days}d`]),
    },
    ...(c.items.length > 30 ? [text(`…and ${c.items.length - 30} more on the page.`)] : []),
    { t: "choices", items: c.items.slice(0, 4).map((it) => ({ label: `Why: ${it.label.split(" — ")[0]}`, ask: `why ${it.label}` })) },
    { t: "links", links: [{ label: "Open the page", href: c.page }] },
  ];
}

async function explainItem(s: Session, c: CheckResult, it: IssueItem): Promise<MuseBlock[]> {
  const since = it.days == null ? "" : it.days === 0 ? " First noticed today." : ` Open for ${it.days} day${it.days > 1 ? "s" : ""}.`;
  return [
    text(`${SEV_LABEL[c.severity]} · ${c.title}`),
    text(`${it.label}.${since}`),
    text(`What to do: ${c.advice}`),
    ...(await detail(s, c.id, it.key)),
    { t: "links", links: [{ label: "Open it", href: it.href }, ...(it.href.split("?")[0] !== c.page ? [{ label: "Open the page", href: c.page }] : [])] },
  ];
}

/** The records behind a flagged item, where Muse can show them. */
async function detail(s: Session, checkId: string, key: string): Promise<MuseBlock[]> {
  const ledgerOk = canAccess(s, HREF.ledger);
  if (checkId === "coa_missing") return ledgerOk ? codeEntries(key) : [];
  if (checkId === "gl_unbalanced") {
    const [, vtype, vno] = key.split("|");
    return voucher(s, vtype, Number(vno));
  }
  if (checkId.startsWith("accrual_")) return ledgerOk ? ledger(key, null) : [];
  return [];
}

/** Entries posted to a code — works even when the code is missing from the chart. */
async function codeEntries(code: string): Promise<MuseBlock[]> {
  const d = schema.transDetail, m = schema.transMain, c = schema.chartOfAccounts;
  const [acc] = await db.select({ name: c.description }).from(c).where(eq(c.code, code)).limit(1);
  const lines = await db
    .select({ date: m.vdate, vtype: d.vtype, vno: d.vno, fy: d.fyCode, narration: d.narration, dr: d.debit, cr: d.credit })
    .from(d)
    .innerJoin(m, and(eq(d.fyCode, m.fyCode), eq(d.vtype, m.vtype), eq(d.vno, m.vno)))
    .where(eq(d.accCode, code))
    .orderBy(desc(m.vdate), desc(d.vno));
  if (!lines.length) return [text(`Nothing is posted to ${code}${acc ? ` (${acc.name})` : ""}.`)];
  const out: MuseBlock[] = [];
  if (!acc) {
    // The nearest head that does exist, so the user knows where it belongs.
    const segs = code.split(".");
    let parent: { code: string; name: string | null } | undefined;
    for (let k = segs.length - 1; k > 0 && !parent; k--) {
      [parent] = await db.select({ code: c.code, name: c.description }).from(c).where(eq(c.code, segs.slice(0, k).join("."))).limit(1);
    }
    const types = [...new Set(lines.map((l) => l.vtype))];
    out.push(text(
      `${code} is not in the Chart of Accounts, but ${lines.length} ledger line${lines.length > 1 ? "s are" : " is"} posted to it (${types.join(", ")}${types.includes("OPN") ? " — opening balances" : ""}).` +
      (parent ? ` It would sit under ${parent.code} ${parent.name ?? ""}.` : " No parent head exists either.") +
      " Add the code to the chart (Define → Chart of Accounts) or move these lines to the right account.",
    ));
  }
  const bal = lines.reduce((a, l) => a + (l.dr ?? 0) - (l.cr ?? 0), 0);
  out.push(
    {
      t: "table",
      head: ["Date", "Voucher", "Narration", "Dr", "Cr"],
      num: [3, 4],
      rows: lines.slice(0, ROWS).map((l) => [l.date ?? "", `${l.vtype}-${l.vno} (${l.fy})`, (l.narration ?? "").slice(0, 70), l.dr ? fmtMoney(l.dr) : "", l.cr ? fmtMoney(l.cr) : ""]),
    },
    text(`${lines.length > ROWS ? `Newest ${ROWS} of ${lines.length} lines. ` : ""}Balance: ${money(Math.round(bal * 100) / 100)}`),
  );
  return out;
}

/* ---------------- entry ---------------- */

export async function answer(s: Session, input: string, today: string): Promise<MuseBlock[]> {
  const { intent, fixes, asTyped } = parseWithFixes(input, today);
  const blocks = await reply(s, intent, input, today);
  // The corrected command found nothing, but a page fits every word typed: "trial blance" is the Trial Balance page.
  if (asTyped && ["balance", "ledger", "draft"].includes(intent.kind) && !blocks.some((b) => b.t !== "text" && b.t !== "choices")) {
    const pages = searchMenu(s, asTyped.query, true);
    if (pages.length) return [text(pages.length === 1 ? "Here it is:" : "Did you mean:"), { t: "links", links: pages.map((h) => ({ label: h.label, href: h.href })) }];
  }
  // Say how a typo was read, so a wrong guess is easy to spot.
  if (!fixes.length || intent.kind === "help") return blocks;
  return [text(`Reading ${fixes.map(([a, b]) => `“${a}” as “${b}”`).join(", ")}.`), ...blocks];
}

async function reply(s: Session, i: Intent, input: string, today: string): Promise<MuseBlock[]> {
  switch (i.kind) {
    case "help":
      return HELP;
    case "brief":
      return [{ t: "brief", b: await buildBriefing(s, today) }];
    case "scores":
      return scores(s, today);
    case "explain":
      return explain(s, i.q, today);
    case "balance":
      return canAccess(s, HREF.ledger) ? balance(i.party) : noAccess("the General Ledger");
    case "ledger":
      return canAccess(s, HREF.ledger) ? ledger(i.party, i.range) : noAccess("the General Ledger");
    case "yarn_stock":
      return canAccess(s, HREF.yarn) ? yarnStock(i.count) : noAccess("the yarn stock report");
    case "production":
      return canAccess(s, HREF.production) ? production(i.range, i.shed) : noAccess("daily production");
    case "tasks":
    case "task_update":
    case "task_create": {
      if (!canAccess(s, HREF.tasks) && !canAccess(s, HREF.myTasks)) return noAccess("tasks");
      if (i.kind === "tasks") return tasks(s, i.scope, today);
      return i.kind === "task_create" ? taskCreate(s, i) : taskUpdate(s, i);
    }
    case "voucher":
      return voucher(s, i.vtype, i.vno);
    case "draft":
      return draft(s, i, today);
    case "open": {
      const hits = searchMenu(s, i.query);
      if (hits.length) return [text(hits.length === 1 ? "Here it is:" : "Did you mean:"), { t: "links", links: hits.map((h) => ({ label: h.label, href: h.href })) }];
      // Just a name ("noor"): show that party's balance, if the user may see the ledger.
      if (canAccess(s, HREF.ledger) && (await findAccounts(i.query)).length) return balance(i.query);
      return [text(`I didn't understand “${input.slice(0, 80)}”. Type “help” to see what I can do.`)];
    }
  }
}
