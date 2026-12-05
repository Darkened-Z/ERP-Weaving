/**
 * Typo tolerance for Muse. No AI: plain edit distance against a fixed list of
 * words Muse knows. Pure — no database — and covered by tests/muse-parse.test.mts.
 */

/** Edit distance with swapped neighbours counted as one edit ("blaance" → "balance" is 1). */
export function distance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * Is `typed` a slip of `word`? Short words must be exact (too many look-alikes),
 * 4–6 letters allow one slip, longer words two. The first letter must match —
 * people rarely get that wrong, and it keeps names from turning into keywords.
 */
export function isSlip(typed: string, word: string): boolean {
  if (typed === word) return true;
  if (typed.length < 3 || word.length < 4 || typed[0] !== word[0]) return false;
  const allowed = word.length >= 7 ? 2 : 1;
  return distance(typed, word) <= allowed;
}

/** Shorthand and spellings people type that are too far off for `isSlip`. */
const ALIASES: Record<string, string> = {
  bal: "balance", blnc: "balance", blnce: "balance", bln: "balance", baki: "baqaya", baaki: "baqaya", bqaya: "baqaya", bkaya: "baqaya",
  baqaaya: "baqaya", bakaaya: "baqaya", baqiya: "baqaya", hesab: "hisab", hisaab: "hisab", hsab: "hisab",
  ldgr: "ledger", lgr: "ledger", khaata: "khata", khatta: "khata", khat: "khata",
  prdn: "production", prodn: "production", pedawar: "paidawar", pedawaar: "paidawar", paidawari: "paidawar", pydawar: "paidawar",
  dhagha: "dhaga", dhaaga: "dhaga", dhaagha: "dhaga", stk: "stock",
  pymt: "payment", pmt: "payment", rcvd: "received", recd: "received", rcv: "receive",
  yday: "yesterday", ystrdy: "yesterday", ystdy: "yesterday", tmrw: "tomorrow", tmr: "tomorrow", tmrow: "tomorrow", tdy: "today", "2day": "today",
  mnth: "month", mahina: "mahine", mahinay: "mahine", pichly: "pichle", pichlay: "pichle",
  overdu: "overdue", taks: "tasks", tsaks: "tasks", hlep: "help", halp: "help", hepl: "help",
  urgnt: "urgent", imp: "important", zaruri: "zaroori", zarori: "zaroori",
};

/** Words that steer a command. Only these are ever corrected. */
const COMMAND_WORDS = [
  "balance", "baqaya", "bakaya", "hisab", "outstanding", "ledger", "khata", "statement",
  "production", "paidawar", "paidawaar", "folding", "weaving", "dhaga", "dhage", "stock",
  "payment", "receive", "received", "receipt", "overdue", "tasks", "assign", "kholo", "comment", "help",
];
/** Date and priority words. Safe to correct anywhere, even inside a task title. */
const DATE_WORDS = ["yesterday", "tomorrow", "today", "month", "mahine", "pichle", "pichhle", "previous", "current", "urgent", "important", "zaroori"];

export type Fix = [from: string, to: string];

function fixWith(raw: string, words: string[]): { text: string; fixes: Fix[] } {
  const fixes: Fix[] = [];
  const known = new Set(words);
  const text = raw.replace(/[A-Za-z0-9]+/g, (tok) => {
    const t = tok.toLowerCase();
    if (known.has(t)) return tok;
    const alias = ALIASES[t];
    if (alias && known.has(alias)) {
      if (alias !== t) fixes.push([tok, alias]);
      return alias;
    }
    if (!/^[a-z]+$/.test(t)) return tok;
    let best: string | null = null, bestD = 9;
    for (const w of words) {
      if (!isSlip(t, w)) continue;
      const d = distance(t, w);
      if (d < bestD) { best = w; bestD = d; }
    }
    if (!best) return tok;
    fixes.push([tok, best]);
    return best;
  });
  return { text, fixes };
}

/** Always safe: fixes slips in date and priority words ("yesterdy", "urgnt"). */
export const fixDateWords = (raw: string) => fixWith(raw, DATE_WORDS);

/** Fixes slips in the words that pick a command ("balnce noor", "ledgr sunrise"). */
export const fixCommandWords = (raw: string) => fixWith(raw, [...COMMAND_WORDS, ...DATE_WORDS]);

/**
 * A name's consonant skeleton, so Urdu names spelt by ear still meet:
 * nur/noor → "nr", abas/abbas → "abs", sunrse/sunrise → "snrs", baqaya/bakaya → "bkay".
 */
export function skeleton(w: string): string {
  const s = w.toLowerCase().replace(/[^a-z]/g, "").replace(/q/g, "k").replace(/w/g, "v");
  return (s[0] ?? "") + s.slice(1).replace(/[aeiou]/g, "").replace(/(.)\1+/g, "$1");
}

/** Lower-case words of a name, for matching typed names against it. */
export const nameWords = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * How well a typed name fits a stored one: every typed word (3+ letters) must be
 * a slip of, or the start of, some word of the name. Higher is better; 0 = no fit.
 */
export function nameFit(typed: string, name: string): number {
  const want = nameWords(typed).filter((w) => w.length >= 3);
  if (!want.length) return 0;
  const have = nameWords(name);
  let score = 0;
  for (const w of want) {
    let best = 0;
    for (const h of have) {
      if (h === w) best = Math.max(best, 3);
      else if (h.startsWith(w)) best = Math.max(best, 2);
      else if (w[0] === h[0] && h.length >= 3 && (distance(w, h) <= (h.length >= 7 ? 2 : 1) || (skeleton(w).length >= 2 && skeleton(w) === skeleton(h)))) best = Math.max(best, 1);
    }
    if (!best) return 0;
    score += best;
  }
  return score;
}
