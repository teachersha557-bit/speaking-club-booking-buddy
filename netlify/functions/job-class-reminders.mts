import { runJob } from "../lib/run-job.mts";

// Every day at 2:00 PM Malaysia time (06:00 UTC), plus retries at 2:15 and 2:30.
// It only sends on class days (Tuesdays and Saturday 27 Mar), and only when WHATSAPP_LIVE=true.
export default () => runJob("class_reminders");
export const config = { schedule: "0,15,30 6 * * *" };
