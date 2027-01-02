import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { checkSavePasswordAction } from "@/lib/auth-actions";
import { MAX_BATCH, readEntry } from "@/lib/offline-entry";
import { ensureOfflineEntries, receiveOfflineEntry } from "@/lib/offline-vouchers";

export const dynamic = "force-dynamic";

/**
 * Takes the vouchers waiting on a PC. One save password covers the batch, as it
 * does for a voucher typed online. An entry that gets no result stays on the PC.
 */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { password?: unknown; entries?: unknown } | null;
  if (!body || !Array.isArray(body.entries) || body.entries.length > MAX_BATCH) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  if (!(await checkSavePasswordAction(String(body.password ?? "")))) return NextResponse.json({ error: "wrong_password" }, { status: 403 });

  await ensureOfflineEntries();
  const results: { uid: string; status: string; vno?: number | null; mainId?: number | null; reason?: string | null }[] = [];
  for (const raw of body.entries) {
    const uid = String((raw as { uid?: unknown })?.uid ?? "");
    const read = readEntry(raw);
    if ("error" in read) results.push({ uid, status: "REJECTED", reason: read.error });
    // Posted under the name of the person who typed it, never whoever signs in later.
    else if (read.entry.userId !== s.userId) results.push({ uid, status: "REJECTED", reason: "Entered by another user. They need to sign in to sync it." });
    else {
      try {
        results.push(await receiveOfflineEntry(s, read.entry));
      } catch (e) {
        console.error("offline sync", uid, e);
        results.push({ uid, status: "FAILED", reason: "The server could not save it. It is still on this PC, try again." });
      }
    }
  }
  return NextResponse.json({ results });
}
