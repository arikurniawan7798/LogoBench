import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "@fontsource-variable/inter";
import "./index.css";
import { applyTheme, loadTheme } from "./theme";

// The inline script in index.html already set data-theme before first paint; this also syncs the theme-color meta.
applyTheme(loadTheme());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
