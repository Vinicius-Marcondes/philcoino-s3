/* Apply committed migrations, then exit.
 *
 * Run by the container on start, before the server binds. Drizzle tracks what
 * it has applied in its own table, so this is safe to run every boot and is a
 * no-op once the database is current.
 */

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "./db.js";

await migrate(db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
console.log("migrations applied");
process.exit(0);
