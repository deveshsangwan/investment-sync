import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Join a household",
  description: "Accept a private invitation to view a shared portfolio.",
};

export default function JoinLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
