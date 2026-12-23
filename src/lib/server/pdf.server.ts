// A small PDF copy of the booking confirmation (attached to the confirmation email).
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { fmtEn, fmtMoney } from "../schedule";
import { referralLink } from "../booking-rules";

export const REMINDER_LINES = [
  "No refunds for paid classes. You can gift your remaining classes to 1 friend, just WhatsApp Teacher in advance.",
  "Missed a class? It is forfeited (no replacement or refund).",
  "If no student joins within 15 minutes, the class is cancelled.",
  "Technical issues are the student's responsibility. Can't hear or see? Leave and rejoin the Google Meet.",
  "Na'udzubillah, if Teacher has an emergency, she will tell the WhatsApp group and give a replacement class with the recording.",
];

export interface PdfData {
  name: string;
  reference: string;
  months: number;
  paid: number;
  list_price: number;
  friend_discount: number;
  credit_applied: number;
  blocks: { label: string; dates: string[]; link: string | null }[];
  referralCode: string | null;
  groupUrl: string;
}

// Standard PDF fonts only draw basic Latin; replace anything else so drawing never throws.
const clean = (s: string) =>
  s
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\x20-\x7E]/g, "");

function wrap(text: string, font: PDFFont, size: number, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of clean(text).split(/\s+/)) {
    const t = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(t, size) > max && line) {
      out.push(line);
      line = w;
    } else line = t;
  }
  if (line) out.push(line);
  return out;
}

export async function confirmationPdf(d: PdfData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595,
    H = 842,
    M = 48,
    MAXW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const ink = rgb(0.13, 0.13, 0.13);
  const need = (h: number) => {
    if (y - h < M) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
  };
  const text = (
    t: string,
    o: {
      size?: number;
      b?: boolean;
      color?: ReturnType<typeof rgb>;
      x?: number;
      gap?: number;
    } = {},
  ) => {
    const size = o.size ?? 11;
    const f = o.b ? bold : font;
    for (const l of wrap(t, f, size, MAXW - (o.x ?? 0))) {
      need(size + 4);
      y -= size + 2;
      page.drawText(l, { x: M + (o.x ?? 0), y, size, font: f, color: o.color ?? ink });
    }
    y -= o.gap ?? 4;
  };

  text("Kelas Speaking Hebat", { size: 20, b: true, gap: 2 });
  text("Booking confirmed", { size: 13, color: rgb(0.1, 0.45, 0.2), gap: 14 });
  text(`Name: ${d.name}`, { gap: 2 });
  text(`Booking reference: ${d.reference}`, { b: true, gap: 2 });
  text(
    `Package: ${d.months} month${d.months > 1 ? "s" : ""} (${d.blocks.reduce((n, b) => n + b.dates.length, 0)} classes), ${fmtMoney(d.list_price)}`,
    { gap: 2 },
  );
  if (d.friend_discount > 0) text(`Referral discount: -${fmtMoney(d.friend_discount)}`, { gap: 2 });
  if (d.credit_applied > 0)
    text(`Referral credit used: -${fmtMoney(d.credit_applied)}`, { gap: 2 });
  text(`Paid: ${fmtMoney(d.paid)}`, { b: true, gap: 14 });

  text("Your classes (same link for all classes in a month)", { size: 13, b: true, gap: 6 });
  for (const b of d.blocks) {
    text(b.label, { b: true, gap: 2 });
    text(b.link ? `Google Meet: ${b.link}` : "Your link will be emailed to you shortly.", {
      color: rgb(0.1, 0.25, 0.7),
      gap: 2,
    });
    for (const dt of b.dates) text(`- ${fmtEn(dt)}, 8-9 PM (Malaysia time)`, { x: 10, gap: 1 });
    y -= 8;
  }

  text("Quick reminders", { size: 13, b: true, gap: 6 });
  for (const r of REMINDER_LINES) text(`- ${r}`, { size: 10, x: 6, gap: 3 });
  y -= 8;

  if (d.referralCode) {
    text("Get an extra discount", { size: 13, b: true, gap: 4 });
    text(`Your affiliate code: ${d.referralCode}`, { b: true, gap: 3 });
    text(
      `Your share link: ${referralLink(process.env["PUBLIC_SITE_URL"] || "https://kelas-speaking-hebat.teachersha557.workers.dev", d.referralCode)}`,
      { size: 10, gap: 3 },
    );
    text(
      "Get an extra RM7 discount for you and your friend when you promote this class to them. Just make sure they enter your code during registration.",
      { size: 10, gap: 3 },
    );
    text(
      "Your credit is valid for 1 month and is applied automatically to your next class booking with Teacher Sha (inclusive of 1-to-1 class).",
      { size: 10, gap: 10 },
    );
  }
  if (d.groupUrl) {
    text("Join our Kelas Speaking Hebat Group (WhatsApp) to get updates:", { size: 10, gap: 2 });
    text(d.groupUrl, { size: 10, color: rgb(0.1, 0.25, 0.7), gap: 10 });
  }
  text("Can't wait to see you soon! Jumpa dalam kelas nanti.", { b: true, gap: 2 });
  text("Teacher Sha");
  return pdf.save();
}
