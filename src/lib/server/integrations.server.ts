/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed Supabase/Google/BCL payloads */
// Server-only clients for BCL, Google Calendar, Gmail and WhatsApp.
// Never import from browser code.
//
// Each Google / WhatsApp call works in one of two modes:
//  - DIRECT (Netlify or any host): your own credentials in environment variables
//      Google:   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
//      WhatsApp: WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID
//  - LOVABLE GATEWAY (Lovable hosting): LOVABLE_API_KEY + per-connector keys.
// Direct credentials win when both are present.

const GW = "https://connector-gateway.lovable.dev";

const has = (name: string) => !!process.env[name];
function env(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not configured`);
  return v;
}

async function readJson(res: Response, label: string) {
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`${label} ${res.status}: ${text.slice(0, 500)}`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : {};
}

async function gw(connector: string, keyVar: string, path: string, init: RequestInit = {}) {
  const res = await fetch(`${GW}/${connector}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env("LOVABLE_API_KEY")}`,
      "X-Connection-Api-Key": env(keyVar),
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return readJson(res, connector);
}

// ---------------- Google (OAuth refresh token or Lovable gateway) ----------------
const googleDirect = () =>
  has("GOOGLE_CLIENT_ID") && has("GOOGLE_CLIENT_SECRET") && has("GOOGLE_REFRESH_TOKEN");
let googleToken: { value: string; exp: number } | null = null;

async function googleAccessToken(): Promise<string> {
  if (googleToken && googleToken.exp > Date.now() + 60_000) return googleToken.value;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      refresh_token: env("GOOGLE_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    }),
  });
  const j = await readJson(res, "Google token");
  googleToken = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3000) * 1000 };
  return googleToken.value;
}

async function google(api: "calendar" | "gmail", path: string, init: RequestInit = {}) {
  if (googleDirect()) {
    const base = api === "calendar" ? "https://www.googleapis.com" : "https://gmail.googleapis.com";
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${await googleAccessToken()}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    return readJson(res, `Google ${api}`);
  }
  if (!has("LOVABLE_API_KEY"))
    throw new Error(
      "Google is not connected yet (add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN as Cloudflare secrets)",
    );
  return api === "calendar"
    ? gw("google_calendar", "GOOGLE_CALENDAR_API_KEY", path, init)
    : gw("google_mail", "GOOGLE_MAIL_API_KEY", path, init);
}

/** Replace the contents of one tab of a Google Sheet (needs the Sheets permission on the Google key). */
export async function sheetsReplaceTab(
  spreadsheetId: string,
  tab: string,
  rows: (string | number)[][],
): Promise<void> {
  if (!googleDirect()) throw new Error("Google is not connected");
  const token = await googleAccessToken();
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values`;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const range = encodeURIComponent(`${tab}!A:Z`);
  const clear = await fetch(`${base}/${range}:clear`, { method: "POST", headers, body: "{}" });
  await readJson(clear, "Google Sheets clear");
  const put = await fetch(
    `${base}/${encodeURIComponent(`${tab}!A1`)}?valueInputOption=RAW`,
    { method: "PUT", headers, body: JSON.stringify({ values: rows }) },
  );
  await readJson(put, "Google Sheets write");
}

export const calendarConfigured = () =>
  googleDirect() || (has("LOVABLE_API_KEY") && has("GOOGLE_CALENDAR_API_KEY"));
export const gmailConfigured = () =>
  googleDirect() || (has("LOVABLE_API_KEY") && has("GOOGLE_MAIL_API_KEY"));

// ---------------- BCL ----------------
// Endpoints below follow BCL's public API (api.bcl.my/v1). Webhooks from BCL are
// never trusted on their own: every payment is re-checked with bclGetTransaction.
const BCL = "https://api.bcl.my/v1";
const UA = "TeacherShaSpeakingClub/1.0";
export const BCL_FORM_URL_DEFAULT = "https://teachersha.bcl.my/form/spekaing-club";

/** Can look up transactions (needed to verify any payment). */
export function bclCanVerify() {
  return has("BCL_API_TOKEN");
}
/** Can create a per-booking payment link whose order number is the booking reference. */
export function bclCanCreateLinks() {
  return (
    has("BCL_API_TOKEN") &&
    has("BCL_PORTAL_KEY") &&
    (process.env["BCL_PAYMENT_MODE"] ?? "link") !== "form"
  );
}
/** Back-compat name. */
export const bclConfigured = bclCanVerify;
/**
 * Which BCL form a booking is sent to (used when BCL_PAYMENT_MODE=form).
 *  - No discount: the fixed-price form for the package: BCL_FORM_URL_1 (RM107), _2 (RM194), _3 (RM261).
 *  - Exactly RM7 off (a friend using a code, or a referrer with one RM7 credit): the fixed RM7-off form
 *    BCL_FORM_URL_1_OFF7 / _2_OFF7 / _3_OFF7 (RM100 / RM187 / RM254).
 *  - More than RM7 off (e.g. friend code + credit, or several credits): BCL_FORM_URL_CUSTOM, a form where
 *    the student types the amount. The booking page tells them the amount. Every payment is still checked.
 * Anything not configured falls back as far as it can: custom form, then the package form, then BCL_FORM_URL.
 */
