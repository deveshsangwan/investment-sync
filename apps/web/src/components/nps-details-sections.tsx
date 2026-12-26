"use client";

import { useAmountFormatters } from "@/components/amounts";

import type { NpsDetails } from "@investment-sync/importers";
import { FileSpreadsheet, ReceiptText } from "lucide-react";
import { EmptyState, SectionCard } from "@/components/portfolio-ui";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatDate,
  formatPercent,
  formatQuantity,
  npsSchemeLabel,
} from "@/lib/format";

export function NpsDetailsSections({
  details,
  currency,
  totalValue,
}: {
  details: NpsDetails;
  currency: string;
  totalValue: number;
}) {
  const { formatCurrency, formatUnitPrice } = useAmountFormatters();

  return (
    <>
      <SectionCard
        title="NPS allocation"
        description="Tier I schemes as reported by the NPS portal."
        className="mt-8"
      >
        <div className="hidden md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Scheme</TableHead>
                <TableHead>Fund manager</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead className="text-right">Weight</TableHead>
                <TableHead className="text-right">Units</TableHead>
                <TableHead className="text-right">NAV</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {details.schemes.map((scheme) => (
                <TableRow key={scheme.code}>
                  <TableCell className="font-medium">
                    {npsSchemeLabel(scheme.code)}
                  </TableCell>
                  <TableCell>{scheme.fundManager ?? "N/A"}</TableCell>
                  <TableCell className="number text-right font-semibold">
                    {formatCurrency(scheme.currentValue, currency)}
                  </TableCell>
                  <TableCell className="number text-right">
                    {formatPercent(
                      schemeWeight(scheme.currentValue, totalValue),
                    )}
                  </TableCell>
                  <TableCell className="number text-right">
                    {formatQuantity(scheme.units)}
                  </TableCell>
                  <TableCell className="number text-right">
                    {formatUnitPrice(scheme.nav, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <div className="grid gap-3 md:hidden">
          {details.schemes.map((scheme) => (
            <div
              key={scheme.code}
              className="rounded-lg border border-border/60 bg-muted/30 p-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-semibold">{npsSchemeLabel(scheme.code)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {scheme.fundManager ?? scheme.sourceName}
                  </p>
                </div>
                <p className="number font-semibold">
                  {formatCurrency(scheme.currentValue, currency)}
                </p>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                {formatPercent(schemeWeight(scheme.currentValue, totalValue))}
                {" · "}
                {formatQuantity(scheme.units)} units · NAV{" "}
                {formatUnitPrice(scheme.nav, currency)}
              </p>
            </div>
          ))}
        </div>
      </SectionCard>

      <section className="mt-4 grid gap-4 xl:grid-cols-2">
        <SectionCard title="Contributions and redemptions">
          {details.contributionEvents.length === 0 ? (
            <EmptyState
              icon={FileSpreadsheet}
              title="No contributions or redemptions"
              description="None appear in this statement."
            />
          ) : (
            <div className="divide-y">
              {details.contributionEvents.map((event, index) => (
                <div
                  key={`${event.date}-${index}`}
                  className="grid grid-cols-2 gap-3 py-3 first:pt-0 last:pb-0 sm:grid-cols-4"
                >
                  <div>
                    <p className="text-xs capitalize text-muted-foreground">
                      {event.type}
                    </p>
                    <p className="mt-1 text-sm font-medium">
                      {formatDate(event.date)}
                    </p>
                  </div>
                  <NpsAmount
                    label="Employee"
                    value={event.employeeAmount}
                    currency={currency}
                  />
                  <NpsAmount
                    label="Employer"
                    value={event.employerAmount}
                    currency={currency}
                  />
                  <NpsAmount
                    label="Total"
                    value={event.totalAmount}
                    currency={currency}
                  />
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Statement activity"
          description="May not be the complete account history."
        >
          {details.activities.length === 0 ? (
            <EmptyState icon={ReceiptText} title="No statement activity" />
          ) : (
            <div className="divide-y">
              {details.activities.map((activity, index) => (
                <div
                  key={`${activity.schemeCode}-${activity.date}-${index}`}
                  className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                >
                  <div>
                    <p className="font-medium">{activity.description}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {npsSchemeLabel(activity.schemeCode)} ·{" "}
                      {formatDate(activity.date)}
                      {activity.units !== undefined
                        ? ` · ${formatQuantity(activity.units)} units`
                        : ""}
                    </p>
                  </div>
                  <p className="number shrink-0 font-semibold">
                    {activity.amount === undefined
                      ? "N/A"
                      : formatCurrency(activity.amount, currency)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </section>
    </>
  );
}

function schemeWeight(value: number, totalValue: number) {
  return Number.isFinite(totalValue) && totalValue > 0
    ? (value / totalValue) * 100
    : undefined;
}

function NpsAmount({
  label,
  value,
  currency,
}: {
  label: string;
  value: number;
  currency: string;
}) {
  const { formatCurrency } = useAmountFormatters();

  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="number mt-1 text-sm font-semibold">
        {formatCurrency(value, currency)}
      </p>
    </div>
  );
}
