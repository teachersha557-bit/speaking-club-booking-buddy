import { runJob } from "../lib/run-job.mts";

// Every day at 11:00 AM Malaysia time (03:00 UTC), plus one retry at 11:30.
//  - month-link emails: 3 days before month 2 / month 3 starts
//  - "continue your class" emails: the morning after a student's last paid month
// Each email is sent at most once per booking, so the retry is harmless.
export default () => runJob("month_emails");
export const config = { schedule: "0,30 3 * * *" };
