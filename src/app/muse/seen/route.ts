import { NextResponse } from "next/server";
import { museRequest } from "@/lib/muse/gate";
import { logMuse } from "@/lib/muse/log";

export const dynamic = "force-dynamic";

/** The panel opened itself with the briefing — recorded in the Muse Log. */
export async function POST(req: Request) {
  const s = await museRequest(req);
  if (s instanceof NextResponse) return s;
  const b = (await req.json().catch(() => null)) as { summary?: unknown; path?: unknown } | null;
  logMuse(s, { kind: "briefing_shown", reply: typeof b?.summary === "string" ? b.summary : null, path: typeof b?.path === "string" ? b.path : null });
  return NextResponse.json({ ok: true });
}
