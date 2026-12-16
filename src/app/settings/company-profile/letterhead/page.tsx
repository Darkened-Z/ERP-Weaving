import Link from "next/link";
import { PrintButton } from "@/components/print-button";
import { db, schema } from "@/db";
import { requireSession } from "@/lib/auth";
import { BRAND } from "@/lib/brand";
import { today } from "@/lib/time";

export const dynamic = "force-dynamic";

const fmtDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

export default async function LetterheadPage() {
  await requireSession();
  const [p] = await db.select().from(schema.companyProfile).limit(1);
  const name = p?.name ?? BRAND.name;
  const logo = p?.logoDataUrl || BRAND.logo;
  const address = [p?.address, p?.city].filter(Boolean).join(", ");
  const contact = [p?.phone && `Ph: ${p.phone}`, p?.email && `Email: ${p.email}`].filter(Boolean).join("   ·   ");
  const tax = [p?.ntn && `NTN: ${p.ntn}`, p?.gstNo && `GST/STN: ${p.gstNo}`].filter(Boolean).join("   ·   ");

  return (
    <div className="lh-wrap">
      <style>{`
        @page { size: A4; margin: 0; }
        body { background: #e5e5e5; }
        .lh-wrap { padding: 16px 0 40px; }
        .lh-bar { width: 210mm; margin: 0 auto 12px; display: flex; gap: 8px; align-items: center; font-size: 12px; }
        .lh-page { width: 210mm; min-height: 297mm; margin: 0 auto; background: #fff; color: #000;
          padding: 14mm 16mm 12mm; display: flex; flex-direction: column; box-shadow: 0 1px 4px rgba(0,0,0,.2); }
        .lh-head { display: flex; align-items: center; gap: 16px; padding-bottom: 10px; border-bottom: 3px solid #000; }
        .lh-head img { height: 64px; width: auto; }
        .lh-name { font-size: 26px; font-weight: 800; letter-spacing: -0.01em; line-height: 1.1; text-transform: uppercase; }
        .lh-addr { font-size: 11.5px; font-weight: 600; margin-top: 4px; text-transform: uppercase; letter-spacing: .02em; }
        .lh-sub { font-size: 11px; margin-top: 2px; }
        .lh-rule2 { border-bottom: 1px solid #000; margin-top: 2px; }
        .lh-meta { display: flex; justify-content: space-between; margin-top: 18px; font-size: 12.5px; }
        .lh-field { outline: none; min-width: 120px; display: inline-block; border-bottom: 1px dotted #999; padding: 0 2px; }
        .lh-to { margin-top: 18px; font-size: 12.5px; min-height: 18mm; outline: none; white-space: pre-wrap; }
        .lh-subj { margin-top: 10px; font-size: 12.5px; font-weight: 700; }
        .lh-body { flex: 1; margin-top: 14px; font-size: 12.5px; line-height: 1.7; outline: none; white-space: pre-wrap; }
        .lh-sign { margin-top: 18mm; width: 60mm; border-top: 1px solid #000; padding-top: 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; text-align: center; }
        .lh-foot { margin-top: 10mm; border-top: 3px solid #000; padding-top: 5px; font-size: 10px; text-align: center; text-transform: uppercase; letter-spacing: .04em; }
        [contenteditable]:empty::before { content: attr(data-ph); color: #aaa; }
        @media print {
          body { background: #fff; }
          .lh-wrap { padding: 0; }
          .lh-bar { display: none; }
          .lh-page { box-shadow: none; margin: 0; }
          .lh-field { border-bottom-color: transparent; }
          [contenteditable]:empty::before { content: ""; }
        }
      `}</style>

      <div className="lh-bar">
        <Link href="/settings/company-profile" className="btn btn-sm">Back</Link>
        <PrintButton />
        <span className="text-[var(--muted)]">Type on the page, then Print. Print a blank one for pre-printed paper.</span>
      </div>

      <div className="lh-page">
        <div className="lh-head">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logo} alt="" />
          <div>
            <div className="lh-name">{name}</div>
            {address ? <div className="lh-addr">{address}</div> : null}
            {contact ? <div className="lh-sub">{contact}</div> : null}
            {tax ? <div className="lh-sub">{tax}</div> : null}
          </div>
        </div>
        <div className="lh-rule2" />

        <div className="lh-meta">
          <div>Ref No: <span className="lh-field" contentEditable suppressContentEditableWarning /></div>
          <div>Date: <span className="lh-field" contentEditable suppressContentEditableWarning>{fmtDate(today())}</span></div>
        </div>

        <div className="lh-to" contentEditable suppressContentEditableWarning data-ph="To," />
        <div className="lh-subj">Subject: <span className="lh-field" style={{ minWidth: 300 }} contentEditable suppressContentEditableWarning /></div>
        <div className="lh-body" contentEditable suppressContentEditableWarning data-ph="Letter text…" />

        <div className="lh-sign">For {name}</div>

        <div className="lh-foot">
          {[address, p?.phone].filter(Boolean).join("   ·   ")}
        </div>
      </div>
    </div>
  );
}
