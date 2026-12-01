import assert from "node:assert/strict";
import {
  expandRange,
  formatSlotRanges,
  groupSlotsByHour,
  hourOptions,
  minuteOptions,
  rangesToSlots,
  slotsToRanges,
} from "../src/lib/slotRanges.js";
import { recommendSlots } from "../src/lib/recommendedSlots.js";
import { filterAvailableSlots } from "../src/lib/bookingSlots.js";

assert.deepEqual(expandRange("09:00", "09:15"), ["09:00", "09:05", "09:10", "09:15"]);
assert.deepEqual(expandRange("09:00", "09:00"), ["09:00"]);
assert.deepEqual(expandRange("10:00", "09:00"), []);
assert.deepEqual(expandRange("", "09:00"), []);
assert.equal(expandRange("09:00", "13:00").length, 49);

// Overlapping ranges are merged, incomplete rows are ignored.
const merged = rangesToSlots([
  { from: "16:00", to: "16:10" },
  { from: "09:00", to: "09:10" },
  { from: "09:05", to: "09:15" },
  { from: "", to: "" },
]);
assert.deepEqual(merged, ["09:00", "09:05", "09:10", "09:15", "16:00", "16:05", "16:10"]);
assert.deepEqual(slotsToRanges(merged), [
  { from: "09:00", to: "09:15" },
  { from: "16:00", to: "16:10" },
]);
assert.equal(formatSlotRanges(merged), "⁦09:00–09:15⁩, ⁦16:00–16:10⁩");

// Existing half-hour schedules are kept exactly as they are.
const legacy = ["20:30", "20:00", "21:00"];
assert.deepEqual(rangesToSlots(slotsToRanges(legacy)), ["20:00", "20:30", "21:00"]);
assert.equal(formatSlotRanges(legacy), "20:00, 20:30, 21:00");

assert.ok(minuteOptions("").includes("55"));
assert.equal(minuteOptions("").length, 12);
assert.ok(minuteOptions("09:07").includes("07"), "off-grid value stays selectable");
assert.ok(hourOptions("05:00").includes("05"));

assert.deepEqual(groupSlotsByHour(["10:05", "09:55", "10:00"]), [
  { hour: "09", slots: ["09:55"] },
  { hour: "10", slots: ["10:00", "10:05"] },
]);

// The 90-minute block after a booking applies on the 5-minute grid.
const open = filterAvailableSlots(expandRange("08:00", "13:00"), [
  { time: "10:05", status: "confirmed" },
]);
assert.ok(open.includes("08:35"));
assert.ok(!open.includes("08:40"));
assert.ok(!open.includes("11:30"));
assert.ok(open.includes("11:35"));

// Recommendations keep the day tight around existing bookings.
const day = rangesToSlots([{ from: "09:00", to: "18:00" }]);
const booked = [{ time: "09:00", status: "confirmed" }];
const free = filterAvailableSlots(day, booked);
const picks = recommendSlots(free, booked);
assert.equal(picks.length, 4);
assert.equal(picks[0], "10:30");
assert.ok(picks.every((time) => free.includes(time)));
for (let i = 1; i < picks.length; i += 1) {
  const gap = Number(picks[i].slice(0, 2)) * 60 + Number(picks[i].slice(3)) - (Number(picks[i - 1].slice(0, 2)) * 60 + Number(picks[i - 1].slice(3)));
  assert.ok(gap >= 30);
}
assert.equal(recommendSlots(day, [])[0], "09:00");
assert.deepEqual(recommendSlots([], booked), []);
const mid = [{ time: "13:00", status: "confirmed" }];
const midPicks = recommendSlots(filterAvailableSlots(day, mid), mid);
assert.ok(midPicks.includes("09:00") && midPicks.includes("14:30") && midPicks.includes("11:30"));

console.log("slot range tests passed");
