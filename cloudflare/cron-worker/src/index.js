// Calls the booking engine's protected job endpoint. All job logic lives in the engine.
const KINDS = {
  "*/10 * * * *": "payments", // every 10 minutes
  "0,30 3 * * *": "month_emails", // 11:00 AM and 11:30 AM Malaysia time
  "0,15,30 3 * * *": "renewal_reminders", // 11:00, 11:15, 11:30 AM Malaysia time
};

async function run(kind, env) {
  if (!env.ENGINE_URL || !env.CRON_SECRET) {
    console.error(`[${kind}] ENGINE_URL or CRON_SECRET missing; job skipped`);
    return;
  }
  const res = await fetch(`${env.ENGINE_URL.replace(/\/+$/, "")}/api/public/jobs/automation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CRON_SECRET}` },
    body: JSON.stringify({ kind }),
  });
  console.log(`[${kind}] ${res.status} ${(await res.text()).slice(0, 500)}`);
}

export default {
  async scheduled(event, env, ctx) {
    const kind = KINDS[event.cron];
    if (!kind) {
      console.error(`Unknown cron "${event.cron}"`);
      return;
    }
    ctx.waitUntil(run(kind, env));
  },
};
