import { useSyncExternalStore, type AnchorHTMLAttributes } from "react";
import { flushSync } from "react-dom";

const listeners = new Set<() => void>();
let pathname = window.location.pathname;

// Next renders the new page before it changes the address, so do the same.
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

export default function Link(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...props}
      onClick={(event) => {
        event.preventDefault();

        if (!props.href) return;

        showPage(pathnameOf(props.href));
        window.history.pushState({}, "", props.href);
      }}
    />
  );
}

export function useRouter() {
  return {
    replace(href: string) {
      showPage(pathnameOf(href));
      window.history.replaceState({}, "", href);
    },
  };
}
