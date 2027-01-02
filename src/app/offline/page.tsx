import type { Metadata } from "next";
import { OfflineScreen } from "./screen";

// Built once with no data in it: the service worker keeps this page on the PC,
// and everything it shows comes from that PC's own storage.
export const dynamic = "force-static";
export const metadata: Metadata = { title: "Offline Entry" };

export default function OfflinePage() {
  return <OfflineScreen />;
}
