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
  const yellow = rgb(0.992, 0.863, 0.361); // website yellow #FDDC5C
  const paleYellow = rgb(1, 0.973, 0.82);
  const paleGreen = rgb(0.894, 0.945, 0.839);
  const blue = rgb(0.1, 0.25, 0.7);
  const BOTTOM = 30;
  const need = (h: number) => {
    if (y - h < BOTTOM) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
  };
  type Opt = {
    size?: number;
    b?: boolean;
    color?: ReturnType<typeof rgb>;
    x?: number;
    r?: number; // right padding
    gap?: number;
  };
  const text = (t: string, o: Opt = {}) => {
    const size = o.size ?? 11;
    const f = o.b ? bold : font;
    for (const l of wrap(t, f, size, MAXW - (o.x ?? 0) - (o.r ?? 0))) {
      need(size + 4);
      y -= size + 2;
      page.drawText(l, { x: M + (o.x ?? 0), y, size, font: f, color: o.color ?? ink });
    }
    y -= o.gap ?? 4;
  };
  // Section heading with a yellow bar in front of it.
  const heading = (t: string, gap = 6) => {
    need(24);
    page.drawRectangle({ x: M - 10, y: y - 17, width: 5, height: 16, color: yellow });
    text(t, { size: 13, b: true, gap });
  };
  // A coloured box with text inside (measured first, so the box fits the text).
  const box = (fill: ReturnType<typeof rgb>, items: (Opt & { t: string })[]) => {
    const pad = 9;
    let h = pad * 2;
    for (const it of items) {
      const size = it.size ?? 11;
      h += wrap(it.t, it.b ? bold : font, size, MAXW - 2 * pad).length * (size + 2) + (it.gap ?? 4);
    }
    need(h + 6);
    page.drawRectangle({ x: M, y: y - h, width: MAXW, height: h, color: fill, borderColor: yellow, borderWidth: 1.2 });
    y -= pad;
    for (const it of items) text(it.t, { ...it, x: pad, r: pad });
    y -= pad + 8;
  };

  // Header band
  page.drawRectangle({ x: 0, y: H - 66, width: W, height: 66, color: yellow });
  y = H - 18;
  text("Kelas Speaking Hebat", { size: 20, b: true, gap: 1 });
  text("Tempahan disahkan", { size: 13, b: true, color: rgb(0.06, 0.35, 0.16), gap: 0 });
  y = H - 66 - 8;

  text(`Nama: ${d.name}`, { gap: 2 });
  text(`Rujukan tempahan: ${d.reference}`, { b: true, gap: 2 });
  text(
    `Pakej: ${d.months} bulan (${d.blocks.reduce((n, b) => n + b.dates.length, 0)} kelas), ${fmtMoney(d.list_price)}`,
    { gap: 2 },
  );
  if (d.friend_discount > 0) text(`Diskaun rujukan: -${fmtMoney(d.friend_discount)}`, { gap: 2 });
  if (d.credit_applied > 0)
    text(`Kredit rujukan digunakan: -${fmtMoney(d.credit_applied)}`, { gap: 2 });
  text(`Jumlah dibayar: ${fmtMoney(d.paid)}`, { size: 13, b: true, gap: 10 });

  if (d.groupUrl) {
    box(paleGreen, [
      { t: "Pastikan dah masuk group WhatsApp untuk apa-apa makluman:", b: true, gap: 2 },
      { t: d.groupUrl, color: blue, gap: 0 },
    ]);
  }

  heading("Kelas anda", 2);
  text("Setiap kelas 8-9 malam (waktu Malaysia). Link yang sama untuk semua kelas dalam satu bulan.", { size: 10, color: rgb(0.35, 0.35, 0.35), gap: 6 });
  box(paleYellow, [
    {
      t: "E-mel anda sudah di-invite pada Google Calendar untuk link Google Meet ini. Jadi anda akan dapat notification automatik daripada Google kepada peranti anda yang berdaftar dengan Gmail tersebut.",
      size: 10,
      gap: 0,
    },
  ]);
  for (const b of d.blocks) {
    text(b.label, { b: true, gap: 2 });
    text(b.link ? `Google Meet: ${b.link}` : "Link anda akan dihantar melalui e-mel sebentar lagi.", {
      color: blue,
      gap: 2,
    });
    for (let i = 0; i < b.dates.length; i += 2) {
      need(14);
      y -= 12;
      b.dates.slice(i, i + 2).forEach((dt, k) => {
        page.drawText(`- ${fmtMs(dt)}`, { x: M + 10 + k * (MAXW / 2), y, size: 10, font, color: ink });
      });
    }
    y -= 6;
  }

  heading("Peringatan ringkas");
  for (const r of REMINDER_LINES) text(`- ${r}`, { size: 9.5, x: 6, gap: 1 });
  y -= 2;

  if (d.referralCode) {
    need(150);
    heading("Ajak kawan, dapat diskaun tambahan", 4);
    box(paleYellow, [
      { t: `Kod rujukan anda: ${d.referralCode}`, size: 12, b: true, gap: 3 },
      {
        t: `Link kongsi anda: ${referralLink(process.env["PUBLIC_SITE_URL"] || "https://kelas-speaking-hebat.teachersha557.workers.dev", d.referralCode)}`,
        size: 10,
        color: blue,
        gap: 3,
      },
      {
        t: "Kongsi link ini untuk terus ajak kawan yang lain. Bila kawan anda klik link ini, borang pendaftaran akan terbuka dengan kod anda sudah diisi.",
        size: 10,
        gap: 3,
      },
      {
        t: "Kawan anda dapat diskaun RM7, dan anda pun dapat kredit RM7 selepas kawan anda membayar. Kredit sah selama 1 bulan dan digunakan secara automatik pada tempahan kelas anda yang seterusnya dengan Teacher Sha (termasuk kelas 1-to-1).",
        size: 10,
        gap: 0,
      },
    ]);
  }
  text("Tak sabar nak jumpa anda! Jumpa dalam kelas nanti.", { b: true, gap: 2 });
  text("Teacher Sha");
  return pdf.save();
}
