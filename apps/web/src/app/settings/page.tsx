import type { Metadata } from "next";
import { SettingsClient } from "./settings-client";

export const metadata: Metadata = {
  title: "Accounts",
  description: "Household members and portfolio accounts.",
};

export default function SettingsPage() {
  return <SettingsClient />;
}
