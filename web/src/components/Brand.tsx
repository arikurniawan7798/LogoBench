import symbol64 from "../assets/brand/symbol-64.png";
import symbol128 from "../assets/brand/symbol-128.png";
import wordmarkLight300 from "../assets/brand/wordmark-light-300.png";
import wordmarkLight600 from "../assets/brand/wordmark-light-600.png";
import wordmarkDark300 from "../assets/brand/wordmark-dark-300.png";
import wordmarkDark600 from "../assets/brand/wordmark-dark-600.png";
import { cn } from "./ui/cn";

/*
 * The LogoBench logo. The images are decorative (alt=""): the link or heading around them carries the name
 * "LogoBench" once, as text, so it survives every theme and the icon rail, where the wordmark is hidden.
 */

/** Width of the landscape logo (symbol + wordmark) for a given height; the trimmed artwork is 3436 x 897. */
export const wordmarkWidth = (height: number) => Math.round((height * 3436) / 897);

/** The faceted-pyramid symbol on its own, for tight spots (icon rail, mobile top bar). */
export function BrandSymbol({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <img
      src={symbol64}
      srcSet={`${symbol64} 64w, ${symbol128} 128w`}
      sizes={`${size}px`}
      width={size}
      height={size}
      alt=""
      decoding="async"
      draggable={false}
      data-brand="symbol"
      className={cn("shrink-0 select-none", className)}
    />
  );
}

/**
 * Symbol + "Logobench" wordmark. Both colourways are in the page and the theme's dark variant shows one of them
 * (dark purple lettering on light surfaces, white lettering on dark ones), so Light, Dark and Auto all switch
 * with no script and no flash.
 */
export function BrandWordmark({ height = 30, className }: { height?: number; className?: string }) {
  const width = wordmarkWidth(height);
  const common = {
    width,
    height,
    alt: "",
    decoding: "async" as const,
    draggable: false,
    sizes: `${width}px`,
  };
  return (
    <span className={cn("block shrink-0 select-none", className)} style={{ width, height }}>
      <img
        {...common}
        src={wordmarkLight300}
        srcSet={`${wordmarkLight300} 300w, ${wordmarkLight600} 600w`}
        data-brand="wordmark-light"
        className="block dark:hidden"
      />
      <img
        {...common}
        src={wordmarkDark300}
        srcSet={`${wordmarkDark300} 300w, ${wordmarkDark600} 600w`}
        data-brand="wordmark-dark"
        className="hidden dark:block"
      />
    </span>
  );
}
