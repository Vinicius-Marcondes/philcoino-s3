/* Set the password from a shell: the way back in when the reset email cannot be.
 *
 *     bun run set-password                              (asks twice, no echo)
 *     docker compose exec app bun run set-password      (on the host)
 *     printf '%s\n' "$NEW" | bun run set-password       (piped: read once)
 *
 * Signs every browser out, exactly like a reset from the page, because it bumps
 * the same epoch — and the server reads that epoch per request, so the running
 * process notices without a restart. The account must already exist: the
 * server creates it on its first boot.
 */

import { MIN_PASSWORD, setPassword } from "./auth.js";

async function readHidden(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let out = "";
  try {
    for await (const chunk of process.stdin) {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") return out;
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        out = ch === "\u007f" ? out.slice(0, -1) : out + ch;
      }
    }
    return out;
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write("\n");
  }
}

let password: string;
if (process.stdin.isTTY) {
  password = await readHidden("new password: ");
  if ((await readHidden("again: ")) !== password) {
    console.error("the two did not match; nothing changed");
    process.exit(1);
  }
} else {
  password = (await Bun.stdin.text()).split("\n")[0] ?? "";
}

if (password.length < MIN_PASSWORD) {
  console.error(`at least ${MIN_PASSWORD} characters; nothing changed`);
  process.exit(1);
}

await setPassword(password);
console.log("password set; every browser is signed out");
process.exit(0);
