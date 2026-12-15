import { useSyncExternalStore } from "react";

/**
 * One polite live region for app-level announcements (the page title after navigation, a theme change from the
 * keyboard). The text is cleared first and set a moment later, so repeating the same message is announced again.
 */
let message = "";
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of [...listeners]) l();
};

export function announce(text: string): void {
  if (timer) clearTimeout(timer);
  message = "";
  emit();
  timer = setTimeout(() => {
    message = text;
    emit();
  }, 50);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function LiveAnnouncer() {
  const text = useSyncExternalStore(subscribe, () => message);
  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="announcer">
      {text}
    </div>
  );
}
