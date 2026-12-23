import type { Metadata } from "next";
import { DashboardClient } from "./dashboard-client";

export const metadata: Metadata = {
  title: "Overview",
  description: "Portfolio value, allocation, and largest holdings.",
};

export default function DashboardPage() {
  return <DashboardClient />;
}
