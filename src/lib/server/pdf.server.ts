// A small PDF copy of the booking confirmation (attached to the confirmation email).
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { fmtMoney, fmtMs } from "../schedule";
import { referralLink } from "../booking-rules";

export const REMINDER_LINES = [
  "Tiada refund selepas pembayaran. Slot boleh ditukar kepada 1 pelajar lain sahaja. WhatsApp Teacher untuk maklumkan.",
  "Masa kelas adalah tetap. Jika anda tidak hadir, tiada kelas ganti.",
  "Kelas dibatalkan jika tiada pelajar hadir dalam masa 15 minit selepas kelas bermula dan tiada gantian.",
  "Urusan teknikal adalah tanggungjawab pelajar sebelum kelas bermula. Tak dengar atau tak nampak? Keluar dan masuk semula Google Meet.",
  "Nauzubillah, jika Teacher tidak dapat hadir kerana kecemasan, Teacher akan maklum melalui WhatsApp dan tarikh kelas gantian serta rakaman kelas akan diberikan.",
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
  text("Tempahan disahkan", { size: 13, color: rgb(0.1, 0.45, 0.2), gap: 10 });
  text(`Nama: ${d.name}`, { gap: 2 });
  text(`Rujukan tempahan: ${d.reference}`, { b: true, gap: 2 });
  text(
    `Pakej: ${d.months} bulan (${d.blocks.reduce((n, b) => n + b.dates.length, 0)} kelas), ${fmtMoney(d.list_price)}`,
    { gap: 2 },
  );
  if (d.friend_discount > 0) text(`Diskaun rujukan: -${fmtMoney(d.friend_discount)}`, { gap: 2 });
  if (d.credit_applied > 0)
    text(`Kredit rujukan digunakan: -${fmtMoney(d.credit_applied)}`, { gap: 2 });
  text(`Jumlah dibayar: ${fmtMoney(d.paid)}`, { b: true, gap: 10 });

  if (d.groupUrl) {
    text("Pastikan dah masuk group WhatsApp untuk apa-apa makluman:", { size: 11, b: true, gap: 2 });
    text(d.groupUrl, { size: 11, color: rgb(0.1, 0.25, 0.7), gap: 10 });
  }

  text("Kelas anda (link yang sama untuk semua kelas dalam satu bulan)", { size: 13, b: true, gap: 6 });
  for (const b of d.blocks) {
    text(b.label, { b: true, gap: 2 });
    text(b.link ? `Google Meet: ${b.link}` : "Link anda akan dihantar melalui e-mel sebentar lagi.", {
      color: rgb(0.1, 0.25, 0.7),
      gap: 2,
    });
    for (const dt of b.dates) text(`- ${fmtMs(dt)}, 8-9 malam (waktu Malaysia)`, { size: 10, x: 10, gap: 0 });
    y -= 4;
  }

  text("Peringatan ringkas", { size: 13, b: true, gap: 6 });
  for (const r of REMINDER_LINES) text(`- ${r}`, { size: 10, x: 6, gap: 2 });
  y -= 4;

  if (d.referralCode) {
    text("Ajak kawan, dapat diskaun tambahan", { size: 13, b: true, gap: 4 });
    text(`Kod rujukan anda: ${d.referralCode}`, { b: true, gap: 3 });
    text(
      `Link kongsi anda: ${referralLink(process.env["PUBLIC_SITE_URL"] || "https://kelas-speaking-hebat.teachersha557.workers.dev", d.referralCode)}`,
      { size: 10, color: rgb(0.1, 0.25, 0.7), gap: 3 },
    );
    text(
      "Kongsi link ini untuk terus ajak kawan yang lain. Bila kawan anda klik link ini, borang pendaftaran akan terbuka dengan kod anda sudah diisi.",
      { size: 10, gap: 3 },
    );
    text(
      "Kawan anda dapat diskaun RM7, dan anda pun dapat kredit RM7 selepas kawan anda membayar. Kredit sah selama 1 bulan dan digunakan secara automatik pada tempahan kelas anda yang seterusnya dengan Teacher Sha (termasuk kelas 1-to-1).",
      { size: 10, gap: 10 },
    );
  }
  text("Tak sabar nak jumpa anda! Jumpa dalam kelas nanti.", { b: true, gap: 2 });
  text("Teacher Sha");
  return pdf.save();
}
