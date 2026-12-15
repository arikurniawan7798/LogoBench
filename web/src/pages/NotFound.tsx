import { href } from "../router";
import { ButtonLink, IconCompass } from "../components/ui";

/** Any address that matches no page. */
export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-4 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-accent-soft text-accent-text [&_svg]:size-6">
        <IconCompass />
      </span>
      <p className="text-sm font-semibold tabular-nums text-accent-text">404</p>
      <h1 className="text-2xl font-semibold tracking-tight text-fg">Page not found</h1>
      <p className="text-[0.9375rem] leading-relaxed text-fg-muted">
        That address does not match any page in LogoBench. The link may be mistyped, or it pointed at something that no longer
        exists.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <ButtonLink href={href.home()} variant="primary">
          Back to your logos
        </ButtonLink>
        <ButtonLink href={href.compare()}>Compare logos</ButtonLink>
      </div>
    </div>
  );
}
