import { runJob } from "../lib/run-job.mts";

// Every day at 11:00 AM Malaysia time (03:00 UTC), plus retries at 11:15 and 11:30.
// Sends the WhatsApp renewal reminder 3 days before a month starts, only to students who have not booked it,
// and only when WHATSAPP_LIVE=true. Class-day reminders are posted by Teacher Sha in the group chat.
export default () => runJob("renewal_reminders");
export const config = { schedule: "0,15,30 3 * * *" };
