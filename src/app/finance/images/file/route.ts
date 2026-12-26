import { voucherImage } from "@/lib/voucher-images";

// One voucher photo served as the image itself, so the gallery can load them as
// they scroll into view and a phone can open one full size.
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const id = Number(q.get("id"));
  const n = Number(q.get("n") ?? 0);
  if (!Number.isInteger(id) || !Number.isInteger(n)) return new Response("Not found", { status: 404 });

  const src = await voucherImage(q.get("s") ?? "", id, n);
  if (!src) return new Response("No image", { status: 404 });
  const m = /^data:(image\/[^;,]+)(;base64)?,([\s\S]*)$/.exec(src);
  if (!m) return /^https?:\/\//.test(src) ? Response.redirect(src, 302) : new Response("No image", { status: 404 });
  const body = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]));
  return new Response(body, { headers: { "Content-Type": m[1], "Cache-Control": "private, max-age=300", "Content-Security-Policy": "sandbox" } });
}
