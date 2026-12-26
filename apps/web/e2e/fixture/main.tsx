import React from "react";
import { createRoot } from "react-dom/client";
import { ConvexAppProvider } from "../../src/app/convex-provider";
import { HoldingDetailClient } from "../../src/app/dashboard/holdings/[id]/holding-detail-client";
import { HoldingsClient } from "../../src/app/holdings/holdings-client";
import { AssetClassClient } from "../../src/app/dashboard/asset-class/[assetClass]/asset-class-client";
import { DashboardClient } from "../../src/app/dashboard/dashboard-client";
import { UploadsRoute } from "../../src/app/uploads/uploads-client";
import { SettingsClient } from "../../src/app/settings/settings-client";
import JoinPage from "../../src/app/join/page";
import { TestIdentityProvider } from "./auth";
import Link, { usePathname } from "./navigation";

function App() {
  const pathname = usePathname();

  return (
    <TestIdentityProvider>
      <ConvexAppProvider>
        <nav aria-label="Portfolio pages">
          <Link href="/uploads">Imports</Link>{" "}
          <Link href="/dashboard">Dashboard</Link>{" "}
          <Link href="/holdings">Holdings</Link>{" "}
          <Link href="/settings">Accounts</Link>
        </nav>
        {pathname.startsWith("/dashboard/holdings/") ? (
          <HoldingDetailClient />
        ) : pathname === "/holdings" ? (
          <HoldingsClient />
        ) : pathname === "/dashboard/asset-class/indian_stock" ? (
          <AssetClassClient assetClass="indian_stock" />
        ) : pathname === "/dashboard" ? (
          <DashboardClient />
        ) : pathname === "/settings" ? (
          <SettingsClient />
        ) : pathname === "/join" ? (
          <JoinPage />
        ) : (
          <UploadsRoute />
        )}
      </ConvexAppProvider>
    </TestIdentityProvider>
  );
}

const root = document.getElementById("root");

if (!root) throw new Error("Missing browser test root");

createRoot(root).render(<App />);
