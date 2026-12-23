/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed Supabase/Google/BCL payloads */
// Booking engine: packages (1-3 monthly blocks), payment verification, calendar,
// email, WhatsApp. Every step is idempotent so cron retries, duplicate webhooks
// and admin retries are safe.
//
// Model: a cohort has up to 3 MONTH BLOCKS of 4 classes. Everyone in a block attends
// all of its classes, so seats (10) are counted per block and each block has ONE
// Google Calendar event / Meet link. A booking covers 1-3 consecutive blocks, paid upfront.
import {
  bclCanCreateLinks,
  sheetsReplaceTab,
  bclCanVerify,
  bclCreatePaymentLink,
  bclFormUrl,
  isCustomAmountForm,
  bclGetTransaction,
  calAddAttendee,
  calCreateBlockEvent,
  calFindBlockEvent,
  calGetEvent,
  calRemoveAttendee,
  calendarConfigured,
  gmailConfigured,
  gmailSend,
  meetFrom,
  TEMPLATE_RENEWAL,
  waSendTemplate,
  wahaConfigured,
  wahaSendText,
  wahaSleep,
  wahaTestMode,
  wahaWake,
  renewalText,
  whatsappLive,
} from "./integrations.server";
import {
  continueDate,
  continueDue,
  fmtEn,
  fmtMoney,
  fmtMs,
  monthLinkDue,
  mytParts,
  toCompact,
  toE164,
} from "../schedule";
import { confirmationPdf, REMINDER_LINES } from "./pdf.server";
import { REF_RE, extractReferences, generateReference, referralLink } from "../booking-rules";

export const SITE_URL = (
  process.env["PUBLIC_SITE_URL"] || "https://kelas-speaking-hebat.teachersha557.workers.dev"
).replace(/\/+$/, "");

// The Supabase client is used untyped here: the generated types file is maintained by hand
// and the cohort tables are newer than it.
async function db(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);
const nowIso = () => new Date().toISOString();
const timeLeft = (deadline: number) => Date.now() < deadline;

export function bookingPageUrl(reference: string, firstClassDate: string) {
  return `${SITE_URL}/booking/${reference}?s=${toCompact(firstClassDate)}`;
}

// ---------------------------------------------------------------------------
// 0. Cohort + availability
// ---------------------------------------------------------------------------
export interface BlockInfo {
  id: string;
  cohort: string;
  month_no: number;
  label: string;
  first_class_at: string;
  capacity: number;
  taken: number;
  is_open: boolean;
  dates: string[];
}

async function loadBlocks(sb: any): Promise<BlockInfo[]> {
  const { data, error } = await sb.rpc("block_availability");
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.block_id,
    cohort: r.cohort,
    month_no: r.month_no,
    label: r.label,
    first_class_at: r.first_class_at,
    capacity: r.capacity,
    taken: r.taken,
    is_open: r.is_open,
    dates: [...(r.dates ?? [])].sort(),
  }));
}

async function loadPackages(
  sb: any,
): Promise<{ months: number; classes: number; per_month: number; total: number }[]> {
  const { data, error } = await sb.from("packages").select("*").order("months");
  if (error) throw error;
  return (data ?? []).map((p: any) => ({
    months: p.months,
    classes: p.classes,
    per_month: Number(p.per_month),
    total: Number(p.total),
  }));
}

/**
 * Public view of the cohort for the website: which months can be started and with
 * which package lengths. Totals are NOT returned (the site only shows per-month prices).
 */
export async function getAvailability() {
  const sb = await db();
  const [blocks, packages] = await Promise.all([loadBlocks(sb), loadPackages(sb)]);
  const months = blocks.map((b) => ({
    month: b.month_no,
    label: b.label,
    dates: b.dates,
    first_class: b.dates[0] ?? null,
    capacity: b.capacity,
    remaining: Math.max(0, b.capacity - b.taken),
    status: !b.is_open ? "closed" : b.taken >= b.capacity ? "full" : "open",
  }));
  const starts = months
    .filter((m) => m.status === "open")
    .map((m) => {
      const lengths: number[] = [];
      for (let k = 1; m.month + k - 1 <= months.length; k++) {
        const covered = months.slice(m.month - 1, m.month - 1 + k);
        if (covered.some((c) => c.status !== "open")) break;
        lengths.push(k);
      }
      return { month: m.month, label: m.label, first_class: m.first_class, months: lengths };
    });
  return {
    state: months.some((m) => m.status !== "closed") ? "open" : "coming_soon",
    packages: packages.map((p) => ({
      months: p.months,
      classes: p.classes,
      per_month: p.per_month,
    })),
    months,
    starts,
  };
}

// ---------------------------------------------------------------------------
// 1. Create a booking (called by the Netlify site)
// ---------------------------------------------------------------------------
export interface NewBooking {
  name: string;
  email: string;
  whatsapp: string; // already E.164
  whatsapp_consent: boolean;
  start: string; // first class date of the first month, YYYY-MM-DD
  months: number; // 1 | 2 | 3
  referral_code?: string | undefined;
  reference?: string | undefined;
}

export type BookingErrorCode =
  | "INVALID_DATE"
  | "INVALID_PACKAGE"
  | "NO_COHORT"
  | "BLOCK_CLOSED"
  | "FULL"
  | "ALREADY_BOOKED"
  | "INVALID_CODE"
  | "SELF_REFERRAL"
  | "CODE_NOT_ELIGIBLE"
  | "RATE_LIMIT";

export type CreateResult =
  | ({
      ok: true;
      payment_url: string;
      payment_mode: string;
      booking_url: string;
      existing: boolean;
    } & PublicBooking)
  | {
      ok: false;
      error: BookingErrorCode;
      full_months?: number[];
      reference?: string;
      status?: string;
    };

export interface PublicBooking {
  reference: string;
  status: string; // held | confirmed | expired | needs_resolution | cancelled
  payment_status: string;
  months: number;
  classes: number;
  start_date: string; // first class date (the ?s= value on the booking page)
  blocks: { month: number; label: string; dates: string[] }[];
  list_price: number;
  friend_discount: number;
  credit_applied: number;
  amount_due: number;
  hold_expires_at: string | null;
  payment_url: string | null;
  payment_mode: string;
  /** true when the BCL form asks the student to type the amount (and booking code) themselves */
  custom_amount: boolean;
  confirmed_at: string | null;
  referral_code: string | null;
}

interface LoadedBlock {
  position: number;
  attendee_added: boolean;
  id: string;
  cohort: string;
  month_no: number;
  label: string;
  meet_link: string | null;
  calendar_event_id: string | null;
  dates: string[];
}

async function loadBooking(sb: any, match: { id?: string; reference?: string }) {
  let q = sb
    .from("bookings")
    .select(
      "*, students(*), booking_blocks(position, attendee_added, block_id, class_blocks(id, cohort, month_no, label, meet_link, calendar_event_id, class_sessions(class_date)))",
    );
  q = match.id ? q.eq("id", match.id) : q.eq("reference", match.reference);
  const { data: b, error } = await q.maybeSingle();
  if (error) throw error;
  if (!b) return null;
  const blocks: LoadedBlock[] = ((b.booking_blocks ?? []) as any[])
    .map((r) => ({
      position: r.position,
      attendee_added: r.attendee_added,
      id: r.class_blocks.id,
      cohort: r.class_blocks.cohort,
      month_no: r.class_blocks.month_no,
      label: r.class_blocks.label,
      meet_link: r.class_blocks.meet_link,
      calendar_event_id: r.class_blocks.calendar_event_id,
      dates: ((r.class_blocks.class_sessions ?? []) as any[])
        .map((s) => s.class_date as string)
        .sort(),
    }))
    .sort((x, y) => x.position - y.position);
  return {
    b,
    student: b.students as {
      id: string;
      name: string;
      email: string;
      referral_code: string | null;
      marketing_opt_out: boolean;
      whatsapp: string | null;
      whatsapp_consent: boolean;
      active: boolean;
    },
    blocks,
  };
}

function publicView(b: any, blocks: LoadedBlock[], referralCode: string | null): PublicBooking {
  const holdActive =
    b.status === "held" && !!b.hold_expires_at && Date.parse(b.hold_expires_at) > Date.now();
  return {
    reference: b.reference,
    status: b.status === "held" && !holdActive ? "expired" : b.status,
    payment_status: b.payment_status,
    months: b.months,
    classes: blocks.reduce((n, x) => n + x.dates.length, 0),
    start_date: blocks[0]?.dates[0] ?? b.start_date,
    blocks: blocks.map((x) => ({ month: x.month_no, label: x.label, dates: x.dates })),
    list_price: Number(b.list_price ?? b.price),
    friend_discount: Number(b.friend_discount ?? 0),
    credit_applied: Number(b.credit_applied ?? 0),
    amount_due: Number(b.price),
    hold_expires_at: holdActive ? b.hold_expires_at : null,
    payment_url: holdActive ? b.payment_link : null,
    payment_mode: b.payment_mode,
    custom_amount: isCustomAmountForm(b.payment_link),
    confirmed_at: b.confirmed_at,
    referral_code: b.status === "confirmed" ? referralCode : null,
  };
}

