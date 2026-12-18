import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JOB_SCHEDULES } from "./job-schedules";

const fn = (name: string) => readFileSync(`netlify/functions/${name}.mts`, "utf8");

describe("automatic jobs", () => {
  it("checks payments every 10 minutes", () => {
    expect(JOB_SCHEDULES.payments).toBe("*/10 * * * *");
  });
  it("class reminders run daily at 2 PM MYT (6 AM UTC), then retry", () => {
    expect(JOB_SCHEDULES.class_reminders.split(" ").slice(0, 2)).toEqual(["0,15,30", "6"]);
    expect(JOB_SCHEDULES.class_reminders.endsWith("* * *")).toBe(true);
  });
  it("month emails run daily at 10 AM MYT (2 AM UTC), then retry", () => {
    expect(JOB_SCHEDULES.month_emails).toBe("0,30 2 * * *");
  });
  it("Netlify scheduled functions use the same schedules", () => {
    expect(fn("job-payments")).toContain(`schedule: "${JOB_SCHEDULES.payments}"`);
    expect(fn("job-class-reminders")).toContain(`schedule: "${JOB_SCHEDULES.class_reminders}"`);
    expect(fn("job-month-emails")).toContain(`schedule: "${JOB_SCHEDULES.month_emails}"`);
  });
});
