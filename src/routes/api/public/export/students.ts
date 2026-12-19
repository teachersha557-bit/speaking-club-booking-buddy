import { createFileRoute } from "@tanstack/react-router";

// GET /api/public/export/students?key=... — student list as CSV for Google Sheets (IMPORTDATA).
// Needs the secret EXPORT_KEY; without a matching ?key= it answers 401.
export const Route = createFileRoute("/api/public/export/students")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const key = process.env["EXPORT_KEY"] ?? "";
        const given = new URL(request.url).searchParams.get("key") ?? "";
        if (key.length < 16 || given !== key) return new Response("Unauthorized", { status: 401 });
        try {
          const { studentListCsv } = await import("@/lib/server/pipeline.server");
          return new Response(await studentListCsv(), {
            headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store" },
          });
        } catch (e) {
          console.error("students export failed", e);
          return new Response("Error", { status: 500 });
        }
      },
    },
  },
});
