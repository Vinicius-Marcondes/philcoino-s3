/* Boot: make sure the account exists, then serve. The app itself is in
 * app.ts, so tests can drive it without binding a port or seeding anything. */

import { ensureAccount } from "./auth.js";
import { BASE, handle } from "./app.js";

/* Before binding, so a first boot without JOURNAL_PASSWORD and JOURNAL_EMAIL
 * fails here, loudly, instead of serving a login nobody can pass. */
await ensureAccount();

const port = Number(process.env["PORT"] ?? 3000);
console.log(`journal listening on :${port}${BASE === "" ? "" : `, served under ${BASE}`}`);

export default { port, fetch: handle, idleTimeout: 60 };
