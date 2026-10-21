import { execFileSync } from "node:child_process";

/** Superuser access to the DISPOSABLE local database, for seeding synthetic rows and reading back results.
 *  Refuses anything that is not loopback. */
export function psql(sql: string): string {
  const url = process.env.E2E_DB_SUPER_URL;
  if (!url) throw new Error("E2E_DB_SUPER_URL not set");
  if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("E2E seeding refuses a non-loopback database");
  return execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-tAqc", sql], { encoding: "utf8" }).trim();
}

export const tenantId = (slug: string) => psql(`select id from tenants where slug='${slug}'`);
