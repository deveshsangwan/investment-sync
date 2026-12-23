import type { Metadata } from "next";
import { HoldingDetailClient } from "./holding-detail-client";

export const metadata: Metadata = {
  title: "Holding",
  description: "Value history, facts, and activity for one position.",
};

export default function HoldingDetailPage() {
  return <HoldingDetailClient />;
}
