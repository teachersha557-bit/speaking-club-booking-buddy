import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JOB_SCHEDULES } from "./job-schedules";

const fn = (name: string) => readFileSync(`netlify/functions/${name}.mts`, "utf8");

describe("automatic jobs", () => {
  it("checks payments every 10 minutes", () => {
    expect(JOB_SCHEDULES.payments).toBe("*/10 * * * *");
  });
  it("renewal reminders run daily at 11 AM MYT (3 AM UTC), then retry", () => {
    expect(JOB_SCHEDULES.renewal_reminders.split(" ").slice(0, 2)).toEqual(["0,15,30", "3"]);
    expect(JOB_SCHEDULES.renewal_reminders.endsWith("* * *")).toBe(true);
  });
  it("month emails run daily at 10 AM MYT (2 AM UTC), then retry", () => {
    expect(JOB_SCHEDULES.month_emails).toBe("0,30 2 * * *");
  });
  it("Netlify scheduled functions use the same schedules", () => {
    expect(fn("job-payments")).toContain(`schedule: "${JOB_SCHEDULES.payments}"`);
    expect(fn("job-renewal-reminders")).toContain(`schedule: "${JOB_SCHEDULES.renewal_reminders}"`);
    expect(fn("job-month-emails")).toContain(`schedule: "${JOB_SCHEDULES.month_emails}"`);
  });
  it("Cloudflare cron worker uses the same schedules", () => {
    const toml = readFileSync("cloudflare/cron-worker/wrangler.toml", "utf8");
    const js = readFileSync("cloudflare/cron-worker/src/index.js", "utf8");
    for (const [kind, cron] of Object.entries(JOB_SCHEDULES)) {
      expect(toml).toContain(`"${cron}"`);
      expect(js).toContain(`"${cron}": "${kind}"`);
    }
  });
});