export function bclFormUrl(months?: number, listPrice?: number, price?: number) {
  const base = (m?: number) =>
    (m ? process.env[`BCL_FORM_URL_${m}`] : undefined) ||
    process.env["BCL_FORM_URL"] ||
    BCL_FORM_URL_DEFAULT;
  if (!months || listPrice === undefined || price === undefined) return base(months);
  const off = Math.round((listPrice - price) * 100);
  if (off <= 0) return base(months);
  if (off === 700) {
    const f = process.env[`BCL_FORM_URL_${months}_OFF7`];
    if (f) return f;
  }
  return process.env["BCL_FORM_URL_CUSTOM"] || base(months);
}
/** True when this link is the "type the amount yourself" form. */
export function isCustomAmountForm(url: string | null | undefined) {
  const c = process.env["BCL_FORM_URL_CUSTOM"];
  return !!url && !!c && url === c;
}
export function bclTestMode() {
  return (process.env["BCL_TEST_MODE"] ?? "true").toLowerCase() !== "false";
}

export async function bclCreatePaymentLink(p: {
  reference: string;
  name: string;
  email: string;
  phone: string;
  amount: number;
  description?: string;
}): Promise<string> {
  const res = await fetch(`${BCL}/payment-link`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env("BCL_API_TOKEN")}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": UA,
    },
    body: JSON.stringify({
      order_number: p.reference,
      amount: p.amount,
      payer_name: p.name,
      payer_email: p.email,
      payer_telephone_number: p.phone,
      portal_key: env("BCL_PORTAL_KEY"),
      let_user_choose_payment: true,
      remarks: `Teacher Sha Speaking Club ${p.description ?? ""} ${p.reference}`
        .replace(/\s+/g, " ")
        .trim(),
    }),
  });
  const j = await readJson(res, "BCL payment link");
  const link = j?.data?.payment_link;
  if (!link) throw new Error("BCL returned no payment link");
  return link;
}

export interface BclVerified {
  found: boolean;
  orderNumber: string;
  isPaid: boolean;
  status: number | null;
  currency: string | null;
  amount: number | null;
  subtotal: number | null;
  payerEmail: string | null;
  statusDescription: string | null;
  raw: unknown;
}

/** Look up one transaction directly with BCL (never trust webhooks/redirects). */
export async function bclGetTransaction(orderNumber: string): Promise<BclVerified> {
  const path = bclTestMode()
    ? `/transaction/${encodeURIComponent(orderNumber)}`
    : `/transactions/${encodeURIComponent(orderNumber)}`;
  const res = await fetch(`${BCL}${path}`, {
    headers: {
      Authorization: `Bearer ${env("BCL_API_TOKEN")}`,
      Accept: "application/json",
      "User-Agent": UA,
    },
  });
  const empty = {
    found: false,
    orderNumber,
    isPaid: false,
    status: null,
    currency: null,
    amount: null,
    subtotal: null,
    payerEmail: null,
    statusDescription: null,
  };
  if (res.status === 404) return { ...empty, raw: null };
  const j = (await readJson(res, "BCL lookup"))?.data ?? {};
  if (j.main_data) {
    const m = j.main_data;
    return {
      found: true,
      orderNumber: m.order_number,
      isPaid: !!m.is_paid,
      status: m.status ?? null,
      currency: m.currency ?? null,
      amount: Number(m.amount),
      // BCL payment links report subtotal_amount as 0; the real amount is in `amount`.
      subtotal: Number(m.subtotal_amount) > 0 ? Number(m.subtotal_amount) : Number(m.amount),
      payerEmail: m.payer_email ?? null,
      statusDescription: m.status_description ?? null,
      raw: {
        order_number: m.order_number,
        status: m.status,
        is_paid: m.is_paid,
        amount: m.amount,
        subtotal: m.subtotal_amount,
        currency: m.currency,
        bayarcash_transaction_id: m.bayarcash_transaction_id,
      },
    };
  }
  const t = j.transaction ?? {};
  // test-mode payment-link lookup: amounts only, currency is always MYR for payment links
  return {
    found: !!t.order_number,
    orderNumber: t.order_number,
    isPaid: t.status === 3 || /success|paid/i.test(j.payment_status ?? ""),
    status: t.status ?? null,
    currency: "MYR",
    amount: Number(t.amount),
    subtotal: Number(t.amount),
    payerEmail: t.payer_email ?? null,
    statusDescription: j.payment_status ?? null,
    raw: {
      order_number: t.order_number,
      status: t.status,
      amount: t.amount,
      payment_status: j.payment_status,
    },
  };
}

