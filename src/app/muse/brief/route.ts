import { NextResponse } from "next/server";
import { museRequest } from "@/lib/muse/gate";
import { buildBriefing, briefingCount } from "@/lib/muse/briefing";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

/** Today's briefing for the signed-in user (Muse panel + badge). Read-only. */
export async function POST(req: Request) {
  const s = await museRequest(req);
  if (s instanceof NextResponse) return s;
  const b = await buildBriefing(s, today());
  return NextResponse.json({ briefing: b, count: briefingCount(b), high: b.counts.high });
}
