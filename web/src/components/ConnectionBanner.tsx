import { useEffect, useState } from "react";
import { pingServer, useServerReachable } from "../connection";
import { Button } from "./ui/Button";
import { IconWifiOff } from "./ui/icons";

const AUTO_RETRY_MS = 5000;

/**
 * One persistent notice while the LogoBench server does not answer (it stopped, the network dropped, the demo host is
 * waking up). It retries on its own every few seconds and on "Retry", and disappears as soon as the server answers.
 * Error toasts for unreachable-server failures are suppressed meanwhile, so an outage is not a pile of toasts.
 */
export function ConnectionBanner() {
  const reachable = useServerReachable();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (reachable) return;
    const timer = setInterval(() => void pingServer(), AUTO_RETRY_MS);
    const onOnline = () => void pingServer();
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [reachable]);

  if (reachable) return null;
  return (
    <div role="alert" className="border-b border-danger-line bg-danger-soft">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-sm sm:px-6 lg:px-8">
        <IconWifiOff className="size-4 shrink-0 text-danger" />
        <p className="min-w-0 flex-1 leading-5 text-fg">
          <span className="font-semibold">Can&rsquo;t reach the LogoBench server.</span>{" "}
          <span className="text-fg-muted">Check that it is still running; this page retries on its own.</span>
        </p>
        <Button
          size="sm"
          loading={checking}
          loadingText="Checking…"
          onClick={async () => {
            setChecking(true);
            try {
              await pingServer();
            } finally {
              setChecking(false);
            }
          }}
        >
          Retry now
        </Button>
      </div>
    </div>
  );
}
