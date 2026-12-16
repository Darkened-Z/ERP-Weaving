import { NextResponse } from "next/server";
import { answer } from "@/lib/muse/answer";
import { museRequest } from "@/lib/muse/gate";
import { parseWithFixes } from "@/lib/muse/parse";
import { isMiss, logMuse, summariseReply } from "@/lib/muse/log";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

/** One typed line in, Muse's answer blocks out. Read-only; logged for the admin's Muse Log. */
export async function POST(req: Request) {
  const s = await museRequest(req);
  if (s instanceof NextResponse) return s;
  const body = (await req.json().catch(() => null)) as { text?: unknown; path?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.slice(0, 500) : "";
  const started = performance.now();
  const day = today();
  const blocks = await answer(s, text, day);
  const { intent, fixes } = parseWithFixes(text, day);
  logMuse(s, {
    kind: "ask", text,
    intent: intent.kind + (fixes.length ? ` (read ${fixes.map(([a, b]) => `${a}→${b}`).join(", ")})` : ""),
    reply: summariseReply(blocks), ok: !isMiss(blocks), ms: performance.now() - started,
    path: typeof body?.path === "string" ? body.path : null,
  });
  return NextResponse.json({ blocks });
}
