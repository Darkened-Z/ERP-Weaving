import assert from "node:assert/strict";
import { test } from "node:test";
import { extractRange, parse } from "../src/lib/muse/parse";

const T = "2026-10-20";

test("help and greetings", () => {
  for (const s of ["help", "Madad", "?", "salam", "what can you do"]) assert.equal(parse(s, T).kind, "help");
});

test("balance in English and Roman Urdu", () => {
  assert.deepEqual(parse("balance noor", T), { kind: "balance", party: "noor" });
  assert.deepEqual(parse("Noor ka baqaya kitna hai?", T), { kind: "balance", party: "noor" });
  assert.deepEqual(parse("how much does star fabrics owe", T), { kind: "balance", party: "star fabrics" });
  assert.deepEqual(parse("balance 1.01.01.01.0002", T), { kind: "balance", party: "1.01.01.01.0002" });
});

test("ledger with and without a range", () => {
  assert.deepEqual(parse("ledger sunrise this month", T), { kind: "ledger", party: "sunrise", range: { from: "2026-10-01", to: T, label: "October 2026" } });
  assert.deepEqual(parse("khata noor", T), { kind: "ledger", party: "noor", range: null });
  const r = parse("ledger 1.01.01.01.0002 2026-09-01 to 2026-09-30", T);
  assert.deepEqual(r, { kind: "ledger", party: "1.01.01.01.0002", range: { from: "2026-09-01", to: "2026-09-30", label: "2026-09-01 to 2026-09-30" } });
});

test("date words", () => {
  assert.equal(extractRange("aaj", T).range?.from, T);
  assert.equal(extractRange("kal", T, "past").range?.from, "2026-10-19");
  assert.equal(extractRange("kal", T, "future").range?.from, "2026-10-21");
  assert.deepEqual(extractRange("last month", T).range, { from: "2026-09-01", to: "2026-09-30", label: "September 2026" });
  assert.deepEqual(extractRange("last 3 days", T).range, { from: "2026-10-18", to: T, label: "last 3 days" });
  assert.equal(extractRange("on 5/10", T).range?.from, "2026-10-05");
  assert.equal(extractRange("31/2/2026", T).range, null);
});

test("production and yarn stock", () => {
  assert.deepEqual(parse("production yesterday shed 2", T), { kind: "production", range: { from: "2026-10-19", to: "2026-10-19", label: "yesterday" }, shed: "2" });
  assert.equal((parse("paidawar", T) as { range: { label: string } }).range.label, "last 7 days");
  assert.deepEqual(parse("yarn stock 30/s", T), { kind: "yarn_stock", count: "30/s" });
  assert.deepEqual(parse("yarn stock", T), { kind: "yarn_stock", count: "" });
});

test("tasks: lists, create, update", () => {
  assert.deepEqual(parse("my tasks", T), { kind: "tasks", scope: "mine" });
  assert.deepEqual(parse("mere kaam", T), { kind: "tasks", scope: "mine" });
  assert.deepEqual(parse("overdue", T), { kind: "tasks", scope: "overdue" });
  assert.deepEqual(parse("assign Ali and Usman: check loom 7 tomorrow urgent", T), {
    kind: "task_create", names: ["Ali", "Usman"], title: "check loom 7", date: "2026-10-21", priority: "URGENT",
  });
  assert.deepEqual(parse("task for Abbas - clean shed 2", T), { kind: "task_create", names: ["Abbas"], title: "clean shed 2", date: null, priority: "NORMAL" });
  assert.deepEqual(parse("TSK-12 done", T), { kind: "task_update", taskNo: "TSK-00012", status: "DONE", comment: null });
  assert.deepEqual(parse("comment tsk 12 parts ordered", T), { kind: "task_update", taskNo: "TSK-00012", status: null, comment: "parts ordered" });
  assert.deepEqual(parse("TSK-00012: waiting for the fitter", T), { kind: "task_update", taskNo: "TSK-00012", status: null, comment: "waiting for the fitter" });
});

test("vouchers and drafts", () => {
  assert.deepEqual(parse("CR 3", T), { kind: "voucher", vtype: "CR", vno: 3 });
  assert.deepEqual(parse("show jv-5", T), { kind: "voucher", vtype: "JV", vno: 5 });
  assert.deepEqual(parse("pay 5,000 to Sunrise Yarn for freight", T), { kind: "draft", vtype: "CP", amount: 5000, party: "sunrise yarn", narration: "freight" });
  assert.deepEqual(parse("received 2 lakh from noor", T), { kind: "draft", vtype: "CR", amount: 200000, party: "noor", narration: "" });
});

test("anything else searches the menu", () => {
  assert.deepEqual(parse("open trial balance", T), { kind: "open", query: "trial balance" });
  assert.deepEqual(parse("open cash book", T), { kind: "open", query: "cash book" });
  assert.deepEqual(parse("knotting kholo", T), { kind: "open", query: "knotting" });
});
