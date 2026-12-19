import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

// ---- environment (set BEFORE the engine is imported) ----
process.env["SUPABASE_URL"] = process.env["E2E_SUPABASE_URL"] ?? "http://127.0.0.1:3001";
process.env["SUPABASE_SERVICE_ROLE_KEY"] = (process.env["E2E_JWT"] ?? readFileSync(process.env["E2E_JWT_FILE"]!, "utf8")).trim();
Object.assign(process.env, {
  GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "x", GOOGLE_REFRESH_TOKEN: "x",
  BCL_API_TOKEN: "t", BCL_PORTAL_KEY: "p", BCL_TEST_MODE: "false", PUBLIC_SITE_URL: "https://site.test",
});
delete process.env["WHATSAPP_LIVE"];

// ---- fake Google / BCL / Gmail ----
const events = new Map<string, any>();
const sentEmails: { to: string; subject: string; html: string }[] = [];
const bclPaid = new Map<string, { amount: number; email: string }>();
const bclLinks: { order: string; amount: number }[] = [];
const waSent: { to: string; template: string; params: string[] }[] = [];
let evCounter = 0;
const realFetch = globalThis.fetch;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

vi.stubGlobal("fetch", async (input: any, init?: RequestInit) => {
  const url = String(typeof input === "string" ? input : input.url);
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "tok", expires_in: 3600 });
  if (url.startsWith("https://gmail.googleapis.com")) {
    const raw = Buffer.from(JSON.parse(String(init!.body)).raw, "base64url").toString();
    const [head, body = ""] = raw.split("\r\n\r\n");
    const headers = Object.fromEntries(head!.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
    sentEmails.push({ to: headers["to"]!, subject: headers["subject"]!, html: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") });
    return json({ id: "m" + sentEmails.length });
  }
  if (url.startsWith("https://www.googleapis.com/calendar/v3/calendars/")) {
    const u = new URL(url);
    const m = /\/events\/([^/?]+)/.exec(u.pathname);
    if (method === "POST") {
      const body = JSON.parse(String(init!.body));
      const id = `ev${++evCounter}`;
      events.set(id, { id, etag: `"1"`, ...body, attendees: [], hangoutLink: `https://meet.google.com/aaa-${id}` });
      return json(events.get(id));
    }
    if (m && method === "GET") return events.has(m[1]!) ? json(events.get(m[1]!)) : json({}, 404);
    if (m && method === "PATCH") {
      const ev = events.get(m[1]!)!;
      Object.assign(ev, JSON.parse(String(init!.body)));
      return json(ev);
    }
    if (!m && method === "GET") {
      const q = u.searchParams.get("privateExtendedProperty") ?? "";
      const [k, v] = q.split("=");
      return json({ items: [...events.values()].filter((e) => e.extendedProperties?.private?.[k!] === v) });
    }
  }
  if (url.startsWith("https://graph.facebook.com/")) {
    const b = JSON.parse(String(init!.body));
    waSent.push({ to: b.to, template: b.template.name, params: b.template.components[0].parameters.map((x: any) => x.text) });
    return json({ messages: [{ id: "wamid." + waSent.length }] });
  }
  if (url.startsWith("https://api.bcl.my/v1/payment-link")) {
    const b = JSON.parse(String(init!.body));
    bclLinks.push({ order: b.order_number, amount: b.amount });
    return json({ data: { payment_link: `https://bcl.test/pay/${b.order_number}` } });
  }
  const t = /^https:\/\/api\.bcl\.my\/v1\/transactions\/(.+)$/.exec(url);
  if (t) {
    const order = decodeURIComponent(t[1]!);
    const p = bclPaid.get(order);
    if (!p) return json({}, 404);
    return json({ data: { main_data: { order_number: order, is_paid: true, status: 3, currency: "MYR", amount: p.amount, subtotal_amount: p.amount, payer_email: p.email, status_description: "Success" } } });
  }
  if (/^https:\/\/(?!site\.test)/.test(url) && !url.startsWith("http://127.0.0.1")) throw new Error(`Unexpected external call: ${method} ${url}`);
  return realFetch(input, init);
});

const D = (iso: string) => new Date(iso);
let P: typeof import("../../src/lib/server/pipeline.server");
const input = (n: string, over: Record<string, unknown> = {}) => ({
  name: n, email: `${n.toLowerCase()}@test.com`, whatsapp: "+601" + String(Math.abs([...n].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 100000000).padStart(8, "0"),
  whatsapp_consent: true, start: "2027-01-05", months: 1, ...over,
}) as any;
async function pay(ref: string, amount: number, email: string) {
  bclPaid.set(ref, { amount, email });
  return P.verifyPayment({ reference: ref, source: "poll" });
}
const mails = (to: string, subjectPart = "") => sentEmails.filter((m) => m.to === to && m.subject.includes(subjectPart));

beforeAll(async () => { P = await import("../../src/lib/server/pipeline.server"); });

describe("cohort booking engine (real database, fake BCL/Google/Gmail)", () => {
  let aliceRef = "", aliceCode = "", bobRef = "";

  it("availability: all 3 months open, no totals exposed", async () => {
    const a = await P.getAvailability();
    expect(a.state).toBe("open");
    expect(a.months.map((m) => [m.month, m.status, m.remaining])).toEqual([[1, "open", 10], [2, "open", 10], [3, "open", 10]]);
    expect(a.starts.map((s) => [s.month, s.months])).toEqual([[1, [1, 2, 3]], [2, [1, 2]], [3, [1]]]);
    expect(a.months[2]!.dates).toEqual(["2027-03-02", "2027-03-16", "2027-03-23", "2027-03-27"]);
    expect(JSON.stringify(a)).not.toMatch(/194|261/);
    expect(a.packages.map((p) => p.per_month)).toEqual([107, 97, 87]);
  });

  it("1-month booking (Alice): RM107, BCL link for that amount, unpaid until BCL says paid", async () => {
    const r = await P.createBooking(input("Alice"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    aliceRef = r.reference;
    expect(r.amount_due).toBe(107);
    expect(r.blocks.map((b) => b.label)).toEqual(["Januari 2027"]);
    expect(bclLinks.at(-1)).toEqual({ order: aliceRef, amount: 107 });
    expect(await P.verifyPayment({ reference: aliceRef, source: "poll" })).toBe("held");
    expect(sentEmails).toHaveLength(0);
  });

  it("a paid-but-wrong-amount or wrong-payer payment is NOT confirmed", async () => {
    const r = await P.createBooking(input("Wrongamt"));
    if (!r.ok) throw new Error("setup");
    expect(await pay(r.reference, 100, "wrongamt@test.com")).toBe("needs_resolution");
    const r2 = await P.createBooking(input("Wrongpayer"));
    if (!r2.ok) throw new Error("setup");
    expect(await pay(r2.reference, 107, "someone.else@test.com")).toBe("needs_resolution");
    expect(mails("wrongamt@test.com")).toHaveLength(0);
    expect(mails("wrongpayer@test.com")).toHaveLength(0);
  });

  it("verified payment confirms, creates ONE recurring event + Meet link, emails once", async () => {
    expect(await pay(aliceRef, 107, "alice@test.com")).toBe("confirmed");
    expect(events.size).toBe(1);
    const ev = [...events.values()][0];
    expect(ev.recurrence[0]).toBe("RDATE;TZID=Asia/Kuala_Lumpur:20270112T200000,20270119T200000,20270126T200000");
    expect(ev.attendees.map((a: any) => a.email)).toEqual(["alice@test.com"]);
    const m = mails("alice@test.com");
    expect(m).toHaveLength(1);
    expect(m[0]!.subject).toContain("Confirmed");
    expect(m[0]!.html).toContain(ev.hangoutLink);
    aliceCode = /SHA-[A-Z0-9]{5}/.exec(m[0]!.html)![0];
    // duplicate verification / webhook / retry never duplicates anything
    await pay(aliceRef, 107, "alice@test.com");
    await P.fulfil((await P.getPublicBooking(aliceRef) && (await (await import("@/integrations/supabase/client.server")).supabaseAdmin.from("bookings").select("id").eq("reference", aliceRef).single()).data!.id));
    expect(events.size).toBe(1);
    expect(mails("alice@test.com")).toHaveLength(1);
    expect((await P.getPublicBooking(aliceRef))!.referral_code).toBe(aliceCode);
    expect(await P.checkReferralCode(aliceCode)).toBe(true);
    expect(await P.checkReferralCode("SHA-ZZZZZ")).toBe(false);
  });

  it("3-month booking with a friend's code: RM261 − RM10, first month link only, later links promised", async () => {
    const r = await P.createBooking(input("Bob", { months: 3, referral_code: aliceCode }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    bobRef = r.reference;
    expect([r.list_price, r.friend_discount, r.amount_due]).toEqual([261, 10, 251]);
    expect(r.blocks).toHaveLength(3);
    expect(bclLinks.at(-1)).toEqual({ order: bobRef, amount: 251 });
    expect(await pay(bobRef, 261, "bob@test.com")).toBe("needs_resolution"); // paid the list price instead of 251 → flagged
  });

  it("…then the correct amount confirms (new booking), referrer earns RM10", async () => {
    // the flagged one is parked; Bob (same student) rebooks. He may not reuse the code (not first-time any more? first booking is unconfirmed)
    const sb = (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
    await sb.from("bookings").update({ status: "cancelled" }).eq("reference", bobRef);
    const r = await P.createBooking(input("Bob", { months: 3, referral_code: aliceCode }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    bobRef = r.reference;
    expect(r.amount_due).toBe(251);
    expect(await pay(bobRef, 251, "bob@test.com")).toBe("confirmed");
    const m = mails("bob@test.com", "Confirmed");
    expect(m).toHaveLength(1);
    expect(m[0]!.html).toContain("Januari 2027");
    expect(m[0]!.html).toContain("Februari 2027");
    expect(m[0]!.html).toContain("Saturday, 30 January 2027"); // Feb link date
    expect(m[0]!.html).toContain("Saturday, 27 February 2027"); // Mar link date
    expect(m[0]!.html).not.toContain("meet.google.com/aaa-ev2"); // only ONE link at purchase
    expect(events.size).toBe(1); // Jan block event reused by both students
    expect([...events.values()][0].attendees.map((a: any) => a.email).sort()).toEqual(["alice@test.com", "bob@test.com"]);
    const { data: credits } = await sb.from("student_credits").select("*");
    expect(credits).toHaveLength(1);
    expect(Number(credits[0].amount)).toBe(10);
  });

  it("friend codes: own code, unknown code and returning students are refused", async () => {
    expect((await P.createBooking(input("Alice2", { email: "alice@test.com", referral_code: aliceCode })) as any).error).toBe("ALREADY_BOOKED");
    expect((await P.createBooking(input("Newperson", { start: "2027-02-02", referral_code: "SHA-ZZZZZ" })) as any).error).toBe("INVALID_CODE");
    const self = await P.createBooking(input("Selfie", { start: "2027-02-02", whatsapp: input("Alice").whatsapp, referral_code: aliceCode }));
    expect(self).toMatchObject({ ok: false, error: "SELF_REFERRAL" });
  });

  it("'continue your class' email: 1-month Alice gets it Wed 27 Jan, 3-month Bob does not, no repeats", async () => {
    const r = await P.runMonthEmails(D("2027-01-27T02:00:00Z"));
    expect(r).toMatchObject({ continue: 1 });
    const c = mails("alice@test.com", "Continue your Speaking Club class");
    expect(c).toHaveLength(1);
    expect(c[0]!.html).toContain("Continue class by purchasing here");
    expect(c[0]!.html).toContain("Februari 2027");
    expect(c[0]!.html).toContain("https://site.test/?m=2");
    expect(c[0]!.html).toContain(aliceCode);
    expect(mails("bob@test.com", "Continue")).toHaveLength(0);
    await P.runMonthEmails(D("2027-01-27T02:30:00Z"));
    expect(mails("alice@test.com", "Continue")).toHaveLength(1);
    // after February's first class starts, nobody gets it any more
    expect((await P.runMonthEmails(D("2027-02-02T12:00:00Z")) as any).continue).toBe(0);
  });

  it("WhatsApp renewal reminder: only the 1-month student who has not renewed, 3 days before Feb, once", async () => {
    Object.assign(process.env, { WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_LIVE: "true" });
    expect(await P.runRenewalReminders(D("2027-01-29T03:00:00Z"))).toMatchObject({ sent: 0 }); // too early
    expect(await P.runRenewalReminders(D("2027-01-30T03:00:00Z"))).toMatchObject({ sent: 1 });
    expect(waSent).toHaveLength(1);
    expect(waSent[0]).toMatchObject({ to: input("Alice").whatsapp.replace(/^\+/, ""), template: "renewal_reminder" });
    expect(waSent[0]!.params[1]).toBe("Februari 2027");
    expect(waSent[0]!.params[3]).toContain("https://site.test/?m=2");
    expect(await P.runRenewalReminders(D("2027-01-30T03:15:00Z"))).toMatchObject({ sent: 0 }); // never twice
    expect(waSent).toHaveLength(1);
    expect(await P.runRenewalReminders(D("2027-02-02T13:00:00Z"))).toMatchObject({ sent: 0 }); // Feb already started
    delete process.env["WHATSAPP_LIVE"];
  });

  it("month-link emails go out 3 days before month 2 / 3 and never twice", async () => {
    const before = sentEmails.length;
    expect((await P.runMonthEmails(D("2027-01-29T10:00:00Z"))) as any).toMatchObject({ month_links: 0 });
    expect(sentEmails.length).toBe(before);
    const r1 = await P.runMonthEmails(D("2027-01-30T02:00:00Z"));
    expect(r1).toMatchObject({ month_links: 1 });
    const feb = mails("bob@test.com", "Februari 2027 class link");
    expect(feb).toHaveLength(1);
    expect(events.size).toBe(2);
    const febEvent = [...events.values()][1];
    expect(febEvent.recurrence[0]).toBe("RDATE;TZID=Asia/Kuala_Lumpur:20270209T200000,20270216T200000,20270223T200000");
    expect(feb[0]!.html).toContain(febEvent.hangoutLink);
    expect(febEvent.attendees.map((a: any) => a.email)).toEqual(["bob@test.com"]);
    await P.runMonthEmails(D("2027-01-30T02:30:00Z")); // retry slot
    expect(mails("bob@test.com", "Februari 2027 class link")).toHaveLength(1);
    // Alice only bought January → no month link for her
    expect(mails("alice@test.com", "class link")).toHaveLength(0);

    await P.runMonthEmails(D("2027-02-27T02:00:00Z"));
    const mar = mails("bob@test.com", "Mac 2027 class link");
    expect(mar).toHaveLength(1);
    const marEvent = [...events.values()][2];
    expect(marEvent.recurrence[0]).toBe("RDATE;TZID=Asia/Kuala_Lumpur:20270316T200000,20270323T200000,20270327T200000"); // includes Saturday 27 Mar
  });

  it("Alice continues with February: referral credit takes RM10 off, then is used up", async () => {
    const r = await P.createBooking(input("Alice", { start: "2027-02-02", months: 1 }));
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect([r.list_price, r.credit_applied, r.amount_due]).toEqual([107, 10, 97]);
    expect(await pay(r.reference, 97, "alice@test.com")).toBe("confirmed");
    const sb = (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
    const { data } = await sb.from("student_credits").select("used_at, reserved_booking_id");
    expect(data[0].used_at).not.toBeNull();
    const again = await P.createBooking(input("Alice", { start: "2027-03-02", months: 1 }));
    if (!again.ok) throw new Error(JSON.stringify(again));
    expect(again.amount_due).toBe(107); // credit already used
  });

  it("capacity: 10 per month, then the month shows full and a 2-month package including it is refused", async () => {
    // January already has Alice + Bob (+ held ones); fill the rest with held bookings
    let i = 0;
    for (;;) {
      const r = await P.createBooking(input(`Cap${i++}`, { months: 1 }));
      if (!r.ok) { expect(r.error).toBe("FULL"); break; }
      if (i > 20) throw new Error("capacity not enforced");
    }
    const a = await P.getAvailability();
    expect(a.months[0]!.status).toBe("full");
    expect(a.starts.map((s) => s.month)).toEqual([2, 3]);
    const two = await P.createBooking(input("Capx", { months: 2 }));
    expect((two as any).error).toBe("FULL");
  });

  it("admin cancel removes the student from the calendar events", async () => {
    const sb = (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
    const { data: b } = await sb.from("bookings").select("id").eq("reference", bobRef).single();
    expect(await P.cancelBooking(b.id, "test")).toBe("cancelled");
    for (const ev of events.values()) expect(ev.attendees.map((a: any) => a.email)).not.toContain("bob@test.com");
  });

  it("WhatsApp stays OFF until switched on", async () => {
    expect(await P.runRenewalReminders(D("2027-01-30T03:00:00Z"))).toHaveProperty("skipped");
  });
});
