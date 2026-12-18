import { createFileRoute } from "@tanstack/react-router";
import { REFERRAL_RE } from "@/lib/booking-rules";
import { json, preflight } from "@/lib/http";

// GET /api/public/referral?code=SHA-XXXXX — is this referral code real? (Reveals nothing else.)
export const Route = createFileRoute("/api/public/referral")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => preflight(request),
      GET: async ({ request }) => {
        const code = (new URL(request.url).searchParams.get("code") ?? "").trim().toUpperCase();
        if (!REFERRAL_RE.test(code)) return json(request, { ok: true, valid: false });
        try {
          const { checkReferralCode } = await import("@/lib/server/pipeline.server");
          return json(request, { ok: true, valid: await checkReferralCode(code) });
        } catch (e) {
          console.error("referral check failed", e);
          return json(request, { ok: false, error: "SERVER_ERROR" }, 500);
        }
      },
    },
  },
});
