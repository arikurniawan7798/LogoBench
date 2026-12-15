import { cn } from "./ui";

/**
 * Subtle "Answered by <provider> · <model>" label for AI results (fresh or cached). Renders nothing when the result
 * predates attribution. Plain React text only: the names come from the server.
 */
export default function AnsweredBy({ provider, model, className }: { provider?: string; model?: string; className?: string }) {
  if (!provider) return null;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 rounded-full border border-line bg-subtle px-2 py-0.5 text-xs leading-5 text-fg-muted",
        className,
      )}
      data-testid="answered-by"
    >
      <span>Answered by</span>{" "}
      <span className="font-medium text-fg">{provider}</span>
      {model && (
        <>
          {" "}
          <span aria-hidden="true">·</span> <span className="sr-only">model</span>{" "}
          <span className="min-w-0 break-all font-mono text-[0.6875rem]">{model}</span>
        </>
      )}
    </span>
  );
}
