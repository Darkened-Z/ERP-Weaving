import { NextResponse } from "next/server";
import { museRequest } from "@/lib/muse/gate";
import { checksForPage } from "@/lib/muse/checks";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

/**
 * Live hints for the page the user is on: the checks that belong to it, from
 * the shared result; an open flagged record is re-checked so it drops off once saved.
 * `record` = the items pointing at the record open now (?id=…).
 */
export async function POST(req: Request) {
  const s = await museRequest(req);
  if (s instanceof NextResponse) return s;
  const body = (await req.json().catch(() => null)) as { path?: unknown; id?: unknown } | null;
  const path = typeof body?.path === "string" ? body.path.slice(0, 200) : "";
  const id = typeof body?.id === "string" && /^\d{1,9}$/.test(body.id) ? body.id : null;
  if (!path.startsWith("/")) return NextResponse.json({ checks: [], record: [] });
  const checks = await checksForPage(s, path, today(), id);
  const record = id
    ? checks.flatMap((c) => c.items.filter((it) => new URL(it.href, "http://x").searchParams.get("id") === id).map((it) => ({ ...it, title: c.title, advice: c.advice, severity: c.severity })))
    : [];
  return NextResponse.json({ checks: checks.map((c) => ({ id: c.id, title: c.title, severity: c.severity, advice: c.advice, total: c.items.length })), record });
}
