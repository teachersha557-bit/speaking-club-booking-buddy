import { describe, it, expect } from "vitest";
import {
  addDays,
  classStart,
  continueDate,
  continueDue,
  dayOfWeek,
  fmtEn,
  fmtMoney,
  fmtMs,
  monthLinkDate,
  monthLinkDue,
  toE164,
} from "./schedule";

const at = (iso: string) => new Date(iso);

describe("cohort calendar (Jan–Mar 2027)", () => {
  it("5 Jan 2027 is a Tuesday and 27 Mar 2027 is a Saturday", () => {
    expect(dayOfWeek("2027-01-05")).toBe(2);
    expect(dayOfWeek("2027-03-27")).toBe(6);
    expect(fmtEn("2027-03-27")).toBe("Saturday, 27 March 2027");
    expect(fmtMs("2027-01-05")).toBe("Selasa, 5 Januari 2027");
  });
  it("class starts at 8 PM Malaysia time (12:00 UTC)", () => {
    expect(classStart("2027-01-05").toISOString()).toBe("2027-01-05T12:00:00.000Z");
  });
});

describe("month link email (3 days before the month starts)", () => {
  it("is due 3 days before the first class", () => {
    expect(monthLinkDate("2027-02-02")).toBe("2027-01-30");
    expect(monthLinkDate("2027-03-02")).toBe("2027-02-27");
  });
  it("not before 11 AM MYT on that day", () => {
    expect(monthLinkDue("2027-02-02", at("2027-01-30T02:59:00Z"))).toBe(false); // 10:59 AM MYT
    expect(monthLinkDue("2027-02-02", at("2027-01-30T03:00:00Z"))).toBe(true); // 11:00 AM MYT
  });
  it("catches up on a missed day but never after class starts", () => {
    expect(monthLinkDue("2027-02-02", at("2027-02-01T05:00:00Z"))).toBe(true);
    expect(monthLinkDue("2027-02-02", at("2027-02-02T11:59:00Z"))).toBe(true); // 7:59 PM MYT
    expect(monthLinkDue("2027-02-02", at("2027-02-02T12:00:00Z"))).toBe(false); // 8 PM MYT
  });
});

describe("continue-your-class email (morning after the last class)", () => {
  it("January ends Tue 26 Jan, so the email goes Wed 27 Jan 11 AM", () => {
    expect(continueDate("2027-01-26")).toBe("2027-01-27");
    expect(continueDue("2027-01-26", "2027-02-02", at("2027-01-27T03:00:00Z"))).toBe(true);
    expect(continueDue("2027-01-26", "2027-02-02", at("2027-01-26T14:00:00Z"))).toBe(false); // still the same evening
  });
  it("stops when the next month's first class starts (booking closes)", () => {
    expect(continueDue("2027-01-26", "2027-02-02", at("2027-02-02T11:59:00Z"))).toBe(true);
    expect(continueDue("2027-01-26", "2027-02-02", at("2027-02-02T12:00:00Z"))).toBe(false);
  });
  it("February ends Tue 23 Feb; March opens Tue 2 Mar", () => {
    expect(continueDate("2027-02-23")).toBe("2027-02-24");
    expect(addDays("2027-02-23", 7)).toBe("2027-03-02");
  });
});

describe("helpers", () => {
  it("normalises Malaysian numbers to +60", () => {
    expect(toE164("012-345 6789")).toBe("+60123456789");
    expect(toE164("abc")).toBeNull();
  });
  it("formats money", () => {
    expect(fmtMoney(107)).toBe("RM107");
    expect(fmtMoney(97.5)).toBe("RM97.50");
  });
});
