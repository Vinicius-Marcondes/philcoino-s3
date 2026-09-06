import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";

const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") {
  /* Fail at boot rather than on the first query. A server that starts, serves
   * the SPA, and then answers 500 to everything looks like a client bug. */
  throw new Error("DATABASE_URL is not set — see journal/.env.example");
}

export const db = drizzle(url, { schema });
export { schema };
