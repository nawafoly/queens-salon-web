import test from "node:test";
import assert from "node:assert/strict";
import { attendanceEvidenceReview as review } from "../src/helpers/hr/attendanceEvidenceReview.js";
const date = "2026-11-16";
const punch = (type, time) => ({type, serverTime: time});
const i = punch("check_in", date + "T12:00:00Z");
const o = punch("check_out", date + "T20:00:00Z");
for (const [name, rows, expected] of [
 ["normal", [i,o], null],
 ["duplicate", [i,punch("check_in",date+"T12:24:20Z"),o], "duplicate"],
 ["20 hours", [i,punch("check_out","2026-11-17T08:00:00Z")], "late_checkout"],
 ["reversed", [i,punch("check_out",date+"T11:00:00Z")], "invalid_duration"],
 ["open session", [i], null],
 ["deadline inclusive", [i,punch("check_out",date+"T23:00:00Z")], null],
]) test(name, () => assert.equal(review(rows,date,"15:00","23:00"),expected));
test("overnight shift", () => assert.equal(review([punch("check_in",date+"T19:00:00Z"),punch("check_out","2026-11-17T03:00:00Z")],date,"22:00","06:00"),null));
