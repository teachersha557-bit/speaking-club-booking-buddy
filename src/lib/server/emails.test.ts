import { describe, expect, it } from "vitest";
import { confirmationHtml, continueHtml, monthLinkHtml } from "./pipeline.server";

const blocks = [
  {
    month: 1,
    label: "Januari 2027",
    dates: ["2027-01-05", "2027-01-12", "2027-01-19", "2027-01-26"],
  },
  {
    month: 2,
    label: "Februari 2027",
    dates: ["2027-02-02", "2027-02-09", "2027-02-16", "2027-02-23"],
  },
  { month: 3, label: "Mac 2027", dates: ["2027-03-02", "2027-03-16", "2027-03-23", "2027-03-27"] },
];
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("email wording", () => {
  it("confirmation: every month link, reminders, amounts, referral code", () => {
    const t = text(
      confirmationHtml({
        name: "Aisyah",
        reference: "TSC-ABC234",
        months: 3,
        paid: 251,
        list_price: 261,
        friend_discount: 7,
        credit_applied: 0,
        blocks,
        firstLink: "https://meet.google.com/aaa-bbbb-ccc",
        referralCode: "SHA-4F7KQ",
      }),
    );
    expect(t).toContain("Pakej: 3 bulan (12 kelas), RM261");
    expect(t).toContain("Diskaun rujukan: −RM7");
    expect(t).toContain("Jumlah dibayar: RM251");
    expect(t).toContain("Januari 2027");
    expect(t).toContain("https://meet.google.com/aaa-bbbb-ccc");
    expect(t).toContain("Februari 2027");
    expect(t).toContain("Mac 2027");
    expect(t).toContain("Tiada refund selepas pembayaran");
    expect(t).toContain("15 minit");
    expect(t).toContain("keluar dan masuk semula Google Meet".replace("keluar","Keluar"));
    expect(t).toContain("Sabtu, 27 Mac 2027");
    expect(t).toContain("sudah di-invite pada Google Calendar");
    expect(t).toContain("SHA-4F7KQ");
    expect(t).toContain("/?ref=SHA-4F7KQ#daftar");
  });
  it("1-month confirmation has no 'will be emailed' line", () => {
    const t = text(
      confirmationHtml({
        name: "A",
        reference: "TSC-ABC234",
        months: 1,
        paid: 107,
        list_price: 107,
        friend_discount: 0,
        credit_applied: 0,
        blocks: blocks.slice(0, 1),
        firstLink: "https://meet.google.com/x",
        referralCode: null,
      }),
    );
    expect(t).not.toContain("akan dihantar melalui e-mel");
    expect(t).not.toContain("Ajak kawan");
  });
  it("escapes names and links", () => {
    const h = confirmationHtml({
      name: "<b>x</b>",
      reference: "TSC-ABC234",
      months: 1,
      paid: 107,
      list_price: 107,
      friend_discount: 0,
      credit_applied: 0,
      blocks: blocks.slice(0, 1),
      firstLink: "https://x/?a=1&b=2",
      referralCode: null,
    });
    expect(h).not.toContain("<b>x</b>");
    expect(h).toContain("a=1&amp;b=2");
  });
  it("month link and continue emails", () => {
    expect(text(monthLinkHtml("Aisyah", blocks[1]!, "https://meet.google.com/feb"))).toContain(
      "all your Februari 2027 classes",
    );
    const c = text(
      continueHtml({
        name: "Aisyah",
        doneLabel: "Januari 2027",
        next: { label: "Februari 2027", dates: blocks[1]!.dates, first: "2027-02-02" },
        url: "https://site/?m=2#daftar",
        price: 107,
        slotsLeft: 3,
        referralCode: "SHA-4F7KQ",
      }),
    );
    expect(c).toContain("Register to continue here");
    expect(c).toContain("Only 3 slots left");
    expect(c).toContain("(RM107)");
    expect(c).toContain("closes when the first class starts on Tuesday, 2 February 2027, 8 PM");
  });
});
