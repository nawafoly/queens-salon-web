import test from "node:test";
import assert from "node:assert/strict";
import { classifyAttendanceDuration as classify } from "../src/helpers/hr/attendanceDuration.js";
import { calculateAttendanceDisciplineDay as calc } from "../src/helpers/hr/attendanceDiscipline.ts";
import { computeAttendanceDay, summarizeAttendanceForPayroll } from "../src/helpers/hr/attendanceCalculations.ts";
const start = "2026-12-01T12:00:00Z";
const cases = [["normal",start,"2026-12-01T20:00:00Z","valid",480],["overnight","2026-12-01T17:00:00Z","2026-12-02T01:00:00Z","valid",480],["overtime",start,"2026-12-01T22:00:00Z","valid",600],["missing",start,null,"incomplete",null],["invalid",start,"invalid","invalid_timestamp",null],["reversed",start,"2026-12-01T11:00:00Z","invalid_sequence",null],["equal",start,start,"invalid_sequence",null],["below_limit",start,"2026-12-02T11:59:59Z","valid",1440],["limit",start,"2026-12-02T12:00:00Z","duration_review_required",1440],["excessive",start,"2026-12-03T12:00:00Z","duration_review_required",2880]];
for (const [name,a,b,status,minutes] of cases) {
  test("Duration classification: "+name,()=>assert.deepEqual(classify(a,b),{status,minutes}));
}
for (const [name,a,b,status,minutes] of cases.slice(0,7)) {
  test("Shared attendance duration: "+name,()=>{
    const valid=status==="valid";
    const schedule=name==="overnight"?{startTime:"20:00",endTime:"04:00"}:{startTime:"15:00",endTime:"23:00"};
    const records=[{type:"check_in",serverTime:a},...(b?[{type:"check_out",serverTime:b}]:[])];
    const day=computeAttendanceDay("2026-12-01",records,schedule);
    const discipline=calc({date:"2026-12-01",scheduledStart:schedule.startTime,scheduledEnd:schedule.endTime,checkInAt:a,checkOutAt:b,isScheduledWorkDay:true});
    assert.equal(day.isComplete,valid);
    assert.equal(day.actualHours,valid?minutes/60:0);
    assert.equal(discipline.actualWorkedHours,valid?minutes/60:0);
    assert.equal(day.durationStatus,status); assert.equal(discipline.durationStatus,status); if(!valid){assert.equal(day.missingHours,0);assert.equal(day.overtimeHours,0);assert.equal(discipline.missingHours,0);assert.equal(discipline.extraHours,0);}
  });
}

test("Overnight punches remain in canonical work date",()=>{const result=summarizeAttendanceForPayroll([{type:"check_in",serverTime:"2026-11-30T17:00:00Z",workDate:"2026-11-30"},{type:"check_out",serverTime:"2026-12-01T01:00:00Z",workDate:"2026-11-30"}],{startTime:"20:00",endTime:"04:00"});assert.equal(result.days.length,1);assert.equal(result.days[0].date,"2026-11-30");assert.equal(result.actualHours,8);assert.equal(result.completeDays,1);});
