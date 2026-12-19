import { describe, expect, it } from "vitest";
import { renewalText, wahaNumber } from "./server/integrations.server";

describe("WAHA helpers", () => {
  it("cleans Malaysian phone numbers", () => {
    expect(wahaNumber("012-345 6789")).toBe("60123456789");
    expect(wahaNumber("+6012 345 6789")).toBe("60123456789");
    expect(wahaNumber("0060123456789")).toBe("60123456789");
    expect(wahaNumber("abc")).toBeNull();
  });
  it("fills in the message text", () => {
    process.env["RENEWAL_MESSAGE"] = "Hi {name}, {slots_left} left.\\nGo: {renew_url} {unknown}";
    expect(renewalText({ name: "Aina", slots_left: 4, renew_url: "https://x" })).toBe(
      "Hi Aina, 4 left.\nGo: https://x {unknown}",
    );
    delete process.env["RENEWAL_MESSAGE"];
  });
});
