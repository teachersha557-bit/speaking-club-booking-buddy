import { createFileRoute } from "@tanstack/react-router";

// Manual trigger for the WAHA WhatsApp sender. Protected by the X-Manual-Trigger header
// (must equal the MANUAL_TRIGGER_KEY secret set in Cloudflare).
//   POST ?action=status  -> is WAHA awake and logged in?
//   POST ?action=test    -> sends ONE sample message to WAHA_TEST_NUMBER only
//   POST ?action=payments -> checks BCL for unpaid bookings now and confirms paid ones (same as the 10-minute timer)
//   POST ?action=run     -> runs the renewal reminders now (still sends nothing to students while WAHA_TEST_MODE is not "false")
async function authorised(request: Request) {
  const key = process.env["MANUAL_TRIGGER_KEY"] ?? "";
  const given = request.headers.get("x-manual-trigger") ?? "";
  if (key.length < 16 || !given) return false;
  const { createHash, timingSafeEqual } = await import("node:crypto");
  const d = (v: string) => createHash("sha256").update(v, "utf8").digest();
  return timingSafeEqual(d(given), d(key));
}

export const Route = createFileRoute("/api/public/whatsapp/trigger")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await authorised(request))) return new Response("Unauthorized", { status: 401 });
        const action = new URL(request.url).searchParams.get("action") ?? "status";
        try {
          if (action === "payments") {
            // Same job the 10-minute timer runs: check BCL for held bookings and confirm paid ones.
            const p = await import("@/lib/server/pipeline.server");
            return Response.json({ ok: true, ...(await p.runTick()) });
          }
          const i = await import("@/lib/server/integrations.server");
          if (!i.wahaConfigured())
            return Response.json({ ok: false, error: "WAHA_BASE_URL / WAHA_API_KEY are not set" }, { status: 400 });
          if (action === "status") {
            return Response.json({ ok: true, test_mode: i.wahaTestMode(), ...(await i.wahaWake()) });
          }
          if (action === "test") {
            const to = process.env["WAHA_TEST_NUMBER"] ?? "";
            if (!i.wahaNumber(to))
              return Response.json({ ok: false, error: "WAHA_TEST_NUMBER is not set to a valid number" }, { status: 400 });
            const w = await i.wahaWake();
            if (!w.ready) return Response.json({ ok: false, waiting: w.status }, { status: 503 });
            const id = await i.wahaSendText(
              to,
              `[TEST] ${i.renewalText({ name: "Test Student", slots_left: 3, next_month: "February", first_class: "Tue 2 Feb 2027", renew_url: "https://example.com/register" })}`,
            );
            return Response.json({ ok: true, sent_to: "test number only", id });
          }
          if (action === "run") {
            const p = await import("@/lib/server/pipeline.server");
            return Response.json({ ok: true, ...(await p.runRenewalReminders()) });
          }
          return Response.json({ ok: false, error: "action must be status, test or run" }, { status: 400 });
        } catch (e) {
          console.error("whatsapp trigger", e);
          return Response.json({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : "failed" }, { status: 500 });
        }
      },
    },
  },
});
