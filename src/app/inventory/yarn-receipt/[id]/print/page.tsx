import Link from "next/link";
import { notFound } from "next/navigation";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireSession } from "@/lib/auth";
import { PrintHeader, SignatureRow, PrintStyles } from "@/components/print-shell";
import { PrintButton } from "@/components/print-button";
import { ExportPdfButton, WaPdfButton } from "@/components/wa-pdf-button";
import { numberToWords } from "@/lib/number-to-words";

export const dynamic = "force-dynamic";

const fmt = (n: number | null | undefined, d = 2) =>
  n == null ? "" : new Intl.NumberFormat("en-PK", { maximumFractionDigits: d }).format(n);

// One receipt = one gate pass, like a bill (owner 2026-12-04). The list print on
// the main page stays as it is.
export default async function YarnReceiptGatePass({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  const vid = parseInt(id, 10);
  if (!Number.isFinite(vid) || vid <= 0) notFound();

  const [r] = await db.select().from(schema.intYarnReceipt).where(eq(schema.intYarnReceipt.id, vid)).limit(1);
  if (!r) notFound();

  const names = [r.party, r.yarnPartyTo].filter((x): x is string => !!x);
  const [accounts, count, cartons] = await Promise.all([
    names.length
      ? db.select({ code: schema.chartOfAccounts.code, description: schema.chartOfAccounts.description, address: schema.chartOfAccounts.address })
          .from(schema.chartOfAccounts)
          .where(inArray(schema.chartOfAccounts.description, names))
      : [],
    r.countCode
      ? db.select({ description: schema.yarnCounts.description, type: schema.yarnCounts.type })
          .from(schema.yarnCounts)
          .where(eq(schema.yarnCounts.countCode, r.countCode))
          .limit(1)
          .then((x) => x[0])
      : undefined,
    db.select().from(schema.intYarnReceiptLine).where(eq(schema.intYarnReceiptLine.receiptId, vid)).orderBy(schema.intYarnReceiptLine.srNo),
  ]);
  const acc = (name: string | null) => (name ? accounts.find((a) => a.description === name) : undefined);
  const from = acc(r.party);
  const to = acc(r.yarnPartyTo);
  const quality = count ? `${count.description}${count.type ? ` ${count.type}` : ""}` : "";
  const isReturn = r.trnType === "RETN";
  const amount = r.amount ?? (r.qtyLbs != null && r.ratePerLbs != null ? r.qtyLbs * r.ratePerLbs : null);
  const fileName = `Yarn-Gate-Pass-${r.vNo}`;

  const cell = "border border-black px-2 py-1";
  const head = `${cell} text-[9px] uppercase tracking-wide font-bold`;

  return (
    <>
      <PrintStyles />
      <div className="max-w-[210mm] mx-auto p-6">
        <div className="no-print flex justify-between items-center mb-4">
          <Link prefetch={false} href={`/inventory/yarn-receipt?id=${vid}`} className="btn btn-outline btn-sm">Back</Link>
          <div className="flex gap-2">
            <ExportPdfButton contentId="iyr-gate-pass" filename={`${fileName}.pdf`} />
            <WaPdfButton contentId="iyr-gate-pass" filename={`${fileName}.jpg`} as="jpg" />
            <PrintButton label="Print" />
          </div>
        </div>

        <div id="iyr-gate-pass">
          <PrintHeader
            title={isReturn ? "YARN RETURN GATE PASS" : "YARN RECEIPT GATE PASS"}
            right={
              <div className="text-[11px]">
                <div>V.No: <b>{r.vNo}</b></div>
                <div>Date: <b>{r.vDate}</b>{r.time ? ` ${r.time}` : ""}</div>
                <div>Type: <b>{isReturn ? "Return" : "Receive"}</b> · {r.condition}</div>
              </div>
            }
          />

          <div className="grid grid-cols-2 gap-4 text-[11px] mb-3">
            <div className="border border-black p-2">
              <div className="uppercase text-[9px] tracking-wide font-bold">Delivered From</div>
              <div className="font-bold text-[13px]">{r.party ?? "—"}</div>
              {from?.code ? <div className="mono text-[10px]">{from.code}</div> : null}
              {from?.address ? <div>{from.address}</div> : null}
              {r.locationFrom ? <div>Location: {r.locationFrom}</div> : null}
            </div>
            <div className="border border-black p-2">
              <div className="uppercase text-[9px] tracking-wide font-bold">Delivered To</div>
              <div className="font-bold text-[13px]">{r.yarnPartyTo ?? "—"}</div>
              {to?.code ? <div className="mono text-[10px]">{to.code}</div> : null}
              {r.timeTo ? <div>Time: {r.timeTo}</div> : null}
            </div>
          </div>

          <table className="w-full border-collapse text-[11px] mb-3">
            <tbody>
              <tr>
                <td className={head}>Bilty / DO No</td><td className={`${cell} mono`}>{r.bookDoBiltyNo ?? ""}</td>
                <td className={head}>DO Date</td><td className={`${cell} mono`}>{r.doDate ?? ""}</td>
              </tr>
              <tr>
                <td className={head}>LGP No</td><td className={`${cell} mono`}>{r.lgpNo ?? ""}</td>
                <td className={head}>GP Date</td><td className={`${cell} mono`}>{r.gpDate ?? ""}</td>
              </tr>
              <tr>
                <td className={head}>Linked Voucher</td><td className={`${cell} mono`}>{r.purContNo ?? ""}</td>
                <td className={head}>Conv. Cont No</td><td className={`${cell} mono`}>{r.convContNo ?? ""}</td>
              </tr>
            </tbody>
          </table>

          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr>
                <th className={`${cell} text-left`}>Count / Quality</th>
                <th className={`${cell} text-left`}>Brand</th>
                <th className={`${cell} text-left`}>Lot / Set</th>
                <th className={`${cell} text-right`}>Warp</th>
                <th className={`${cell} text-right`}>Weft</th>
                <th className={`${cell} text-right`}>Bags</th>
                <th className={`${cell} text-right`}>Lbs</th>
                <th className={`${cell} text-right`}>Rate</th>
                <th className={`${cell} text-right w-28`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className={cell}>
                  <div className="mono">{r.countCode ?? "—"}</div>
                  {quality ? <div className="text-[10px]">{quality}</div> : null}
                  {r.ratioText ? <div className="text-[10px]">Blend: {r.ratioText}</div> : null}
                </td>
                <td className={cell}>{r.brand ?? ""}</td>
                <td className={`${cell} mono`}>{[r.yarnLotNo, r.setNo].filter(Boolean).join(" / ")}</td>
                <td className={`${cell} text-right mono`}>{r.warp ?? ""}</td>
                <td className={`${cell} text-right mono`}>{r.weft ?? ""}</td>
                <td className={`${cell} text-right mono font-bold`}>{fmt(r.bags)}</td>
                <td className={`${cell} text-right mono font-bold`}>{fmt(r.qtyLbs)}</td>
                <td className={`${cell} text-right mono`}>{fmt(r.ratePerLbs)}</td>
                <td className={`${cell} text-right mono font-bold`}>{fmt(amount)}</td>
              </tr>
            </tbody>
          </table>

          {amount ? (
            <div className="border border-black px-2 py-1 mt-3 text-[11px]">
              <span className="uppercase text-[9px] tracking-wide font-bold mr-2">Amount in Words:</span>
              {numberToWords(amount)}
            </div>
          ) : null}

          {cartons.length > 0 && (
            <table className="w-full border-collapse text-[11px] mt-3">
              <thead>
                <tr>
                  <th className={`${cell} text-center w-10`}>Sr</th>
                  <th className={`${cell} text-left`}>Carton No</th>
                  <th className={`${cell} text-right`}>Gross Kgs</th>
                  <th className={`${cell} text-right`}>Net Kgs</th>
                  <th className={`${cell} text-right`}>Net Lbs</th>
                </tr>
              </thead>
              <tbody>
                {cartons.map((c) => (
                  <tr key={c.id}>
                    <td className={`${cell} text-center`}>{c.srNo}</td>
                    <td className={`${cell} mono`}>{c.cartonNo ?? ""}</td>
                    <td className={`${cell} text-right mono`}>{fmt(c.grossKgs)}</td>
                    <td className={`${cell} text-right mono`}>{fmt(c.netKgs)}</td>
                    <td className={`${cell} text-right mono`}>{fmt(c.netLbs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {r.remarks ? (
            <div className="border border-black px-2 py-1 mt-2 text-[11px]">
              <span className="uppercase text-[9px] tracking-wide font-bold mr-2">Remarks:</span>
              {r.remarks}
            </div>
          ) : null}

          <SignatureRow labels={["Prepared By", "Gate Keeper", "Received By"]} />
        </div>
      </div>
    </>
  );
}
