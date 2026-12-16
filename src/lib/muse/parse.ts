/**
 * Muse reads a typed line and turns it into one command. No AI and no outside
 * service: keywords (English + Roman Urdu), a date range and a few patterns.
 * Pure — no database — so every phrase it understands is covered by
 * tests/muse-parse.test.mts. A line it cannot place falls back to a menu search.
 * Typos: slips in date words are always fixed; slips in command words are only
 * tried when the line made no sense as typed, so a correct line never changes.
 */

import { fixCommandWords, fixDateWords, type Fix } from "@/lib/muse/fuzzy";

export type Range = { from: string; to: string; label: string };

export type Intent =
  | { kind: "help" }
  | { kind: "brief" }
  | { kind: "scores" }
  | { kind: "explain"; q: string }
  | { kind: "balance"; party: string }
  | { kind: "ledger"; party: string; range: Range | null }
  | { kind: "yarn_stock"; count: string }
  | { kind: "production"; range: Range; shed: string | null }
  | { kind: "tasks"; scope: "mine" | "open" | "overdue" }
  | { kind: "task_create"; names: string[]; title: string; date: string | null; priority: "URGENT" | "HIGH" | "NORMAL" }
  | { kind: "task_update"; taskNo: string; status: "OPEN" | "IN_PROGRESS" | "BLOCKED" | "DONE" | "CLOSED" | null; comment: string | null }
  | { kind: "voucher"; vtype: string; vno: number }
  | { kind: "draft"; vtype: "CP" | "CR"; amount: number; party: string; narration: string }
  | { kind: "open"; query: string };

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function monthRange(day: string, back: number): Range {
  const [y, m] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 - back, 1));
  const last = new Date(Date.UTC(y, m - back, 0));
  const label = first.toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  return { from: first.toISOString().slice(0, 10), to: back === 0 ? day : last.toISOString().slice(0, 10), label };
}

/** A typed date: 2026-10-05, 5-10-2026, 5/10/2026 or 5/10 (this year). */
function parseDate(s: string, today: string): string | null {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/.exec(s);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +today.slice(0, 4);
    return valid(y, +m[2], +m[1]);
  }
  return null;
}
function valid(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const out = iso(y, m, d);
  return new Date(`${out}T00:00:00Z`).toISOString().slice(0, 10) === out ? out : null;
}

const DATE = String.raw`\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?`;

/**
 * Pulls a date range out of the text. `kal` means yesterday when looking back
 * (production, ledger) and tomorrow for a task — the caller says which.
 */
export function extractRange(text: string, today: string, kal: "past" | "future" = "past"): { range: Range | null; rest: string } {
  let t = ` ${text} `;
  const take = (re: RegExp) => {
    const m = re.exec(t);
    if (m) t = t.replace(m[0], " ");
    return m;
  };
  let m = take(new RegExp(String.raw`\s(?:from\s+)?(${DATE})\s+(?:to|till|until|se|-)\s+(${DATE})\s`));
  if (m) {
    const a = parseDate(m[1], today), b = parseDate(m[2], today);
    if (a && b) return { range: { from: a <= b ? a : b, to: a <= b ? b : a, label: `${a} to ${b}` }, rest: t.trim() };
  }
  if ((m = take(/\s(?:last|pichle|pichhle)\s+(\d{1,3})\s+(?:days?|din)\s/))) {
    const n = Math.min(366, Math.max(1, +m[1]));
    return { range: { from: addDays(today, -(n - 1)), to: today, label: `last ${n} days` }, rest: t.trim() };
  }
  if (take(/\s(?:this month|is mahine|is mahinay|current month)\s/)) return { range: monthRange(today, 0), rest: t.trim() };
  if (take(/\s(?:last month|pichle mahine|pichhle mahine|previous month)\s/)) return { range: monthRange(today, 1), rest: t.trim() };
  if (take(/\s(?:this week|is hafte)\s/)) return { range: { from: addDays(today, -6), to: today, label: "last 7 days" }, rest: t.trim() };
  if (take(/\s(?:today|aaj|aj)\s/)) return { range: { from: today, to: today, label: "today" }, rest: t.trim() };
  if (take(/\s(?:yesterday)\s/)) return { range: { from: addDays(today, -1), to: addDays(today, -1), label: "yesterday" }, rest: t.trim() };
  if (take(/\s(?:tomorrow)\s/)) return { range: { from: addDays(today, 1), to: addDays(today, 1), label: "tomorrow" }, rest: t.trim() };
  if (take(/\s(?:kal)\s/)) {
    const d = addDays(today, kal === "past" ? -1 : 1);
    return { range: { from: d, to: d, label: kal === "past" ? "yesterday" : "tomorrow" }, rest: t.trim() };
  }
  if ((m = take(new RegExp(String.raw`\s(?:on\s+)?(${DATE})\s`)))) {
    const d = parseDate(m[1], today);
    if (d) return { range: { from: d, to: d, label: d }, rest: t.trim() };
  }
  return { range: null, rest: t.trim() };
}

