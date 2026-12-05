import { NextResponse } from "next/server";
import { answer } from "@/lib/muse/answer";
import { museRequest } from "@/lib/muse/gate";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

/** One typed line in, Muse's answer blocks out. Read-only. */
export async function POST(req: Request) {
  const s = await museRequest(req);
  if (s instanceof NextResponse) return s;
  const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.slice(0, 500) : "";
  return NextResponse.json({ blocks: await answer(s, text, today()) });
}
