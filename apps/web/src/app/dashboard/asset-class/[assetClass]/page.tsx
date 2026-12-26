import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { parseAssetClass } from "@/lib/asset-classes";
import { labelize } from "@/lib/format";
import { AssetClassClient } from "./asset-class-client";

interface AssetClassPageProps {
  params: Promise<{ assetClass: string }>;
}

export async function generateMetadata({
  params,
}: AssetClassPageProps): Promise<Metadata> {
  const assetClass = await readAssetClass(params);

  return { title: assetClass ? labelize(assetClass) : "Page not found" };
}

export default async function AssetClassPage({ params }: AssetClassPageProps) {
  const parsedAssetClass = await readAssetClass(params);

  if (!parsedAssetClass) {
    notFound();
  }

  return <AssetClassClient assetClass={parsedAssetClass} />;
}

async function readAssetClass(params: AssetClassPageProps["params"]) {
  const { assetClass } = await params;

  return parseAssetClass(decodeURIComponent(assetClass));
}
