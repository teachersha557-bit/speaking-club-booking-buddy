import { afterEach, expect, it, vi } from "vitest";
import { bclGetTransaction } from "./server/integrations.server";

afterEach(() => vi.unstubAllGlobals());

it("uses amount when BCL reports subtotal_amount as 0 (payment links)", async () => {
  process.env["BCL_API_TOKEN"] = "x";
  process.env["BCL_TEST_MODE"] = "false";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            main_data: {
              order_number: "TSC-X",
              is_paid: true,
              status: 3,
              currency: "MYR",
              amount: 254,
              subtotal_amount: 0,
              payer_email: "a@b.c",
              status_description: "Successful",
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ),
  );
  const t = await bclGetTransaction("TSC-X");
  expect(t.subtotal).toBe(254);
});