/** Strips filler words a question tends to carry around the name it asks about. */
function clean(s: string, words: RegExp): string {
  // Dots inside a word stay: account codes look like 1.01.01.01.0002.
  return s.replace(words, " ").replace(/[?!,:;]+|(?<!\w)\.+|\.+(?!\w)/g, " ").replace(/\s+/g, " ").trim();
}
const FILLER = /\b(?:what|whats|what's|is|the|of|for|show|me|tell|please|plz|ka|ki|ke|kya|hai|batao|bata|dikhao|check|current|account|party|a\/c)\b/g;

const STATUS_WORDS: [RegExp, "OPEN" | "IN_PROGRESS" | "BLOCKED" | "DONE" | "CLOSED"][] = [
  [/\b(?:done|complete|completed|finished|mukammal|ho gaya|hogaya)\b/, "DONE"],
  [/\b(?:close|closed|band)\b/, "CLOSED"],
  [/\b(?:start|started|in progress|working|shuru)\b/, "IN_PROGRESS"],
  [/\b(?:blocked|stuck|ruka|ruk gaya)\b/, "BLOCKED"],
  [/\b(?:reopen|re-open|open)\b/, "OPEN"],
];

const VTYPES = "cr|cp|br|bp|jv|ypv|ysv|gdn|gdp|gpv|adv|dp|ext|kb";

/** The command, plus any words Muse read differently from how they were typed. */
export function parseWithFixes(input: string, today: string): { intent: Intent; fixes: Fix[]; asTyped?: Extract<Intent, { kind: "open" }> } {
  const d = fixDateWords(input);
  const first = parseExact(d.text, today);
  if (first.kind !== "open") return { intent: first, fixes: d.fixes };
  const c = fixCommandWords(d.text);
  if (!c.fixes.length) return { intent: first, fixes: d.fixes };
  // `asTyped` lets the caller prefer a page whose name fits the line as typed ("trial blance").
  return { intent: parseExact(c.text, today), fixes: [...d.fixes, ...c.fixes], asTyped: first };
}

export function parse(input: string, today: string): Intent {
  return parseWithFixes(input, today).intent;
}

function parseExact(input: string, today: string): Intent {
  const raw = input.replace(/\s+/g, " ").trim().slice(0, 500);
  const text = raw.toLowerCase();
  if (!text || /^(?:help|madad|\?|hi|hello|salam|assalam.*|aoa|what can you do.*|commands?)$/.test(text)) return { kind: "help" };

  // The manager's briefing: "brief", "problems", "what needs attention", "aaj ka kaam", "masle"
  if (/^(?:(?:daily |morning |today'?s )?brief(?:ing)?|problems?|issues?|errors?|alerts?|mistakes?|check(?:s| everything)?|what needs attention|needs attention|what should i do( today)?|to ?do|today|aaj|aaj ka kaam|kya karna (?:hai|he|h)|mas(?:la|le|ail)|ghalti(?:yan)?|galti(?:yan)?|manager)$/.test(text)) return { kind: "brief" };
  if (/^(?:(?:team |my |mill )?scores?|performance|report card|kaun (?:late|peeche) hai|who is late)$/.test(text)) return { kind: "scores" };

  // Asking about something Muse flagged: "why 1.02.01", "explain LV 59", "CHQ #12 kya hai", or a bare account code.
  const why = text.match(/^(?:why(?: is| are)?|explain|what(?:'s| is| are)|tell me (?:more )?about|details? (?:of|for|on|about)|more (?:on|about)|inquire|enquire)\s+(.+)$/)
    ?? text.match(/^(.+?)\s+(?:kya (?:hai|he|h)|kia (?:hai|he)|kyun|kyon|kiyun|kya masla (?:hai|he)|ka masla(?: kya (?:hai|he))?|explain|why)$/);
  if (why) return { kind: "explain", q: why[1].replace(/[?!]+$/, "").trim() };
  if (/^\d{1,2}(?:\.\d{1,5}){1,5}$/.test(text)) return { kind: "explain", q: text };

  // "open trial balance", "go to cash book", "knotting kholo" — a page, even if it names a keyword
  const nav = /^(?:open|go to|goto|kholo|khol)\s+(.+)$/.exec(text) ?? /^(.+?)\s+(?:kholo|khol do)$/.exec(text);
  if (nav && !/\btsk[-\s]?\d/.test(text)) return { kind: "open", query: clean(nav[1], /\b(?:the|page|screen|report|form)\b/g) };

  // Task update: "TSK-00012 done", "comment TSK-12 loom fixed", "TSK-12: waiting for parts"
  const tsk = /\btsk[-\s]?0*(\d{1,6})\b/.exec(text);
  if (tsk) {
    const taskNo = `TSK-${tsk[1].padStart(5, "0")}`;
    const restRaw = raw.replace(/\btsk[-\s]?0*\d{1,6}\b/i, " ").trim();
    const isComment = /^(?:comment|note|reply|likho)\b/i.test(restRaw) || /^[:\-–]/.test(restRaw);
    if (isComment) {
      const comment = restRaw.replace(/^(?:comment|note|reply|likho)\b/i, "").replace(/^[\s:\-–]+/, "").trim();
      return { kind: "task_update", taskNo, status: null, comment: comment || null };
    }
    const status = STATUS_WORDS.find(([re]) => re.test(text))?.[1] ?? null;
    return { kind: "task_update", taskNo, status, comment: null };
  }

  // Task create: "assign Abbas: check loom 7 tomorrow", "task for Ali and Usman - clean shed 2 urgent"
  const tc = /^(?:assign(?:\s+(?:a\s+)?task)?(?:\s+to)?|new task(?:\s+(?:for|to))?|task\s+(?:for|to)|kaam\s+(?:do|dena)?)\s+(.+?)\s*[:\-–]\s*(.+)$/i.exec(raw);
  if (tc) {
    const names = tc[1].split(/\s*(?:,|&|\band\b|\baur\b)\s*/i).map((s) => s.trim()).filter(Boolean).slice(0, 10);
    let body = ` ${tc[2]} `;
    let priority: "URGENT" | "HIGH" | "NORMAL" = "NORMAL";
    if (/\s(?:urgent|foran|jaldi|asap)\s/i.test(body)) priority = "URGENT";
    else if (/\s(?:high|important|zaroori)\s/i.test(body)) priority = "HIGH";
    body = body.replace(/\s(?:urgent|foran|jaldi|asap|high priority|high|important|zaroori)\s/gi, " ");
    const { range, rest } = extractRange(body.trim(), today, "future");
    const title = rest.replace(/\s+/g, " ").replace(/^[\s,.-]+|[\s,.-]+$/g, "");
    if (names.length && title) return { kind: "task_create", names, title: title.slice(0, 300), date: range?.from ?? null, priority };
  }

  // Task lists
  if (/\b(?:overdue|late tasks?|der wale)\b/.test(text)) return { kind: "tasks", scope: "overdue" };
  if (/\b(?:my tasks?|mere (?:kaam|tasks?)|my work|assigned to me)\b/.test(text)) return { kind: "tasks", scope: "mine" };
  if (/^(?:tasks?|open tasks?|pending tasks?|all tasks?|kaam)$/.test(text)) return { kind: "tasks", scope: "open" };

  // A voucher by number: "CR 12", "jv-5", "show YPV #3"
  const v = new RegExp(String.raw`\b(${VTYPES})[\s#-]*(\d{1,7})\b`).exec(text);
  if (v && !/\b(?:pay|paid|payment|receive|received|receipt)\b/.test(text)) return { kind: "voucher", vtype: v[1].toUpperCase(), vno: +v[2] };

  // Drafts: "pay 5000 to Sunrise Yarn for freight", "received 20,000 from Noor"
  const pay = /\b(?:pay|paid|payment|cash payment|cp|diya|de diye)\b/.test(text);
  const rec = /\b(?:receive|received|receipt|cash receipt|cr|liya|mila|aaya)\b/.test(text);
  const amt = /(?:rs\.?\s*)?(\d[\d,]*(?:\.\d{1,2})?)\s*(k|lac|lakh)?\b/.exec(text.replace(new RegExp(String.raw`\b(?:${VTYPES})\b`, "g"), " "));
  if ((pay || rec) && amt) {
    let amount = Number(amt[1].replace(/,/g, ""));
    if (amt[2] === "k") amount *= 1000;
    if (amt[2] === "lac" || amt[2] === "lakh") amount *= 100000;
    const after = raw.slice(raw.toLowerCase().indexOf(amt[0]) + amt[0].length);
    const m = /\b(?:to|from|ko|se)\s+(.+?)(?:\s+(?:for|against|narration|baraye)\s+(.+))?$/i.exec(after);
    if (amount > 0 && m) {
      return { kind: "draft", vtype: pay ? "CP" : "CR", amount: Math.round(amount * 100) / 100, party: clean(m[1].toLowerCase(), FILLER), narration: (m[2] ?? "").trim().slice(0, 200) };
    }
  }

  // Yarn stock: "yarn stock", "stock 36/s", "dhaga stock 30/s mvs"
  if (/\b(?:yarn stock|stock yarn|dhaga|dhage|yarn balance)\b/.test(text) || /^stock\b/.test(text)) {
    return { kind: "yarn_stock", count: clean(text.replace(/\b(?:yarn|stock|dhaga|dhage|balance|kitna|kitni)\b/g, " "), FILLER) };
  }

  // Production: "production yesterday shed 2", "paidawar is mahine"
  if (/\b(?:production|prod|paidawar|paidawaar|folding|meters? woven|weaving)\b/.test(text)) {
    const shedM = /\bshed\s*(\d{1,2})\b/.exec(text);
    const { range } = extractRange(text.replace(/\bshed\s*\d{1,2}\b/, " "), today, "past");
    return { kind: "production", range: range ?? { from: addDays(today, -6), to: today, label: "last 7 days" }, shed: shedM ? shedM[1] : null };
  }

  // Ledger: "ledger Noor this month", "khata sunrise"
  if (/\b(?:ledger|khata|statement)\b/.test(text)) {
    const { range, rest } = extractRange(text, today, "past");
    return { kind: "ledger", party: clean(rest.replace(/\b(?:ledger|khata|statement)\b/g, " "), FILLER), range };
  }

  // Balance: "balance Noor", "Sunrise ka baqaya", "how much does Star owe"
  if (/\b(?:balance|baqaya|bakaya|baqi|hisab|hisaab|owe|owes|outstanding|dena|lena|due)\b/.test(text)) {
    return { kind: "balance", party: clean(text.replace(/\b(?:balance|baqaya|bakaya|baqi|hisab|hisaab|how much|does|do|owe|owes|outstanding|dena|lena|due|us|we|hamara|hamein|kitna|kitni)\b/g, " "), FILLER) };
  }

  // Anything else: look for a page with those words.
  return { kind: "open", query: clean(text.replace(/^show\s+/, ""), /\b(?:the|page|screen|report|form)\b/g) };
}
