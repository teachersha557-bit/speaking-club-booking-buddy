import { describe, expect, it } from "vitest";
import {
  REF_RE,
  bookingInput,
  extractReferences,
  generateReference,
  normaliseDate,
} from "./booking-rules";

describe("booking references", () => {
  it("generates TSC-XXXXXX references", () => {
    for (let i = 0; i < 200; i++) expect(generateReference()).toMatch(REF_RE);
  });
  it("finds references anywhere in a webhook body, de-duplicated and upper-cased", () => {
    expect(
      extractReferences('{"remarks":"tsc-a48d85 paid","ref":"TSC-A48D85","x":"TSC-ZZZZZZ9"}'),
    ).toEqual(["TSC-A48D85"]);
    expect(extractReferences("order_number=TSC-B2C3D4&status=3")).toEqual(["TSC-B2C3D4"]);
    expect(extractReferences("nothing here")).toEqual([]);
  });
});

describe("booking input", () => {
  const ok = {
    name: "Aisyah",
    email: " Aisyah@Gmail.com ",
    whatsapp: "012-345 6789",
    start: "20270105",
    months: 1,
  };
  it("normalises email, phone and the compact start date from the booking URL", () => {
    const r = bookingInput.parse({ ...ok, whatsapp_consent: "on" });
    expect(r).toMatchObject({
      email: "aisyah@gmail.com",
      whatsapp: "+60123456789",
      start: "2027-01-05",
      whatsapp_consent: true,
      months: 1,
    });
  });
  it("consent defaults to false", () => {
    expect(bookingInput.parse(ok).whatsapp_consent).toBe(false);
  });
  it("rejects bad phone, email and dates", () => {
    expect(bookingInput.safeParse({ ...ok, whatsapp: "abc" }).success).toBe(false);
    expect(bookingInput.safeParse({ ...ok, email: "nope" }).success).toBe(false);
    expect(bookingInput.safeParse({ ...ok, start: "10/11/2026" }).success).toBe(false);
    expect(normaliseDate("2027-01-05")).toBe("2027-01-05");
  });
  it("only accepts 1, 2 or 3 months", () => {
    expect(bookingInput.parse({ ...ok, months: "3" }).months).toBe(3);
    for (const bad of [0, 4, "x", undefined])
      expect(bookingInput.safeParse({ ...ok, months: bad }).success).toBe(false);
  });
  it("referral code is optional, upper-cased and validated", () => {
    expect(bookingInput.parse({ ...ok, referral_code: " sha-4f7kq " }).referral_code).toBe(
      "SHA-4F7KQ",
    );
    expect(bookingInput.parse({ ...ok, referral_code: "" }).referral_code).toBeUndefined();
    expect(bookingInput.safeParse({ ...ok, referral_code: "HELLO" }).success).toBe(false);
  });
  it("accepts the site's own reference and rejects malformed ones", () => {
    expect(bookingInput.parse({ ...ok, reference: "tsc-a48d85" }).reference).toBe("TSC-A48D85");
    expect(bookingInput.safeParse({ ...ok, reference: "TSC-1" }).success).toBe(false);
  });
});

import { afterEach, describe as d2, expect as e2, it as i2 } from "vitest";
import { bclFormUrl, BCL_FORM_URL_DEFAULT } from "./server/integrations.server";

d2("bclFormUrl per package", () => {
  const keys = ["BCL_FORM_URL", "BCL_FORM_URL_1", "BCL_FORM_URL_2", "BCL_FORM_URL_1_OFF7"];
  afterEach(() => keys.forEach((k) => delete process.env[k]));
  i2("uses the package form, the RM7-off form when exactly RM7 cheaper, and falls back", () => {
    process.env["BCL_FORM_URL_1"] = "https://x/one";
    process.env["BCL_FORM_URL_1_OFF7"] = "https://x/one-off";
    e2(bclFormUrl(1, 107, 107)).toBe("https://x/one");
    e2(bclFormUrl(1, 107, 100, 7, 0)).toBe("https://x/one-off");
    e2(bclFormUrl(1, 107, 90)).toBe("https://x/one");
    e2(bclFormUrl(2, 194, 194)).toBe(BCL_FORM_URL_DEFAULT);
    process.env["BCL_FORM_URL"] = "https://x/single";
    e2(bclFormUrl(3, 261, 261)).toBe("https://x/single");
  });
});

d2("bclFormUrl discounts", () => {
  const keys = [
    "BCL_FORM_URL",
    "BCL_FORM_URL_1",
    "BCL_FORM_URL_2",
    "BCL_FORM_URL_2_OFF7",
    "BCL_FORM_URL_CUSTOM",
  ];
  afterEach(() => keys.forEach((k) => delete process.env[k]));
  i2(
    "RM7 off -> OFF7 form; other discounts -> custom-amount form; none -> package form",
    async () => {
      const { isCustomAmountForm } = await import("./server/integrations.server");
      process.env["BCL_FORM_URL_2"] = "https://x/two";
      process.env["BCL_FORM_URL_2_OFF7"] = "https://x/two-off";
      process.env["BCL_FORM_URL_CUSTOM"] = "https://x/custom";
      e2(bclFormUrl(2, 194, 194)).toBe("https://x/two");
      e2(bclFormUrl(2, 194, 187, 7, 0)).toBe("https://x/two-off"); // friend with a code
      e2(bclFormUrl(2, 194, 187, 0, 7)).toBe("https://x/custom"); // referrer using credit
      e2(bclFormUrl(2, 194, 180)).toBe("https://x/custom"); // RM14 off (friend + credit)
      e2(isCustomAmountForm("https://x/custom")).toBe(true);
      e2(isCustomAmountForm("https://x/two")).toBe(false);
      delete process.env["BCL_FORM_URL_2_OFF7"];
      e2(bclFormUrl(2, 194, 187, 7, 0)).toBe("https://x/custom"); // no OFF7 form -> type-the-amount form
    },
  );
});
