import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "uplot/dist/uPlot.min.css";
/* Bundled, not fetched from a font CDN — the same faces app/ ships as files,
 * because the machine has to work with no internet. The journal could reach
 * Google Fonts, but two ways of loading one typeface is a difference nobody
 * would notice until it mattered. Each import is the weight axis only, with
 * every subset behind a unicode-range, so a browser fetches just Latin. */
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
/* First, so the stored theme is applied and the OS listener is live before
 * anything renders. index.html has already set the attribute; this keeps it. */
import "./theme.js";
import { App } from "./App.js";

const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
