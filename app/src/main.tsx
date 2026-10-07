import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import "./index.css";
/* Before anything renders, so the stored theme is applied and the OS listener
 * is live. index.html has already set the attribute; this keeps it. */
import "./theme";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

/* StrictMode double-invokes effects in development, which means the socket is
 * opened, dropped and reopened on every mount. That is left on deliberately:
 * the store is written to survive exactly that (connect() closes any existing
 * socket, and onclose ignores a socket it has been superseded by), so the noise
 * is a standing test of the reconnect path rather than something to silence. */
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