export async function createBooking(input: NewBooking, now = new Date()): Promise<CreateResult> {
  const sb = await db();
  const email = input.email.trim().toLowerCase();
  const blocks = await loadBlocks(sb);
  const startBlock = blocks.find((b) => b.dates[0] === input.start);
  if (!startBlock) return { ok: false, error: "INVALID_DATE" };

  // Simple abuse guard: max 6 booking attempts per email per hour.
  const { data: st } = await sb.from("students").select("id").eq("email", email).maybeSingle();
  if (st) {
    const { count } = await sb
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("student_id", st.id)
      .gte("created_at", new Date(now.getTime() - 3600e3).toISOString());
    if ((count ?? 0) >= 6) return { ok: false, error: "RATE_LIMIT" };
  }

  let reference =
    input.reference && REF_RE.test(input.reference) ? input.reference : generateReference();
  let res: any = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await sb.rpc("create_booking", {
      _ref: reference,
      _name: input.name.trim(),
      _email: email,
      _whatsapp: input.whatsapp,
      _consent: input.whatsapp_consent,
      _start_month: startBlock.month_no,
      _months: input.months,
      _code: input.referral_code ?? null,
    });
    if (!error) {
      res = data;
      break;
    }
    if ((error as any).code === "23505") {
      reference = generateReference();
      continue;
    } // reference taken
    throw error;
  }
  if (!res) throw new Error("Could not allocate a booking reference");
  if (!res.ok)
    return {
      ok: false,
      error: res.error,
      full_months: res.full_months,
      reference: res.reference,
      status: res.status,
    };

  const ref: string = res.reference ?? reference;
  const loaded = await loadBooking(sb, { id: res.booking_id });
  if (!loaded) throw new Error("Booking vanished");
  const { b, blocks: bblocks } = loaded;

  let paymentUrl: string | null = b.payment_link;
  let mode: string = b.payment_mode ?? "link";
  if (!paymentUrl) {
    mode = "form";
    paymentUrl = bclFormUrl(Number(b.months), Number(b.list_price), Number(b.price));
    if (bclCanCreateLinks()) {
      try {
        paymentUrl = await bclCreatePaymentLink({
          reference: ref,
          name: input.name,
          email,
          phone: input.whatsapp,
          amount: Number(b.price),
          description: `${b.months} bulan`,
        });
        mode = "link";
      } catch (e) {
        console.error("BCL payment link failed; falling back to the BCL form", errMsg(e));
        await sb.from("webhook_logs").insert({
          source: "bcl",
          event_type: "payment_link_error",
          booking_reference: ref,
          status: "error",
          error: errMsg(e),
        });
      }
    }
    await sb
      .from("bookings")
      .update({ payment_link: paymentUrl, payment_mode: mode })
      .eq("id", b.id);
  }

  const view = publicView({ ...b, payment_link: paymentUrl, payment_mode: mode }, bblocks, null);
  return {
    ok: true,
    ...view,
    payment_url: paymentUrl,
    payment_mode: mode,
    booking_url: bookingPageUrl(ref, view.start_date),
    existing: !!res.existing,
  };
}

/** Public booking status for the Netlify booking page (no personal data, no Meet links). */
export async function getPublicBooking(reference: string): Promise<PublicBooking | null> {
  const sb = await db();
  let loaded = await loadBooking(sb, { reference });
  if (!loaded) return null;

  // Opportunistic payment check (throttled to once per 30 s per booking).
  const { b } = loaded;
  const unpaid = (b.status === "held" || b.status === "expired") && b.payment_status !== "paid";
  const stale = !b.last_checked_at || Date.now() - Date.parse(b.last_checked_at) > 30_000;
  if (unpaid && stale && b.payment_mode === "link" && bclCanVerify()) {
    try {
      await verifyPayment({ reference, source: "status_check", deadline: Date.now() + 6000 });
      loaded = (await loadBooking(sb, { reference })) ?? loaded;
    } catch (e) {
      console.error("status check verify failed", errMsg(e));
    }
  }
  return publicView(loaded.b, loaded.blocks, loaded.student.referral_code);
}

/** Is this referral code real? (Used by the website's code box; reveals nothing else.) */
export async function checkReferralCode(code: string): Promise<boolean> {
  const sb = await db();
  const c = code.trim().toUpperCase();
  const { data } = await sb.from("students").select("id").eq("referral_code", c).maybeSingle();
  if (data) return true;
  // Promo code: valid while fewer than max_paid_uses students have PAID with it (unpaid bookings do not use it up).
  const { data: promo } = await sb
    .from("promo_codes")
    .select("max_paid_uses")
    .eq("code", c)
    .eq("active", true)
    .maybeSingle();
  if (!promo) return false;
  const { data: used } = await sb
    .from("bookings")
    .select("student_id")
    .eq("referral_code_used", c)
    .eq("status", "confirmed")
    .eq("payment_status", "paid");
  return new Set((used ?? []).map((r: any) => r.student_id)).size < promo.max_paid_uses;
}

// ---------------------------------------------------------------------------
// 2. Payment verification (BCL)
// ---------------------------------------------------------------------------
export interface VerifyOpts {
  reference: string;
  orderNumber?: string; // BCL order number; equals the reference for per-booking payment links
  source: string;
  /** Admin has checked the payer's identity manually (skips payer-email match only). */
  identityOverride?: boolean;
  deadline?: number;
}

/** Check BCL for a booking's payment. Returns the resulting booking status. */
export async function verifyPayment(o: VerifyOpts): Promise<string> {
  const sb = await db();
  const orderNumber = o.orderNumber ?? o.reference;
  const deadline = o.deadline ?? Date.now() + 8000;
  const { data: b, error: bookingError } = await sb
    .from("bookings")
    .select("*, students(*)")
    .eq("reference", o.reference)
    .maybeSingle();
  if (bookingError) throw bookingError;
  if (!b) {
    await sb.from("webhook_logs").insert({
      source: o.source,
      event_type: "verify",
      booking_reference: o.reference,
      order_number: orderNumber,
      status: "unmatched",
      error: "No booking with this reference",
    });
    return "unmatched";
  }
  await sb.from("bookings").update({ last_checked_at: nowIso() }).eq("id", b.id);
  if (!bclCanVerify()) {
    if (o.source === "admin") throw new Error("BCL API token is not configured");
    return b.status;
  }

  const t = await bclGetTransaction(orderNumber);
  if (!t.found) {
    if (o.source === "admin")
      throw new Error(`BCL has no transaction with order number ${orderNumber}`);
    return b.status;
  }

  // Is this BCL order already linked to a different booking?
  const { data: prior } = await sb
    .from("payments")
    .select("*")
    .eq("order_number", orderNumber)
    .maybeSingle();
  if (prior?.booking_reference && prior.booking_reference !== o.reference) {
    await sb.from("webhook_logs").insert({
      source: o.source,
      event_type: "verify",
      booking_reference: o.reference,
      order_number: orderNumber,
      status: "needs_resolution",
      error: `BCL order ${orderNumber} is already linked to ${prior.booking_reference}`,
    });
    if (o.source === "admin")
      throw new Error(`BCL order ${orderNumber} is already linked to ${prior.booking_reference}`);
    return b.status;
  }
  const problems: string[] = [];
  if (t.orderNumber !== orderNumber) problems.push("order number mismatch");
  if (!t.isPaid || t.status !== 3) problems.push(`not paid (${t.statusDescription ?? t.status})`);
  if ((t.currency ?? "").toUpperCase() !== "MYR") problems.push(`currency ${t.currency}`);
  if (
    !Number.isFinite(t.subtotal) ||
    Math.round(Number(t.subtotal) * 100) !== Math.round(Number(b.price) * 100)
  )
    problems.push(`amount ${t.subtotal}`);
  const student = (b as any).students;
  const emailOk =
    !!t.payerEmail &&
    !!student?.email &&
    t.payerEmail.toLowerCase() === student.email.toLowerCase();
  if (!emailOk && !o.identityOverride) problems.push("payer email differs from booking email");

  const { error: paymentError } = await sb.from("payments").upsert(
    {
      order_number: orderNumber,
      booking_reference: o.reference,
      booking_id: b.id,
      amount: t.amount,
      subtotal: t.subtotal,
      currency: t.currency,
      status: t.statusDescription ?? String(t.status),
      is_paid: t.isPaid,
      verification_result: problems.length
        ? problems.join("; ")
        : o.identityOverride && !emailOk
          ? "verified (identity checked by admin)"
          : "verified",
      verified_at: nowIso(),
      audit: t.raw as any,
    },
    { onConflict: "order_number" },
  );
  if (paymentError) throw paymentError;

  if (!t.isPaid) {
    if (t.status === 2)
      await sb
        .from("bookings")
        .update({ payment_status: "failed" })
        .eq("id", b.id)
        .neq("status", "confirmed");
    return b.status;
  }

  // A second, different successful payment for an already-confirmed booking.
  if (b.status === "confirmed") {
    const { data: others } = await sb
      .from("payments")
      .select("order_number")
      .eq("booking_id", b.id)
      .not("processed_at", "is", null)
      .neq("order_number", orderNumber);
    if (others?.length) {
      await sb
        .from("payments")
        .update({
          resolution_status: "flagged",
          verification_result: "duplicate payment for a confirmed booking (refund?)",
        })
        .eq("order_number", orderNumber);
      return "confirmed";
    }
  }

  if (problems.length) {
    if (b.status !== "confirmed") {
      await sb
        .from("bookings")
        .update({
          status: "needs_resolution",
          payment_status: "paid",
          hold_expires_at: null,
          resolution_note: problems.join("; "),
        })
        .eq("id", b.id);
    }
    await sb
      .from("payments")
      .update({ resolution_status: "flagged" })
      .eq("order_number", orderNumber);
    return b.status === "confirmed" ? "confirmed" : "needs_resolution";
  }

  // Claim processing so two concurrent calls don't double-process.
  await sb
    .from("payments")
    .update({ processed_at: nowIso() })
    .eq("order_number", orderNumber)
    .is("processed_at", null);
  const { data: result, error } = await sb.rpc("confirm_booking", { _bid: b.id });
  if (error) throw error;
  if (result === "needs_resolution") {
    await sb
      .from("payments")
      .update({ resolution_status: "flagged" })
      .eq("order_number", orderNumber);
    return "needs_resolution";
  }
  await sb
    .from("payments")
    .update({ resolution_status: "none" })
    .eq("order_number", orderNumber)
    .eq("resolution_status", "flagged");
  try {
    await fulfil(b.id, deadline);
  } catch (e) {
    console.error("fulfil after confirm", errMsg(e));
  }
  return "confirmed";
}

