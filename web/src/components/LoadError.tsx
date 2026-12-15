import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { IconAlert, IconRefresh } from "./ui/icons";

/**
 * In place of content that failed to load: says what is missing and offers Retry. The error details are in the
 * ErrorBanner/toast (or the connection banner when the server is unreachable), so this stays short.
 */
export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<IconAlert />}
      title={`Couldn’t load ${what}`}
      action={
        <Button size="sm" icon={<IconRefresh className="size-4" />} onClick={onRetry}>
          Try again
        </Button>
      }
    >
      Check the message above, then try again. Nothing you saved is lost.
    </EmptyState>
  );
}
