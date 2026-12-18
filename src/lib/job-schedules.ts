// Schedules are UTC; Malaysia is UTC+8 year-round.
// On Netlify these are set in netlify/functions/job-*.mts (kept in sync by a test).
export const JOB_SCHEDULES = {
  payments: "*/10 * * * *",
  class_reminders: "0,15,30 6 * * *", // every day 2:00 PM MYT + retries at 2:15 / 2:30 (only sends on class days)
  month_emails: "0,30 2 * * *", // every day 10:00 AM MYT + retry at 10:30 (month links, "continue" emails)
} as const;
