import { Fragment, useId } from "react";
import { SHORTCUT_LIST } from "../shortcuts";
import { Dialog } from "./ui/Dialog";

const GROUPS = ["General", "Go to", "Project"] as const;

function Keys({ keys }: { keys: string[][] }) {
  // [["g","h"]] = press g, then h; [["1"],["7"]] = 1 to 7
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs text-fg-muted">
      {keys.map((combo, i) => (
        <Fragment key={i}>
          {i > 0 && <span>{keys.length === 2 && combo[0] === "7" ? "to" : "or"}</span>}
          {combo.map((k, j) => (
            <Fragment key={j}>
              {j > 0 && <span>then</span>}
              <kbd className="inline-grid min-w-6 place-items-center rounded-md border border-line-strong bg-surface px-1.5 py-0.5 font-sans text-xs font-semibold text-fg shadow-xs">
                {k}
              </kbd>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

/** The "Keyboard shortcuts" help, opened with "?" or the sidebar button. Lazy-loaded. */
export default function ShortcutsDialog({ onClose, enabled, onToggle }: { onClose: () => void; enabled: boolean; onToggle: (on: boolean) => void }) {
  const toggleId = useId();
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} className="w-[min(36rem,calc(100vw-2rem))]">
      <div className="flex flex-col gap-5">
        {GROUPS.map((g) => (
          <section key={g} aria-labelledby={`${toggleId}-${g}`}>
            <h3 id={`${toggleId}-${g}`} className="mb-2 text-xs font-semibold uppercase tracking-wider text-fg-subtle">
              {g}
            </h3>
            <dl className="flex flex-col divide-y divide-line rounded-xl border border-line bg-surface">
              {SHORTCUT_LIST.filter((s) => s.group === g).map((s) => (
                <div key={s.label} className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                  <dt className="text-sm text-fg">{s.label}</dt>
                  <dd className="shrink-0">
                    <Keys keys={s.keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <div className="flex items-start gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
          <input
            id={toggleId}
            type="checkbox"
            checked={enabled}
            aria-describedby={`${toggleId}-note`}
            onChange={(e) => onToggle(e.target.checked)}
            className="mt-1 size-4 shrink-0 cursor-pointer accent-[var(--lb-accent)]"
          />
          <div className="text-sm leading-6">
            <label htmlFor={toggleId} className="font-medium text-fg">
              Use single-key shortcuts
            </label>
            <p id={`${toggleId}-note`} className="text-[0.8125rem] leading-5 text-fg-muted">
              Turn them off if they get in the way of speech input or other tools; <kbd className="font-sans">?</kbd> keeps opening this
              help. Shortcuts never fire while you type in a field.
            </p>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
