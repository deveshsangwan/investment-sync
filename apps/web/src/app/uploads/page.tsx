import type { Metadata } from "next";
import { UploadsRoute } from "./uploads-client";

export const metadata: Metadata = {
  title: "Imports",
  description: "Import portfolio statements and review past imports.",
};

export default function UploadsPage() {
  return <UploadsRoute />;
}
