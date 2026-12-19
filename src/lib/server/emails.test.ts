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
    expect(t).toContain("Package: 3 months (12 classes), RM261");
    expect(t).toContain("Referral discount: −RM7");
    expect(t).toContain("Paid: RM251");
    expect(t).toContain("Your Januari 2027 class link");
    expect(t).toContain("https://meet.google.com/aaa-bbbb-ccc");
    expect(t).toContain("Your Februari 2027 class link");
    expect(t).toContain("Your Mac 2027 class link");
    expect(t).toContain("No refunds for paid classes");
    expect(t).toContain("within 15 minutes");
    expect(t).toContain("rejoin the Google Meet");
    expect(t).toContain("Saturday, 27 March 2027, 8–9 PM");
    expect(t).toContain("SHA-4F7KQ");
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
    expect(t).not.toContain("will be emailed");
    expect(t).not.toContain("Share & save");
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
