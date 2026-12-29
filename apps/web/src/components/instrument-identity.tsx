import { InstrumentMark } from "@/components/instrument-mark";
import type { InstrumentLogoInput } from "@/lib/instrument-logo";
import {
  BarChart3,
  Bitcoin,
  BriefcaseBusiness,
  CircleDollarSign,
  Layers3,
  ShieldCheck,
  Sprout,
  WalletCards,
} from "lucide-react";
import { labelize } from "@/lib/format";

export function AssetIcon({ assetClass }: { assetClass: string }) {
  const Icon =
    assetClass === "mutual_fund"
      ? Sprout
      : assetClass === "nps"
        ? ShieldCheck
        : assetClass === "crypto"
          ? Bitcoin
          : assetClass === "cash"
            ? WalletCards
            : assetClass === "ulip"
              ? Layers3
              : assetClass === "us_stock"
                ? CircleDollarSign
                : assetClass === "indian_stock"
                  ? BarChart3
                  : BriefcaseBusiness;

  return <Icon className="size-5" aria-hidden="true" />;
}

export function InstrumentIdentity({
  name,
  symbol,
  assetClass,
  isin,
  exchange,
  illustrative,
}: InstrumentLogoInput & {
  name: string;
  assetClass: string;
  illustrative?: boolean;
}) {
  const title = symbol ?? name;
  const subtitle = title !== name ? name : labelize(assetClass);

  return (
    <span className="mono-identity">
      <InstrumentMark
        name={name}
        symbol={symbol}
        assetClass={assetClass}
        isin={isin}
        exchange={exchange}
        illustrative={illustrative}
        variant="mono"
      />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold">{title}</span>
        <span className="mt-1 block truncate text-xs text-muted-foreground">
          {subtitle}
        </span>
      </span>
    </span>
  );
}
