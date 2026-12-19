// Schedules are UTC; Malaysia is UTC+8 year-round.
// On Netlify these are set in netlify/functions/job-*.mts; on Cloudflare in cloudflare/cron-worker (both kept in sync by a test).
export const JOB_SCHEDULES = {
  payments: "*/10 * * * *",
  renewal_reminders: "0,15,30 3 * * *", // every day 11:00 AM MYT + retries at 11:15 / 11:30 (WhatsApp renewal reminders)
  month_emails: "0,30 3 * * *", // every day 11:00 AM MYT + retry at 11:30 (month links, "continue" emails)
} as const;
