import test from "node:test";
import assert from "node:assert/strict";
import { mergeAttendanceIntervals as merge, attendanceIntervalMinutes as minutes, intersectAttendanceIntervals as intersect, subtractAttendanceIntervals as subtract, clipAttendanceIntervals as clip } from "../src/helpers/hr/attendanceIntervalMath.js";

test("B03-E03 overlapping intervals merge without duplicate minutes",()=>assert.deepEqual(merge([[480,540],[510,570]]),[[480,570]]));
test("B03-E03 adjacent intervals merge",()=>assert.deepEqual(merge([[480,510],[510,540]]),[[480,540]]));
test("B03-E03 independent intervals remain separate",()=>assert.deepEqual(merge([[600,660],[480,540]]),[[480,540],[600,660]]));
test("B03-E03 invalid intervals contribute no minutes",()=>assert.equal(minutes([[500,480],[500,500],[NaN,600]]),0));
test("B03-E03 overlapping permissions count only once",()=>assert.equal(minutes([[480,540],[510,570]]),90));
test("B03-E03 paid permission outside missing segment covers nothing",()=>assert.equal(minutes(intersect([[660,720]],[[480,540]])),0));
test("B03-E03 partially covered lateness leaves thirty minutes",()=>assert.equal(minutes(subtract([[480,540]],[[480,510]])),30));
test("B03-E03 permission outside scheduled shift contributes nothing",()=>assert.equal(minutes(clip([[1020,1080]],480,960)),0));
test("B03-E03 unpaid permission inside presence adds independent shortage",()=>assert.equal(minutes([[930,960],...intersect([[660,690]],[[480,930]])]),60));
test("B03-E03 unpaid permission overlapping absence is not duplicated",()=>assert.equal(minutes([[480,540],[510,570]]),90));
test("B03-E03 overnight clipping preserves next-day offsets",()=>assert.equal(minutes(clip([[1500,1560]],1320,1800)),60));
test("B03-E03 subtract splits a scheduled interval",()=>assert.deepEqual(subtract([[480,960]],[[660,720]]),[[480,660],[720,960]]));
test("B03-E03 fully covered shortage becomes empty",()=>assert.deepEqual(subtract([[480,540]],[[470,550]]),[]));
test("B03-E03 empty evidence produces zero",()=>assert.equal(minutes([]),0));
