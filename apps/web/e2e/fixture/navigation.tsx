import { useSyncExternalStore, type AnchorHTMLAttributes } from "react";
import { flushSync } from "react-dom";

const listeners = new Set<() => void>();
let pathname = window.location.pathname;

function showPage(nextPathname: string) {
  pathname = nextPathname;
  flushSync(() => listeners.forEach((listener) => listener()));
}

window.addEventListener("popstate", () => showPage(window.location.pathname));

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function pathnameOf(href: string) {
  return new URL(href, window.location.href).pathname;
}

export function usePathname() {
  return useSyncExternalStore(subscribe, () => pathname);
}

export default function Link({
  onNavigate,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { onNavigate?: () => void }) {
  return (
    <a
      {...props}
      onClick={(event) => {
        event.preventDefault();

        if (!props.href) return;

        if (onNavigate) flushSync(onNavigate);
        window.history.pushState({}, "", props.href);
        showPage(pathnameOf(props.href));
      }}
    />
  );
}

export function useRouter() {
  return {
    replace(href: string) {
      window.history.replaceState({}, "", href);
      showPage(pathnameOf(href));
    },
  };
}
