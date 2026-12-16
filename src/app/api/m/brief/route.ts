import { isResponse, json, mobileSession } from "@/lib/mobile-api";
import { museAllowed } from "@/lib/muse/gate";
import { buildBriefing, briefingCount } from "@/lib/muse/briefing";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

/** Muse's briefing for the phone app (same as the web panel, same module rules). */
export async function GET(req: Request) {
  const s = await mobileSession(req);
  if (isResponse(s)) return s;
  if (!museAllowed(s)) return json({ error: "No access to Muse" }, 403);
  const b = await buildBriefing(s, today());
  return json({ briefing: b, count: briefingCount(b) });
}