// ---------------- Google Calendar ----------------
const calId = () => encodeURIComponent(process.env["GOOGLE_CALENDAR_ID"] || "primary");
const CAL = () => `/calendar/v3/calendars/${calId()}/events`;

/**
 * One recurring Calendar event per MONTH block (all of the month's classes share ONE Meet link).
 * `dates` are the class dates (YYYY-MM-DD); the first is the event itself and the rest are
 * added as RDATEs, so a non-Tuesday class (e.g. Saturday 27 Mar) works too.
 */
export async function calCreateBlockEvent(blockKey: string, label: string, dates: string[]) {
  const [first, ...rest] = dates;
  if (!first) throw new Error("Block has no class dates");
  const compact = (d: string) => `${d.replace(/-/g, "")}T200000`;
  const ev = await google("calendar", `${CAL()}?conferenceDataVersion=1&sendUpdates=none`, {
    method: "POST",
    body: JSON.stringify({
      summary: `Teacher Sha Speaking Club (${label})`,
      description:
        "Kelas Speaking Hebat, 8:00–9:00 PM waktu Malaysia. One Google Meet link for all classes this month.",
      start: { dateTime: `${first}T20:00:00+08:00`, timeZone: "Asia/Kuala_Lumpur" },
      end: { dateTime: `${first}T21:00:00+08:00`, timeZone: "Asia/Kuala_Lumpur" },
      ...(rest.length
        ? { recurrence: [`RDATE;TZID=Asia/Kuala_Lumpur:${rest.map(compact).join(",")}`] }
        : {}),
      guestsCanSeeOtherGuests: false,
      guestsCanInviteOthers: false,
      extendedProperties: { private: { tscBlock: blockKey } },
      conferenceData: {
        createRequest: {
          requestId: `tsc-${blockKey}`,
          conferenceSolutionKey: { type: "hangoutsMeet" },
        },
      },
    }),
  });
  return {
    id: ev.id as string,
    meet: meetFrom(ev),
    confStatus: ev.conferenceData?.createRequest?.status?.statusCode,
  };
}
/** Find an already-created block event (protects against duplicates after a crash). */
export async function calFindBlockEvent(blockKey: string) {
  const q = new URLSearchParams({
    privateExtendedProperty: `tscBlock=${blockKey}`,
    singleEvents: "false",
  });
  const r = await google("calendar", `${CAL()}?${q}`);
  const ev = (r.items ?? []).find((e: any) => e.status !== "cancelled");
  return ev ? { id: ev.id as string, meet: meetFrom(ev) } : null;
}
export async function calGetEvent(id: string) {
  return google("calendar", `${CAL()}/${encodeURIComponent(id)}`);
}

/**
 * Add one attendee. Uses the event's ETag (If-Match) so two students being added
 * to the same class at the same moment can never overwrite each other.
 */
export async function calAddAttendee(id: string, email: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const ev = await calGetEvent(id);
    const attendees: { email: string }[] = ev.attendees ?? [];
    if (attendees.some((a) => a.email?.toLowerCase() === email.toLowerCase())) return "exists";
    try {
      await google(
        "calendar",
        `${CAL()}/${encodeURIComponent(id)}?sendUpdates=all&conferenceDataVersion=1`,
        {
          method: "PATCH",
          headers: ev.etag ? { "If-Match": ev.etag } : {},
          body: JSON.stringify({ attendees: [...attendees, { email }] }),
        },
      );
      return "added";
    } catch (e: any) {
      if (e?.status !== 412) throw e; // 412 = someone else changed the event; re-read and retry
    }
  }
  throw new Error("Calendar event kept changing; will retry");
}

export async function calRemoveAttendee(id: string, email: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const ev = await calGetEvent(id);
    const before: { email: string }[] = ev.attendees ?? [];
    const attendees = before.filter((a) => a.email?.toLowerCase() !== email.toLowerCase());
    if (attendees.length === before.length) return "absent";
    try {
      await google("calendar", `${CAL()}/${encodeURIComponent(id)}?sendUpdates=all`, {
        method: "PATCH",
        headers: ev.etag ? { "If-Match": ev.etag } : {},
        body: JSON.stringify({ attendees }),
      });
      return "removed";
    } catch (e: any) {
      if (e?.status !== 412) throw e;
    }
  }
  throw new Error("Calendar event kept changing; will retry");
}

