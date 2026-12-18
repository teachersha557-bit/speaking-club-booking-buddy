import { createFileRoute } from "@tanstack/react-router";
import { json, preflight } from "@/lib/http";

// GET /api/public/availability — the cohort's months, seats left, and which packages can be started.
export const Route = createFileRoute("/api/public/availability")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => preflight(request),
      GET: async ({ request }) => {
        try {
          const { getAvailability } = await import("@/lib/server/pipeline.server");
          return json(request, { ok: true, ...(await getAvailability()) }, 200, {
            "Cache-Control": "public, max-age=30",
          });
        } catch (e) {
          console.error("availability failed", e);
          return json(request, { ok: false, error: "SERVER_ERROR" }, 500);
        }
      },
    },
  },
});