/** Back-compat wrapper used by older callers. */
export const verifyBookingPayment = (reference: string, source: string) =>
  verifyPayment({ reference, source });

/**
 * BCL payment notification. The payload is only used to find WHICH booking to
 * check; the payment itself is always re-verified through the BCL API.
 */
export async function handleBclWebhook(rawBody: string, payload: Record<string, unknown>) {
  const sb = await db();
  const { createHash } = await import("node:crypto");
  const dedupe = createHash("sha256").update(rawBody).digest("hex");
  const refs = extractReferences(rawBody);
  const orderNumber =
    typeof payload["order_number"] === "string"
      ? (payload["order_number"] as string).slice(0, 100)
      : undefined;

  const { data: log, error } = await sb
    .from("webhook_logs")
    .insert({
      source: "bcl",
      event_type: "payment_notification",
      order_number: orderNumber ?? null,
      booking_reference: refs[0] ?? null,
      status: "received",
      payload: payload as any,
      dedupe_key: dedupe,
    })
    .select("id")
    .single();
  if (error) {
    if ((error as any).code !== "23505") throw error;
    const { data: prev } = await sb
      .from("webhook_logs")
      .select("id, status")
      .eq("dedupe_key", dedupe)
      .single();
    if (prev?.status === "processed") return { status: "duplicate" };
    return routeWebhook(prev!.id, payload, refs, orderNumber, dedupe);
  }
  return routeWebhook(log.id, payload, refs, orderNumber, dedupe);
}

/** With no BCL API token, a webhook is trusted only if the secret ?key= in its URL was checked (BCL_WEBHOOK_KEY). */
function routeWebhook(
  logId: string,
  payload: Record<string, unknown>,
  refs: string[],
  orderNumber: string | undefined,
  dedupe: string,
) {
  if (!bclCanVerify() && (process.env["BCL_WEBHOOK_KEY"] ?? "").length >= 16)
    return processTrustedWebhook(logId, payload, dedupe);
  return processWebhook(logId, refs, orderNumber);
}

/** Find the first value of any of these keys, anywhere in a nested object. */
function deepFind(o: unknown, keys: string[], depth = 0): unknown {
  if (!o || typeof o !== "object" || depth > 5) return undefined;
  const rec = o as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (
      keys.includes(k.toLowerCase().replace(/[^a-z]/g, "")) &&
      rec[k] != null &&
      typeof rec[k] !== "object"
    )
      return rec[k];
  }
  for (const k of Object.keys(rec)) {
    const v = deepFind(rec[k], keys, depth + 1);
    if (v !== undefined) return v;
  }
  return undefined;
}

/**
 * Simple mode (no BCL API token): the webhook itself says "paid". Match it to ONE unpaid booking by payer
 * email (or phone) + exact amount. Anything unclear is logged as "unmatched" and left for Teacher Sha to check.
 */
async function processTrustedWebhook(
  logId: string,
  payload: Record<string, unknown>,
  dedupe: string,
) {
  const sb = await db();
  const setLog = (status: string, error: string | null) =>
    sb.from("webhook_logs").update({ status, error }).eq("id", logId);
  const email = String(deepFind(payload, ["payeremail", "email", "customeremail"]) ?? "")
    .trim()
    .toLowerCase();
  const phone = toE164(
    String(
      deepFind(payload, ["payertelephonenumber", "telephone", "phone", "payerphone", "mobile"]) ??
        "",
    ),
  );
  const amountRaw = deepFind(payload, ["amount", "subtotal", "totalamount", "total", "price"]);
  const amount = Number(String(amountRaw ?? "").replace(/[^0-9.]/g, ""));
  const statusRaw = String(
    deepFind(payload, ["status", "paymentstatus", "statusdescription"]) ?? "",
  )
    .trim()
    .toLowerCase();
  const orderNo =
    String(deepFind(payload, ["ordernumber", "orderno"]) ?? "").slice(0, 100) ||
    `WH-${dedupe.slice(0, 16)}`;
  if (/fail|cancel|pending|reject|expire/.test(statusRaw)) {
    await setLog("pending_payment", `payload status "${statusRaw}"`);
    return { status: "pending_payment" };
  }
  if (!Number.isFinite(amount) || amount <= 0 || (!email && !phone)) {
    await setLog("unmatched", "No amount and payer email/phone found in notification");
    return { status: "unmatched" };
  }
  const since = new Date(Date.now() - 45 * 86400e3).toISOString();
  const { data: rows } = await sb
    .from("bookings")
    .select("id, reference, price, status, created_at, students(email, whatsapp)")
    .eq("status", "held")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  const cents = Math.round(amount * 100);
  const hits = (rows ?? []).filter((b: any) => {
    const st = b.students;
    const same =
      (!!email && st?.email?.toLowerCase() === email) || (!!phone && st?.whatsapp === phone);
    return same && Math.round(Number(b.price) * 100) === cents;
  });
  if (hits.length !== 1) {
    await setLog(
      "unmatched",
      hits.length
        ? `${hits.length} bookings match; check by hand`
        : "No unpaid booking matches this payer and amount",
    );
    return { status: "unmatched" };
  }
  const b: any = hits[0];
  await sb.from("payments").upsert(
    {
      order_number: orderNo,
      booking_reference: b.reference,
      booking_id: b.id,
      amount,
      subtotal: amount,
      currency: "MYR",
      status: "success",
      is_paid: true,
      verification_result: "paid per BCL webhook (matched by payer + amount)",
      verified_at: nowIso(),
      processed_at: nowIso(),
      audit: payload as any,
    },
    { onConflict: "order_number" },
  );
  const { data: result, error } = await sb.rpc("confirm_booking", { _bid: b.id });
  if (error) throw error;
  if (result === "needs_resolution") {
    await setLog("needs_resolution", "Paid, but the seat could not be confirmed");
    return { status: "needs_resolution" };
  }
  try {
    await fulfil(b.id, Date.now() + 6000);
  } catch (e) {
    console.error("fulfil after confirm", errMsg(e));
  }
  await setLog("processed", null);
  return { status: "processed" };
}