export function meetFrom(ev: any): string | null {
  return (
    ev?.hangoutLink ??
    ev?.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === "video")?.uri ??
    null
  );
}

// ---------------- Gmail ----------------
const b64 = (s: string) =>
  btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(""));
// eslint-disable-next-line no-control-regex
const hdr = (v: string) => (/^[\x00-\x7F]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`);

export async function gmailSend(
  to: string,
  subject: string,
  html: string,
  attachments: { filename: string; mime: string; data: Uint8Array }[] = [],
) {
  if (/[\r\n]/.test(to)) throw new Error("Invalid recipient");
  const from = process.env["EMAIL_FROM"]; // optional, e.g. Teacher Sha <teachersha557@gmail.com>
  const head = [
    ...(from ? [`From: ${hdr(from)}`] : []),
    `To: ${to}`,
    `Subject: ${hdr(subject)}`,
    "MIME-Version: 1.0",
  ];
  const wrap76 = (x: string) => x.replace(/.{76}/g, "$&\r\n");
  const bytesB64 = (u: Uint8Array) => {
    let bin = "";
    for (let i = 0; i < u.length; i += 0x8000)
      bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  let raw: string;
  if (!attachments.length) {
    raw = [
      ...head,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      wrap76(b64(html)),
    ].join("\r\n");
  } else {
    const bd = "tsc_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    raw = [
      ...head,
      `Content-Type: multipart/mixed; boundary="${bd}"`,
      "",
      `--${bd}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      wrap76(b64(html)),
      ...attachments.flatMap((at) => [
        `--${bd}`,
        `Content-Type: ${at.mime}; name="${at.filename}"`,
        "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; filename="${at.filename}"`,
        "",
        wrap76(bytesB64(at.data)),
      ]),
      `--${bd}--`,
      "",
    ].join("\r\n");
  }
  const enc = b64(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return google("gmail", "/gmail/v1/users/me/messages/send", {
    method: "POST",
    body: JSON.stringify({ raw: enc }),
  });
}

// ---------------- WhatsApp (Meta Cloud API or Lovable gateway) ----------------
const waDirect = () => has("WHATSAPP_ACCESS_TOKEN") && has("WHATSAPP_PHONE_NUMBER_ID");
export const whatsappConfigured = () =>
  waDirect() || (has("LOVABLE_API_KEY") && has("WHATSAPP_API_KEY"));
/** Sends only happen after Teacher Sha switches WHATSAPP_LIVE=true (after templates are approved and tested). */
export const whatsappLive = () =>
  whatsappConfigured() && (process.env["WHATSAPP_LIVE"] ?? "").toLowerCase() === "true";

