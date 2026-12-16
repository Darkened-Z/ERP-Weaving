import { notFound } from "next/navigation";
import { Shell } from "@/components/shell";
import { MuseChat } from "@/components/muse-chat";
import { museEnabled } from "@/lib/muse/gate";

export const dynamic = "force-dynamic";

export default function MusePage() {
  if (!museEnabled()) notFound();
  return (
    <Shell active="muse">
      <div className="animate-in max-w-3xl">
        <h1 className="page-title mb-2">Muse Assistant</h1>
        <p className="text-[13px] text-[var(--muted)] mb-4">
          Muse is built into the ERP. It reads balances, ledgers, yarn stock, production, vouchers and tasks for you, but only the modules your user is
          allowed to open. It never changes anything on its own: a task waits for your Confirm, and a voucher stays a draft that you enter and save
          yourself. Nothing you type leaves this server; messages and replies are kept in the Muse Log, which admins can read.
        </p>
        <MuseChat inline />
      </div>
    </Shell>
  );
}