async function processWebhook(logId: string, refs: string[], orderNumber?: string) {
  const sb = await db();
  if (!refs.length) {
    await sb
      .from("webhook_logs")
      .update({ status: "unmatched", error: "No booking reference found in notification" })
      .eq("id", logId);
    return { status: "unmatched" };
  }
  const results: Record<string, string> = {};
  try {
    for (const ref of refs.slice(0, 3)) {
      let st = "pending";
      if (orderNumber && orderNumber !== ref) {
        try {
          st = await verifyPayment({
            reference: ref,
            orderNumber,
            source: "webhook",
            deadline: Date.now() + 6000,
          });
        } catch (e) {
          st = `error: ${errMsg(e)}`;
        }
      }
      if (!["confirmed", "needs_resolution"].includes(st))
        st = await verifyPayment({
          reference: ref,
          source: "webhook",
          deadline: Date.now() + 6000,
        });
      results[ref] = st;
    }
    const final = Object.values(results).some((s) => s === "confirmed")
      ? "processed"
      : Object.values(results).some((s) => s === "needs_resolution")
        ? "needs_resolution"
        : Object.values(results).every((s) => s === "unmatched")
          ? "unmatched"
          : "pending_payment";
    await sb
      .from("webhook_logs")
      .update({
        status: final,
        error: final === "processed" ? null : JSON.stringify(results).slice(0, 1000),
      })
      .eq("id", logId);
    return { status: final };
  } catch (e) {
    await sb
      .from("webhook_logs")
      .update({ status: "error", error: errMsg(e) })
      .eq("id", logId);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// 3. Calendar + Meet (ONE event and ONE Meet link per month block)
// ---------------------------------------------------------------------------
/** Ensure the month block has its Calendar event + Meet link. Never duplicates. */
export async function ensureBlockEvent(blockId: string) {
  const sb = await db();
  const { data: c } = await sb
    .from("class_blocks")
    .select("*, class_sessions(class_date)")
    .eq("id", blockId)
    .single();
  if (!c) throw new Error("class block not found");
  if (c.calendar_event_id && c.meet_link) return c;
  if (!calendarConfigured()) throw new Error("Google Calendar is not connected");
  const key = `${c.cohort}-m${c.month_no}`;
  const dates = ((c.class_sessions ?? []) as any[]).map((s) => s.class_date as string).sort();
  try {
    let id = c.calendar_event_id as string | null;
    let meet: string | null = null;
    if (!id) {
      // Claim creation so two bookings can't create two events for one month.
      const staleBefore = new Date(Date.now() - 2 * 60e3).toISOString();
      // (two plain updates instead of one .or(): PostgREST rejects "or" filters on UPDATE in some versions)
      const claimPatch = { event_status: "creating", event_claimed_at: nowIso() };
      let { data: claim } = await sb
        .from("class_blocks")
        .update(claimPatch)
        .eq("id", blockId)
        .is("calendar_event_id", null)
        .is("event_claimed_at", null)
        .select("id");
      if (!claim?.length) {
        ({ data: claim } = await sb
          .from("class_blocks")
          .update(claimPatch)
          .eq("id", blockId)
          .is("calendar_event_id", null)
          .lt("event_claimed_at", staleBefore)
          .select("id"));
      }
      if (!claim?.length) throw new Error("Event is being created by another process; will retry");
      const existing = await calFindBlockEvent(key);
      if (existing) ({ id, meet } = existing);
      else ({ id, meet } = await calCreateBlockEvent(key, c.label, dates));
      await sb
        .from("class_blocks")
        .update({ calendar_event_id: id, event_status: meet ? "ready" : "meet_pending" })
        .eq("id", blockId);
    }
    if (!meet && id) meet = meetFrom(await calGetEvent(id));
    if (!meet) throw new Error("Google has not confirmed the Meet link yet");
    const { data } = await sb
      .from("class_blocks")
      .update({ meet_link: meet, event_status: "ready", event_error: null })
      .eq("id", blockId)
      .select("*")
      .single();
    return data!;
  } catch (e) {
    const msg = errMsg(e);
    if (!msg.includes("another process")) {
      await sb
        .from("class_blocks")
        .update({ event_status: "failed", event_error: msg, event_claimed_at: null })
        .eq("id", blockId);
    }
    throw e;
  }
}

/** Add the student to a block's Calendar event (once). */
async function addToBlock(bookingId: string, block: LoadedBlock, email: string) {
  const sb = await db();
  const c = await ensureBlockEvent(block.id);
  if (!block.attendee_added) {
    await calAddAttendee(c.calendar_event_id, email);
    await sb
      .from("booking_blocks")
      .update({ attendee_added: true })
      .eq("booking_id", bookingId)
      .eq("block_id", block.id);
  }
  return c.meet_link as string;
}

/**
 * After confirmation: the FIRST month's event + attendee, then the confirmation email
 * (with that month's link). Later months are handled by runMonthEmails, 3 days before they start.
 */
export async function fulfil(bookingId: string, deadline = Date.now() + 8000) {
  const sb = await db();
  const loaded = await loadBooking(sb, { id: bookingId });
  if (!loaded || loaded.b.status !== "confirmed") return;
  const first = loaded.blocks[0];
  if (!first) return;
  await syncStudentSheet(); // the sheet shows this booking as PAID straight away
  try {
    await addToBlock(bookingId, first, loaded.student.email);
    // Every month they paid for: add them to its calendar event now, so all invites arrive at once.
    for (const blk of loaded.blocks.slice(1)) {
      try {
        await addToBlock(bookingId, blk, loaded.student.email);
      } catch (e) {
        console.error("later month invite (retried by the monthly job)", errMsg(e));
      }
    }
    await sb
      .from("bookings")
      .update({ calendar_status: "done", calendar_error: null })
      .eq("id", bookingId);
  } catch (e) {
    await sb
      .from("bookings")
      .update({ calendar_status: "failed", calendar_error: errMsg(e) })
      .eq("id", bookingId);
    return;
  }
  if (!timeLeft(deadline)) return;
  await sendConfirmationEmail(bookingId, false);
}

// ---------------------------------------------------------------------------
// 4. Emails
// ---------------------------------------------------------------------------
const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** Claim-and-send one logged email. Unique per (booking, type), so never duplicated. */
async function sendLogged(o: {
  bookingId: string;
  type: string;
  to: string;
  subject: string;
  html: string;
  attachments?: { filename: string; mime: string; data: Uint8Array }[];
  force?: boolean;
}): Promise<string> {
  const sb = await db();
  if (!gmailConfigured()) return "not_configured";
  const { data: ex } = await sb
    .from("email_logs")
    .select("*")
    .eq("booking_id", o.bookingId)
    .eq("email_type", o.type)
    .maybeSingle();
  if (ex?.status === "sent" && !o.force) return "already_sent";
  if (!ex) {
    const { error } = await sb.from("email_logs").insert({
      booking_id: o.bookingId,
      recipient: o.to,
      email_type: o.type,
      status: "sending",
      attempts: 1,
      attempted_at: nowIso(),
    });
    if (error) return "in_progress"; // another process claimed it
  } else {
    const recent = ex.attempted_at && Date.now() - Date.parse(ex.attempted_at) < 5 * 60e3;
    if (ex.status === "sending" && recent) return "in_progress";
    if (!o.force && (ex.attempts ?? 0) >= 5) return "gave_up";
    const { data: claimed } = await sb
      .from("email_logs")
      .update({
        status: "sending",
        error: null,
        recipient: o.to,
        attempts: (ex.attempts ?? 0) + 1,
        attempted_at: nowIso(),
      })
      .eq("id", ex.id)
      .eq("status", ex.status)
      .eq("attempts", ex.attempts ?? 0)
      .select("id");
    if (!claimed?.length) return "in_progress";
  }
  try {
    await gmailSend(o.to, o.subject, o.html, o.attachments);
    await sb
      .from("email_logs")
      .update({ status: "sent", sent_at: nowIso() })
      .eq("booking_id", o.bookingId)
      .eq("email_type", o.type);
    return "sent";
  } catch (e) {
    await sb
      .from("email_logs")
      .update({ status: "failed", error: errMsg(e) })
      .eq("booking_id", o.bookingId)
      .eq("email_type", o.type);
    return "failed";
  }
}

async function emailSent(sb: any, bookingId: string, type: string) {
  const { data } = await sb
    .from("email_logs")
    .select("status, attempts")
    .eq("booking_id", bookingId)
    .eq("email_type", type)
    .maybeSingle();
  return data?.status === "sent" || (data?.attempts ?? 0) >= 5;
}

/** Optional community WhatsApp group, shown in every email when WHATSAPP_GROUP_URL is set. */
const groupBox = () => {
  const u = process.env["WHATSAPP_GROUP_URL"] ?? "";
  if (!/^https:\/\/chat\.whatsapp\.com\//.test(u)) return "";
  return `<p style="background:#dff5e3;padding:12px;border-radius:8px;text-align:center"><b>Join our Kelas Speaking Hebat Group 💬</b><br>Make sure you join our WhatsApp group to get updates.<br><a href="${esc(u)}" style="display:inline-block;margin-top:8px;background:#25D366;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:bold">Join the group →</a></p>`;
};

const wrap = (
  inner: string,
  after = "",
) => `<!doctype html><html><body style="margin:0;background:#ffffff;font-family:Arial,sans-serif;color:#222">
<div style="max-width:560px;margin:0 auto;padding:24px">${inner}
${groupBox()}${after}
<p>Can't wait to see you soon! Jumpa dalam kelas nanti.<br>Teacher Sha</p></div></body></html>`;

const datesList = (dates: string[]) =>
  `<ul style="padding-left:20px;margin:6px 0">${dates.map((d) => `<li>${esc(fmtEn(d))}, 8–9 PM</li>`).join("")}</ul>`;

const referralNote = (code: string | null) =>
  code
    ? `<div style="background:#e4f1d6;padding:12px;border-radius:8px"><b>Get an extra discount 💚</b><br>Your affiliate code: <b>${esc(code)}</b>
     <p style="margin:8px 0 0">Your share link (the code is filled in for them): <a href="${esc(referralLink(SITE_URL, code))}">${esc(referralLink(SITE_URL, code))}</a></p>
     <p style="margin:8px 0 0"><b>Get an extra RM7 discount for you and your friend</b> when you promote this class to them. Just make sure they enter your code during registration.</p>
     <p style="margin:8px 0 0">Your credit is valid for 1 month and is applied automatically to your next class booking with Teacher Sha (inclusive of 1-to-1 class).</p></div>`
    : "";

export interface ConfirmationData {
  name: string;
  reference: string;
  months: number;
  paid: number;
  list_price: number;
  friend_discount: number;
  credit_applied: number;
  blocks: { month: number; label: string; dates: string[]; link?: string | null }[];
  firstLink: string;
  referralCode: string | null;
}

const reminder = `<div style="background:#f6f6f6;border-radius:8px;padding:10px 14px;margin:14px 0;font-size:12.5px;line-height:1.5;color:#444">
<b>Quick reminders 📌</b>
<ul style="padding-left:18px;margin:6px 0 0">
<li>No refunds for paid classes. You can gift your remaining classes to 1 friend, just WhatsApp Teacher in advance.</li>
<li>Missed a class? It is forfeited (no replacement or refund).</li>
<li>If no student joins within 15 minutes, the class is cancelled.</li>
<li>Technical issues are the student's responsibility. Can't hear or see? Leave and rejoin the Google Meet.</li>
<li>Na'udzubillah, if Teacher has an emergency, she will tell the WhatsApp group and give a replacement class with the recording.</li></ul></div>`;

export function confirmationHtml(d: ConfirmationData) {
  // Same content and order as the PDF copy (Malay, yellow header, coloured boxes).
  const u = process.env["WHATSAPP_GROUP_URL"] ?? "";
  const groupUrl = /^https:\/\/chat\.whatsapp\.com\//.test(u) ? u : "";
  const total = d.blocks.reduce((n, b) => n + b.dates.length, 0);
  const lines = [
    `Pakej: ${d.months} bulan (${total} kelas), ${fmtMoney(d.list_price)}`,
  ];
  if (d.friend_discount > 0) lines.push(`Diskaun rujukan: −${fmtMoney(d.friend_discount)}`);
  if (d.credit_applied > 0) lines.push(`Kredit rujukan digunakan: −${fmtMoney(d.credit_applied)}`);
  const heading = (t: string) =>
    `<h2 style="font-size:17px;margin:22px 0 8px;padding-left:10px;border-left:5px solid #fddc5c">${t}</h2>`;
  const dateGrid = (dates: string[]) => {
    const rows: string[] = [];
    for (let i = 0; i < dates.length; i += 2) {
      const cells = dates
        .slice(i, i + 2)
        .map((d2) => `<td style="padding:1px 12px 1px 0;font-size:13px">- ${esc(fmtMs(d2))}</td>`)
        .join("");
      rows.push(`<tr>${cells}</tr>`);
    }
    return `<table style="margin:4px 0 12px 8px;border-collapse:collapse">${rows.join("")}</table>`;
  };
  const months = d.blocks
    .map((b, i) => {
      const link = b.link ?? (i === 0 ? d.firstLink : null);
      return `<p style="margin:12px 0 2px"><b>${esc(b.label)}</b></p>
<p style="margin:0 0 4px">${
        link
          ? `Google Meet: <a href="${esc(link)}" style="color:#1a40b3">${esc(link)}</a>`
          : `<i>Link anda akan dihantar melalui e-mel sebentar lagi.</i>`
      }</p>${dateGrid(b.dates)}`;
    })
    .join("");
  const groupBlock = groupUrl
    ? `<div style="background:#e4f1d6;border:1px solid #fddc5c;padding:12px 14px;margin:16px 0"><b>Pastikan dah masuk group WhatsApp untuk apa-apa makluman:</b><br><a href="${esc(groupUrl)}" style="color:#1a40b3">${esc(groupUrl)}</a></div>`
    : "";
  const refBlock = d.referralCode
    ? `${heading("Ajak kawan, dapat diskaun tambahan")}<div style="background:#fff8d1;border:1px solid #fddc5c;padding:12px 14px">
<p style="margin:0 0 6px;font-size:15px"><b>Kod rujukan anda: ${esc(d.referralCode)}</b></p>
<p style="margin:0 0 6px;font-size:13px">Link kongsi anda: <a href="${esc(referralLink(SITE_URL, d.referralCode))}" style="color:#1a40b3">${esc(referralLink(SITE_URL, d.referralCode))}</a></p>
<p style="margin:0 0 6px;font-size:13px">Kongsi link ini untuk terus ajak kawan yang lain. Bila kawan anda klik link ini, borang pendaftaran akan terbuka dengan kod anda sudah diisi.</p>
<p style="margin:0;font-size:13px">Kawan anda dapat diskaun RM7, dan anda pun dapat kredit RM7 selepas kawan anda membayar. Kredit sah selama 1 bulan dan digunakan secara automatik pada tempahan kelas anda yang seterusnya dengan Teacher Sha (termasuk kelas 1-to-1).</p></div>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#ffffff;font-family:Arial,sans-serif;color:#222">
<div style="max-width:600px;margin:0 auto">
<div style="background:#fddc5c;padding:18px 24px"><div style="font-size:22px;font-weight:bold">Kelas Speaking Hebat</div><div style="font-size:14px;font-weight:bold;color:#0f5a29">Tempahan disahkan</div></div>
<div style="padding:8px 24px 24px">
<p style="margin:14px 0 4px">Nama: ${esc(d.name)}</p>
<p style="margin:0 0 4px"><b>Rujukan tempahan: ${esc(d.reference)}</b></p>
${lines.map((l) => `<p style="margin:0 0 4px">${esc(l)}</p>`).join("")}
<p style="margin:0 0 4px;font-size:16px"><b>Jumlah dibayar: ${fmtMoney(d.paid)}</b></p>
${groupBlock}
${heading("Kelas anda")}
<p style="margin:0 0 8px;font-size:12px;color:#555">Setiap kelas 8-9 malam (waktu Malaysia). Link yang sama untuk semua kelas dalam satu bulan.</p>
<div style="background:#fff8d1;border:1px solid #fddc5c;padding:10px 14px;font-size:13px">E-mel anda sudah di-invite pada Google Calendar untuk link Google Meet ini. Jadi anda akan dapat notification automatik daripada Google kepada peranti anda yang berdaftar dengan Gmail tersebut.</div>
${months}
${heading("Peringatan ringkas")}
<ul style="padding-left:18px;margin:0;font-size:12.5px;line-height:1.5">${REMINDER_LINES.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
${refBlock}
<p style="margin:20px 0 0"><b>Tak sabar nak jumpa anda! Jumpa dalam kelas nanti.</b><br>Teacher Sha</p>
</div></div></body></html>`;
}

export function monthLinkHtml(
  name: string,
  block: { label: string; dates: string[] },
  link: string,
) {
  return wrap(`
<h1 style="font-size:22px">Your ${esc(block.label)} class link</h1>
<p>Hi ${esc(name)},</p>
<p>Here is the Google Meet link for <b>all your ${esc(block.label)} classes</b>:</p>
<p style="background:#fff6d6;padding:12px;border-radius:8px"><a href="${esc(link)}">${esc(link)}</a></p>
${datesList(block.dates)}
<p>You will also see these classes in your Google Calendar. Same link every class this month.</p>`);
}

export function continueHtml(o: {
  name: string;
  doneLabel: string;
  next: { label: string; dates: string[]; first: string };
  url: string;
  price: number;
  slotsLeft?: number;
  referralCode: string | null;
}) {
  const slots =
    o.slotsLeft === undefined
      ? ""
      : `<p style="background:#fff6d6;padding:10px 12px;border-radius:8px"><b>Only ${o.slotsLeft} slot${o.slotsLeft === 1 ? "" : "s"} left</b> for ${esc(o.next.label)}.</p>`;
  return wrap(`
<h1 style="font-size:22px">Great job finishing ${esc(o.doneLabel)}!</h1>
<p>Hi ${esc(o.name)},</p>
<p>Want to keep speaking English with confidence? Your next month is open for booking:</p>
<p><b>${esc(o.next.label)}</b> (${fmtMoney(o.price)})</p>${datesList(o.next.dates)}${slots}
<p style="text-align:center;margin:22px 0"><a href="${esc(o.url)}" style="background:#ff8fa8;color:#4a2e36;padding:14px 22px;border-radius:999px;text-decoration:none;font-weight:bold">Register to continue here →</a></p>
<p style="font-size:13px;color:#555">Please register using the same name and email as your first booking. Your details are filled in for you.</p>
<p style="font-size:13px;color:#555">Booking for ${esc(o.next.label)} closes when the first class starts on ${esc(fmtEn(o.next.first))}, 8 PM.</p>
${referralNote(o.referralCode)}
<p style="font-size:12px;color:#777">Don't want these reminders? Just reply STOP.</p>`);
}

/** Confirmation email (first month's link). */
export async function sendConfirmationEmail(bookingId: string, force: boolean): Promise<string> {
  const sb = await db();
  const loaded = await loadBooking(sb, { id: bookingId });
  if (!loaded || loaded.b.status !== "confirmed") return "not_confirmed";
  const first = loaded.blocks[0];
  if (!first?.meet_link) return "no_link_yet";
  const { b, student } = loaded;
  // A PDF copy of the confirmation (if it can't be made, the email still goes out without it).
  let attachments: { filename: string; mime: string; data: Uint8Array }[] = [];
  try {
    const data = await confirmationPdf({
      name: student.name,
      reference: b.reference,
      months: b.months,
      paid: Number(b.price),
      list_price: Number(b.list_price ?? b.price),
      friend_discount: Number(b.friend_discount),
      credit_applied: Number(b.credit_applied),
      blocks: loaded.blocks.map((x) => ({ label: x.label, dates: x.dates, link: x.meet_link })),
      referralCode: student.referral_code,
      groupUrl: /^https:\/\/chat\.whatsapp\.com\//.test(process.env["WHATSAPP_GROUP_URL"] ?? "")
        ? (process.env["WHATSAPP_GROUP_URL"] as string)
        : "",
    });
    attachments = [
      { filename: `Kelas-Speaking-Hebat-${b.reference}.pdf`, mime: "application/pdf", data },
    ];
  } catch (e) {
    console.error("confirmation pdf", errMsg(e));
  }
  return sendLogged({
    bookingId,
    type: "confirmation",
    attachments,
    to: student.email,
    force,
    subject: "Kelas Speaking Hebat: Tempahan anda disahkan!",
    html: confirmationHtml({
      name: student.name,
      reference: b.reference,
      months: b.months,
      paid: Number(b.price),
      list_price: Number(b.list_price ?? b.price),
      friend_discount: Number(b.friend_discount),
      credit_applied: Number(b.credit_applied),
      blocks: loaded.blocks.map((x) => ({
        month: x.month_no,
        label: x.label,
        dates: x.dates,
        link: x.meet_link,
      })),
      firstLink: first.meet_link,
      referralCode: student.referral_code,
    }),
  });
}

/** Admin: resend the confirmation email (always to the student on the booking). */
export async function resendConfirmation(bookingId: string) {
  const sb = await db();
  const loaded = await loadBooking(sb, { id: bookingId });
  if (!loaded || loaded.b.status !== "confirmed")
    throw new Error("Only confirmed bookings can be emailed");
  if (!loaded.blocks[0]?.meet_link)
    throw new Error("The first month's Meet link doesn't exist yet (retry calendar)");
  if (!gmailConfigured()) throw new Error("Gmail is not connected");
  const r = await sendConfirmationEmail(bookingId, true);
  if (r !== "sent") throw new Error(`Email ${r}`);
  return r;
}

/** Month-link email for months 2 and 3 of a booking (3 days before the month starts). */
async function sendMonthLink(bookingId: string, blockId: string): Promise<string> {
  const sb = await db();
  const loaded = await loadBooking(sb, { id: bookingId });
  const block = loaded?.blocks.find((x) => x.id === blockId);
  if (!loaded || !block || loaded.b.status !== "confirmed") return "skipped";
  const type = `month_link:${block.month_no}`;
  if (await emailSent(sb, bookingId, type)) return "already_sent";
  if (!gmailConfigured()) return "not_configured";
  const link = await addToBlock(bookingId, block, loaded.student.email);
  return sendLogged({
    bookingId,
    type,
    to: loaded.student.email,
    subject: `Your ${block.label} class link`,
    html: monthLinkHtml(loaded.student.name, block, link),
  });
}

/** True when this student already paid for (or is currently paying for) the given month. */
async function studentCoversBlock(sb: any, studentId: string, blockId: string): Promise<boolean> {
  const { data: cover } = await sb
    .from("booking_blocks")
    .select("booking_id, bookings!inner(student_id, status, hold_expires_at)")
    .eq("block_id", blockId)
    .eq("bookings.student_id", studentId)
    .in("bookings.status", ["confirmed", "needs_resolution", "held"]);
  return (cover ?? []).some(
    (c: any) => c.bookings.status !== "held" || Date.parse(c.bookings.hold_expires_at) > Date.now(),
  );
}

function renewalUrl(next: BlockInfo, name: string, email: string) {
  return `${SITE_URL}/?${new URLSearchParams({ m: String(next.month_no), name, email })}#daftar`;
}

/** "Continue your class" email after a booking's last month. */
async function sendContinue(
  loaded: NonNullable<Awaited<ReturnType<typeof loadBooking>>>,
  done: BlockInfo,
  next: BlockInfo,
  price: number,
): Promise<string> {
  const { b, student } = loaded;
  const url = renewalUrl(next, student.name, student.email);
  return sendLogged({
    bookingId: b.id,
    type: `continue:${done.month_no}`,
    to: student.email,
    subject: "Continue your Speaking Club class with Teacher Sha",
    html: continueHtml({
      name: student.name,
      doneLabel: done.label,
      next: { label: next.label, dates: next.dates, first: next.dates[0]! },
      url,
      price,
      slotsLeft: Math.max(0, next.capacity - next.taken),
      referralCode: student.referral_code,
    }),
  });
}

/**
 * Daily 11 AM MYT job:
 *  1. month-link emails, 3 days before months 2 and 3 start (to students who bought them)
 *  2. "continue your class" email the morning after a student's last paid month, while the next month is still open
 * Catches up on missed runs, and never sends once the class/booking has started.
 */
const SEND_MONTH_LINK_EMAILS = false;

export async function runMonthEmails(now = new Date(), budgetMs = 25_000) {
  const deadline = Date.now() + budgetMs;
  if (!gmailConfigured()) return { skipped: "Gmail is not connected" };
  const sb = await db();
  const blocks = await loadBlocks(sb);
  const packages = await loadPackages(sb);
  const oneMonth = packages.find((p) => p.months === 1)?.total ?? 0;
  const out = { month_links: 0, continue: 0, failed: 0 };
  const count = (r: string, key: "month_links" | "continue") => {
    if (r === "sent") out[key]++;
    else if (r === "failed") out.failed++;
  };

  for (const blk of blocks) {
    if (!timeLeft(deadline)) break;
    const first = blk.dates[0],
      last = blk.dates[blk.dates.length - 1];
    if (!first || !last) continue;

    // Month links are now all sent at payment time (confirmation email), so no separate month-link email.
    if (SEND_MONTH_LINK_EMAILS && blk.month_no >= 2 && monthLinkDue(first, now)) {
      const { data: rows } = await sb
        .from("booking_blocks")
        .select("booking_id, bookings!inner(status)")
        .eq("block_id", blk.id)
        .gt("position", 1)
        .eq("bookings.status", "confirmed");
      for (const r of rows ?? []) {
        if (!timeLeft(deadline)) break;
        try {
          count(await sendMonthLink(r.booking_id, blk.id), "month_links");
        } catch (e) {
          out.failed++;
          console.error("month link", errMsg(e));
        }
      }
    }

    const next = blocks.find((x) => x.month_no === blk.month_no + 1);
    const nextFirst = next?.dates[0];
    if (
      next &&
      nextFirst &&
      continueDue(last, nextFirst, now) &&
      next.is_open &&
      next.taken < next.capacity
    ) {
      const { data: rows } = await sb
        .from("booking_blocks")
        .select("booking_id, bookings!inner(status, student_id)")
        .eq("block_id", blk.id)
        .eq("bookings.status", "confirmed");
      for (const r of rows ?? []) {
        if (!timeLeft(deadline)) break;
        try {
          if (await emailSent(sb, r.booking_id, `continue:${blk.month_no}`)) continue;
          if (await studentCoversBlock(sb, r.bookings.student_id, next.id)) continue;
          const loaded = await loadBooking(sb, { id: r.booking_id });
          if (!loaded || loaded.student.marketing_opt_out || !loaded.student.active) continue;
          count(await sendContinue(loaded, blk, next, oneMonth), "continue");
        } catch (e) {
          out.failed++;
          console.error("continue email", errMsg(e));
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 5. WhatsApp
// ---------------------------------------------------------------------------
/**
 * Renewal reminder (the ONLY personal WhatsApp message). Class-day reminders go to the group chat by Teacher Sha.
 * Sent at 11:00 MYT the day after a month's last class (same moment as the "Continue your class" email) to students
 * who were in that month but have not booked the next one, while it is still open and has seats. One message per student per month.
 */
export async function runRenewalReminders(now = new Date()) {
  // If MAKE_RENEWAL_WEBHOOK_URL is set, each reminder is handed to Make.com, which sends the WhatsApp message.
  const makeUrl = process.env["MAKE_RENEWAL_WEBHOOK_URL"] ?? "";
  const viaMake = /^https:\/\/hook\.[a-z0-9.-]*make\.com\//i.test(makeUrl);
  // WAHA (self-hosted WhatsApp) takes priority when its address and key are set.
  const viaWaha = wahaConfigured();
  if (!viaWaha && !viaMake && !whatsappLive())
    return { skipped: "WhatsApp is not live (set WHATSAPP_LIVE=true after testing)" };
  const testMode = viaWaha && wahaTestMode();
  const batch = Math.max(1, Number(process.env["WAHA_BATCH"]) || 5); // keeps each run under Cloudflare's call limit
  let wahaOk: { ready: boolean; status: string } | undefined;
  const sb = await db();
  const blocks = await loadBlocks(sb);
  let sent = 0;
  let wouldSend = 0;
  for (const next of blocks) {
    const first = next.dates[0];
    const prev = blocks.find((x) => x.month_no === next.month_no - 1);
    const prevLast = prev?.dates[prev.dates.length - 1];
    // Same moment as the "Continue your class" email: 11:00 MYT the day after the month's last class.
    if (!first || !prev || !prevLast || !continueDue(prevLast, first, now)) continue;
    if (!next.is_open || next.taken >= next.capacity) continue;
    const { data: rows } = await sb
      .from("booking_blocks")
      .select(
        "booking_id, bookings!inner(id, status, payment_status, student_id, students!inner(*))",
      )
      .eq("block_id", prev.id)
      .eq("bookings.status", "confirmed")
      .eq("bookings.payment_status", "paid");
    for (const r of rows ?? []) {
      const b: any = r.bookings,
        s = b.students;
      if (!s.whatsapp_consent || !s.whatsapp || !s.active || s.marketing_opt_out) continue;
      if (await studentCoversBlock(sb, s.id, next.id)) continue;
      if (testMode) {
        wouldSend++; // test mode: nobody is messaged and nothing is recorded
        continue;
      }
      if (viaWaha) {
        if (sent >= batch) return { sent, more: true }; // the next run continues
        wahaOk ??= await wahaWake();
        if (!wahaOk.ready) return { sent, waiting: `WAHA not ready: ${wahaOk.status}` };
        if (sent > 0) await wahaSleep(7_000); // 7 seconds between students
      }
      const ok = await sendOnce(
        {
          type: "renewal_reminder",
          booking_id: b.id,
          student_id: s.id,
          class_date: first,
          whatsapp_number: s.whatsapp,
          scheduled_for: `${continueDate(prevLast)}T11:00:00+08:00`,
        },
        viaWaha
          ? () =>
              wahaSendText(
                s.whatsapp,
                renewalText({
                  name: s.name,
                  slots_left: Math.max(0, next.capacity - next.taken),
                  next_month: next.label,
                  first_class: fmtEn(first),
                  renew_url: renewalUrl(next, s.name, s.email),
                }),
              )
          : viaMake
          ? async () => {
              const res = await fetch(makeUrl, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  event: "renewal_reminder",
                  name: s.name,
                  phone: toE164(s.whatsapp) ?? s.whatsapp,
                  email: s.email,
                  next_month: next.label,
                  first_class: fmtEn(first),
                  slots_left: Math.max(0, next.capacity - next.taken),
                  renew_url: renewalUrl(next, s.name, s.email),
                }),
              });
              if (!res.ok) throw new Error(`Make webhook ${res.status}`);
              return "make";
            }
          : () =>
              waSendTemplate(s.whatsapp, TEMPLATE_RENEWAL(), [
                s.name,
                next.label,
                fmtEn(first),
                renewalUrl(next, s.name, s.email),
              ]),
      );
      if (ok) sent++;
    }
  }
  return testMode ? { test_mode: true, would_send: wouldSend, sent: 0 } : { sent };
}

const DONE = ["sent", "delivered", "read", "cancelled", "sending"];

/** Idempotent send: (type, booking, class_date) unique row, retried up to 3 times when failed. */
export async function sendOnce(
  row: {
    type: string;
    booking_id: string;
    student_id: string;
    class_date: string;
    whatsapp_number: string;
    scheduled_for: string;
  },
  send: () => Promise<string | undefined>,
): Promise<boolean> {
  const sb = await db();
  const { data: ex } = await sb
    .from("notifications")
    .select("*")
    .eq("type", row.type)
    .eq("booking_id", row.booking_id)
    .eq("class_date", row.class_date)
    .maybeSingle();
  if (ex && (DONE.includes(ex.status) || ex.attempts >= 3)) return false;
  if (!ex) {
    const { error } = await sb
      .from("notifications")
      .insert({ ...row, status: "sending", attempts: 1 });
    if (error) return false; // another run claimed it
  } else {
    const { data: claimed } = await sb
      .from("notifications")
      .update({ status: "sending", attempts: ex.attempts + 1 })
      .eq("id", ex.id)
      .eq("status", ex.status)
      .eq("attempts", ex.attempts)
      .select("id");
    if (!claimed?.length) return false;
  }
  try {
    const id = await send();
    await sb
      .from("notifications")
      .update({ status: "sent", sent_at: nowIso(), provider_message_id: id ?? null, error: null })
      .eq("type", row.type)
      .eq("booking_id", row.booking_id)
      .eq("class_date", row.class_date);
    return true;
  } catch (e) {
    await sb
      .from("notifications")
      .update({ status: "failed", error: errMsg(e) })
      .eq("type", row.type)
      .eq("booking_id", row.booking_id)
      .eq("class_date", row.class_date);
    return false;
  }
}

/** Admin: retry one failed WhatsApp message (same rules; never a duplicate). */
export async function retryNotification(id: string, now = new Date()) {
  if (!whatsappLive()) throw new Error("WhatsApp is not live");
  const sb = await db();
  const { data: n } = await sb
    .from("notifications")
    .select("*, students(*), bookings(id, status, payment_status, student_id)")
    .eq("id", id)
    .single();
  if (!n) throw new Error("Notification not found");
  if (n.status !== "failed")
    throw new Error(`Only failed messages can be retried (status: ${n.status})`);
  const s: any = n.students,
    b: any = n.bookings;
  if (!s?.whatsapp || !s.whatsapp_consent || !s.active)
    throw new Error("Student has no WhatsApp consent / is inactive");
  if (!b || b.status !== "confirmed") throw new Error("Booking is no longer confirmed");
  if (n.type !== "renewal_reminder") throw new Error("Unknown notification type");
  const blocks = await loadBlocks(sb);
  const next = blocks.find((x) => x.dates[0] === n.class_date);
  if (!next || !next.is_open || !monthLinkDue(n.class_date!, now))
    throw new Error("This renewal reminder is no longer relevant");
  if (await studentCoversBlock(sb, s.id, next.id))
    throw new Error("The student has already booked that month");
  const send = () =>
    waSendTemplate(s.whatsapp, TEMPLATE_RENEWAL(), [
      s.name,
      next.label,
      fmtEn(n.class_date!),
      renewalUrl(next, s.name, s.email),
    ]);
  await sb.from("notifications").update({ attempts: 0 }).eq("id", id).eq("status", "failed");
  const ok = await sendOnce(
    {
      type: n.type,
      booking_id: n.booking_id!,
      student_id: n.student_id!,
      class_date: n.class_date!,
      whatsapp_number: s.whatsapp,
      scheduled_for: n.scheduled_for ?? nowIso(),
    },
    send,
  );
  if (!ok) {
    const { data: after } = await sb.from("notifications").select("error").eq("id", id).single();
    throw new Error(after?.error ?? "Retry failed");
  }
  return "sent";
}

/** Meta delivery status + STOP opt-outs. */
export async function handleWhatsappWebhook(rawBody: string, payload: any) {
  const sb = await db();
  const { createHash } = await import("node:crypto");
  const deliveryId = createHash("sha256").update(rawBody).digest("hex");
  const { error } = await sb
    .from("whatsapp_webhook_events")
    .insert({ delivery_id: deliveryId, event: "meta", payload });
  if (error) return { status: "duplicate" };
  const rank: Record<string, number> = { sending: 0, failed: 1, sent: 2, delivered: 3, read: 4 };
  try {
    for (const entry of payload?.entry ?? []) {
      for (const ch of entry?.changes ?? []) {
        const v = ch?.value ?? {};
        for (const st of v.statuses ?? []) {
          if (!st?.id || !st?.status) continue;
          const { data: n } = await sb
            .from("notifications")
            .select("id, status")
            .eq("provider_message_id", st.id)
            .maybeSingle();
          if (!n) continue;
          if (st.status === "failed") {
            await sb
              .from("notifications")
              .update({
                status: "failed",
                error: JSON.stringify(st.errors ?? "delivery failed").slice(0, 1000),
              })
              .eq("id", n.id);
          } else if ((rank[st.status] ?? -1) > (rank[n.status] ?? -1)) {
            await sb.from("notifications").update({ status: st.status }).eq("id", n.id);
          }
        }
        for (const m of v.messages ?? []) {
          const text = String(m?.text?.body ?? m?.button?.text ?? "").trim();
          if (/^(stop|berhenti|unsubscribe)$/i.test(text) && m?.from) {
            await sb
              .from("students")
              .update({ whatsapp_consent: false })
              .eq("whatsapp", `+${String(m.from).replace(/\D/g, "")}`);
          }
        }
      }
    }
    await sb
      .from("whatsapp_webhook_events")
      .update({ processed_at: nowIso() })
      .eq("delivery_id", deliveryId);
  } catch (e) {
    await sb
      .from("whatsapp_webhook_events")
      .update({ processing_error: errMsg(e), attempts: 1 })
      .eq("delivery_id", deliveryId);
    throw e;
  }
  return { status: "processed" };
}

// ---------------------------------------------------------------------------
// 6. Admin operations
// ---------------------------------------------------------------------------
export async function cancelBooking(bookingId: string, reason: string) {
  const sb = await db();
  const loaded = await loadBooking(sb, { id: bookingId });
  if (!loaded) throw new Error("Booking not found");
  const { b, student, blocks } = loaded;
  if (b.status === "cancelled") return "already_cancelled";
  const { error } = await sb
    .from("bookings")
    .update({
      status: "cancelled",
      cancelled_at: nowIso(),
      hold_expires_at: null,
      resolution_note: reason || "Cancelled by admin",
    })
    .eq("id", bookingId);
  if (error) throw error;
  await sb
    .from("notifications")
    .update({ status: "cancelled", error: "booking cancelled" })
    .eq("booking_id", bookingId)
    .in("status", ["scheduled", "failed"]);
  // Referral credit this booking was paying with goes back to the student; credit it earned for the referrer is voided (if unused).
  await sb
    .from("student_credits")
    .update({ reserved_booking_id: null })
    .eq("reserved_booking_id", bookingId)
    .is("used_at", null);
  await sb
    .from("student_credits")
    .update({ voided_at: nowIso() })
    .eq("source_booking_id", bookingId)
    .is("used_at", null)
    .is("voided_at", null);
  const problems: string[] = [];
  for (const blk of blocks) {
    if (!blk.attendee_added || !blk.calendar_event_id) continue;
    try {
      await calRemoveAttendee(blk.calendar_event_id, student.email);
      await sb
        .from("booking_blocks")
        .update({ attendee_added: false })
        .eq("booking_id", bookingId)
        .eq("block_id", blk.id);
    } catch (e) {
      problems.push(errMsg(e));
    }
  }
  if (problems.length)
    await sb
      .from("bookings")
      .update({
        calendar_error: `Remove from calendar failed: ${problems.join(" | ")}`.slice(0, 1000),
      })
      .eq("id", bookingId);
  return problems.length ? "cancelled_calendar_pending" : "cancelled";
}

export async function setPaymentFlag(
  orderNumber: string,
  flag: "flagged" | "resolved" | "none",
  note?: string,
) {
  const sb = await db();
  const patch: { resolution_status: string; verification_result?: string } = {
    resolution_status: flag,
  };
  if (note) patch.verification_result = note.slice(0, 500);
  const { error } = await sb.from("payments").update(patch).eq("order_number", orderNumber);
  if (error) throw error;
}

export async function setWebhookResolved(id: string) {
  const sb = await db();
  await sb.from("webhook_logs").update({ status: "resolved" }).eq("id", id);
}

// ---------------------------------------------------------------------------
// 7. Scheduled housekeeping (every 10 minutes)
// ---------------------------------------------------------------------------
export async function runTick(budgetMs = 20_000) {
  const deadline = Date.now() + budgetMs;
  const sb = await db();
  const { data: expired, error: expiryError } = await sb.rpc("expire_holds");
  if (expiryError) throw expiryError;

  // Poll BCL for per-booking payment links (order number = reference).
  let checked = 0;
  if (bclCanVerify()) {
    const since = new Date(Date.now() - 3 * 864e5).toISOString();
    const { data: pending, error: pendingError } = await sb
      .from("bookings")
      .select("reference")
      .in("status", ["held", "expired"])
      .eq("payment_mode", "link")
      .neq("payment_status", "paid")
      .gte("created_at", since)
      .order("last_checked_at", { ascending: true, nullsFirst: true })
      .limit(40);
    if (pendingError) throw pendingError;
    for (const b of pending ?? []) {
      if (!timeLeft(deadline - 4000)) break;
      try {
        await verifyPayment({ reference: b.reference, source: "poll", deadline });
        checked++;
      } catch (e) {
        console.error("poll", b.reference, errMsg(e));
      }
    }
  }

  // Retry the first-month calendar step and any missing confirmation emails.
  let retried = 0;
  const { data: retry } = await sb
    .from("bookings")
    .select("id")
    .eq("status", "confirmed")
    .neq("calendar_status", "done")
    .order("confirmed_at")
    .limit(20);
  const since = new Date(Date.now() - 21 * 864e5).toISOString();
  const { data: recent } = await sb
    .from("bookings")
    .select("id, email_logs(status, attempts, email_type)")
    .eq("status", "confirmed")
    .gte("confirmed_at", since)
    .limit(200);
  const needEmail = (recent ?? [])
    .filter(
      (b: any) =>
        !(b.email_logs ?? []).some(
          (e: any) =>
            e.email_type === "confirmation" && (e.status === "sent" || (e.attempts ?? 0) >= 5),
        ),
    )
    .map((b: any) => b.id);
  const ids = [...new Set([...(retry ?? []).map((r: any) => r.id), ...needEmail])] as string[];
  for (const id of ids) {
    if (!timeLeft(deadline - 3000)) break;
    try {
      await fulfil(id, deadline);
      retried++;
    } catch (e) {
      console.error("fulfil", errMsg(e));
    }
  }
  const sheet = await syncStudentSheet();
  return { expired, checked, retried, sheet };
}

export { toCompact };

// ---------------------------------------------------------------------------
// Google Sheets export: the sheet pulls this CSV on a schedule (IMPORTDATA).
// ---------------------------------------------------------------------------
function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // Stop spreadsheet formulas from being injected by a student's typed name.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^[+-]\d[\d ]*$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const STUDENT_COLS = [
  "booked_at_myt",
  "reference",
  "name",
  "phone",
  "email",
  "months",
  "package",
  "amount_rm",
  "paid_status",
  "paid_at_myt",
  "friend_code_used",
  "own_referral_code",
];

async function studentListRows(): Promise<(string | number)[][]> {
  const sb = await db();
  const { data, error } = await sb.from("student_list").select("*");
  if (error) throw new Error(error.message);
  const rows: (string | number)[][] = [STUDENT_COLS];
  for (const r of data ?? [])
    rows.push(
      STUDENT_COLS.map((c) => {
        const v = (r as any)[c];
        return v === null || v === undefined ? "" : typeof v === "number" ? v : String(v);
      }),
    );
  return rows;
}

export async function studentListCsv(): Promise<string> {
  const rows = await studentListRows();
  return rows.map((r) => r.map((c) => csvCell(c)).join(",")).join("\n") + "\n";
}

/**
 * Copies the student list into the Google Sheet (tab "Students"). Runs every 10 minutes with the payment check
 * and right after a booking is confirmed. Never throws: a sheet problem must not break bookings.
 */
export async function syncStudentSheet(): Promise<{ synced?: number; skipped?: string; error?: string }> {
  const id = process.env["GOOGLE_SHEET_ID"] ?? "";
  if (!id) return { skipped: "GOOGLE_SHEET_ID is not set" };
  try {
    const rows = await studentListRows();
    await sheetsReplaceTab(id, "Students", rows);
    return { synced: rows.length - 1 };
  } catch (e) {
    console.error("sheet sync", errMsg(e));
    return { error: errMsg(e) };
  }
}