// ---------------- WhatsApp via WAHA (self-hosted, unofficial) ----------------
// WAHA runs on its own small host (e.g. a Hugging Face Space). Everything below uses plain fetch.
export const wahaConfigured = () => has("WAHA_BASE_URL") && has("WAHA_API_KEY");
/** Test mode is ON unless WAHA_TEST_MODE is exactly "false". In test mode no student is ever messaged. */
export const wahaTestMode = () => (process.env["WAHA_TEST_MODE"] ?? "true").toLowerCase() !== "false";
const wahaUrl = (path: string) => `${env("WAHA_BASE_URL").replace(/\/+$/, "")}${path}`;
const wahaHeaders = () => ({ "X-Api-Key": env("WAHA_API_KEY"), "Content-Type": "application/json" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const wahaSleep = sleep;

/** Digits only, Malaysian style: 012-345 6789 / +6012... -> 6012345789 (no plus). Null if it does not look like a phone. */
export function wahaNumber(raw: string): string | null {
  let d = raw.replace(/[\s\-().+]/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = "60" + d.slice(1);
  return /^\d{9,15}$/.test(d) ? d : null;
}

/**
 * Wakes a sleeping WAHA host and says whether WhatsApp is linked and ready.
 * Free hosts take a while to wake, so this retries for up to `maxMs` before giving up.
 */
export async function wahaWake(maxMs = 90_000): Promise<{ ready: boolean; status: string }> {
  const until = Date.now() + maxMs;
  let status = "no answer yet (host may be asleep)";
  do {
    try {
      const res = await fetch(wahaUrl("/api/sessions?all=true"), {
        headers: wahaHeaders(),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const list: any = await res.json().catch(() => null);
        const sessions = Array.isArray(list) ? list : [];
        const me = sessions.find((x: any) => x?.name === wahaSession()) ?? sessions[0];
        status = me?.status ?? "no WhatsApp session yet";
        if (status === "WORKING") return { ready: true, status };
        // Linked host but not logged in (e.g. SCAN_QR_CODE): waiting will not help.
        if (me) return { ready: false, status };
      } else status = `host answered ${res.status}`;
    } catch (e) {
      status = e instanceof Error ? e.message.slice(0, 120) : "no answer";
    }
    if (Date.now() + 5_000 < until) await sleep(5_000);
  } while (Date.now() < until);
  return { ready: false, status };
}

const wahaSession = () => process.env["WAHA_SESSION"] || "default";

export async function wahaSendText(rawNumber: string, text: string): Promise<string | undefined> {
  const number = wahaNumber(rawNumber);
  if (!number) throw new Error("Phone number does not look valid");
  const res = await fetch(wahaUrl("/api/sendText"), {
    method: "POST",
    headers: wahaHeaders(),
    body: JSON.stringify({ session: wahaSession(), chatId: `${number}@c.us`, text }),
    signal: AbortSignal.timeout(30_000),
  });
  const body: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`WAHA ${res.status}: ${JSON.stringify(body)?.slice(0, 300)}`);
  const id = body?.id;
  return typeof id === "string" ? id : (id?._serialized ?? undefined);
}

const DEFAULT_RENEWAL_TEXT =
  "Hi {name}! Remember to register to continue your Kelas Speaking Hebat classes. Only {slots_left} slots are left for {next_month}. Register to continue here: {renew_url}";

/** The message text is editable in the Cloudflare dashboard (variable RENEWAL_MESSAGE). Use \n for a new line. */
export function renewalText(v: Record<string, string | number>): string {
  const tpl = (process.env["RENEWAL_MESSAGE"] || DEFAULT_RENEWAL_TEXT).replace(/\\n/g, "\n");
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
}

export const TEMPLATE_RENEWAL = () =>
  process.env["WHATSAPP_TEMPLATE_RENEWAL"] || "renewal_reminder";

export async function waSendTemplate(
  toE164: string,
  name: string,
  params: string[],
  lang = process.env["WHATSAPP_TEMPLATE_LANG"] || "en",
) {
  const body = JSON.stringify({
    messaging_product: "whatsapp",
    to: toE164.replace(/^\+/, ""),
    type: "template",
    template: {
      name,
      language: { code: lang },
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
    },
  });
  let r: any;
  if (waDirect()) {
    const version = process.env["WHATSAPP_GRAPH_VERSION"] || "v23.0";
    const res = await fetch(
      `https://graph.facebook.com/${version}/${env("WHATSAPP_PHONE_NUMBER_ID")}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env("WHATSAPP_ACCESS_TOKEN")}`,
          "Content-Type": "application/json",
        },
        body,
      },
    );
    r = await readJson(res, "WhatsApp");
  } else {
    r = await gw("whatsapp", "WHATSAPP_API_KEY", "/messages", { method: "POST", body });
  }
  const id = r?.messages?.[0]?.id as string | undefined;
  if (!id) throw new Error("WhatsApp did not return a message id");
  return id;
}

/** Verifies Meta's X-Hub-Signature-256 header for WhatsApp webhooks. */
export async function verifyMetaSignature(
  rawBody: string,
  header: string | null,
): Promise<boolean> {
  const secret = process.env["WHATSAPP_APP_SECRET"];
  if (!secret || !header?.startsWith("sha256=")) return false;
  const { createHmac, timingSafeEqual } = await import("node:crypto");
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Which integrations are set up (shown on the admin dashboard; no secrets). */
export function integrationStatus() {
  return {
    database: has("SUPABASE_URL") && has("SUPABASE_SERVICE_ROLE_KEY"),
    bclVerify: bclCanVerify(),
    bclLinks: bclCanCreateLinks(),
    bclTestMode: bclTestMode(),
    bclFormUrl: bclFormUrl(),
    calendar: calendarConfigured(),
    gmail: gmailConfigured(),
    googleMode: googleDirect() ? "direct" : calendarConfigured() ? "lovable" : "none",
    whatsapp: whatsappConfigured(),
    whatsappLive: whatsappLive(),
    whatsappWebhook: has("WHATSAPP_APP_SECRET") && has("WHATSAPP_VERIFY_TOKEN"),
    cron: has("CRON_SECRET") || has("LOVABLE_CRON_SECRET"),
  };
}
