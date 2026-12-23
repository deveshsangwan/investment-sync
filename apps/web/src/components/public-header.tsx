import { SignedIn, SignedOut } from "@clerk/nextjs";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";

/** Header for pages that open with or without a session. */
export function PublicHeader({
  hasSignInLink = true,
}: {
  /** Invitation pages carry their own sign-in, which keeps the invite token. */
  hasSignInLink?: boolean;
}) {
  return (
    <header className="mx-auto flex h-20 w-full max-w-[84rem] items-center justify-between gap-4 px-5 sm:px-8 lg:px-12">
      <Link
        href="/"
        aria-label="Investment Sync home"
        className="flex size-11 items-center justify-center"
      >
        <BrandMark className="size-11" />
      </Link>
      <SignedIn>
        <Button asChild size="sm" variant="outline">
          <Link href="/dashboard">Open portfolio</Link>
        </Button>
      </SignedIn>
      {hasSignInLink ? (
        <SignedOut>
          <Button asChild size="sm" variant="outline">
            <Link href="/sign-in">Sign in</Link>
          </Button>
        </SignedOut>
      ) : null}
    </header>
  );
}
