import test from "node:test";
import assert from "node:assert/strict";
import { migratedD1 } from "./test-support/sqlite-d1.mjs";
import { generateAttendanceMonthlySummary } from "./attendance-worker.js";
test("Monthly summary verifies valid punches and preserves overnight work date",async()=>{
  const db=migratedD1("../attendance-migrations/");
  try {
    let seq=0;
    const add=async(date,type,time,result="allowed")=>db.prepare("INSERT INTO attendance_records(id,employee_uid,employee_doc_id,type,server_time,location_lat,location_lng,location_accuracy,result,accuracy_accepted,created_by_uid,created_by_role,created_at,updated_at,work_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("record-"+(++seq),"uid","employee",type,time,0,0,1,result,1,"uid","employee",time,time,date).run();
    await add("2026-11-01","check_in","2026-11-01T12:00:00Z");
    await add("2026-11-01","check_out","2026-11-01T20:00:00Z");
    await add("2026-11-30","check_in","2026-11-30T17:00:00Z");
    await add("2026-11-30","check_out","2026-12-01T01:00:00Z");
    await add("2026-11-02","check_in","2026-11-02T12:00:00Z");
    await add("2026-11-03","check_in","2026-11-03T12:00:00Z");
    await add("2026-11-03","check_out","2026-11-03T11:00:00Z");
    await add("2026-11-04","check_in","2026-11-04T12:00:00Z");
    await add("2026-11-04","check_in","2026-11-04T12:01:00Z");
    await add("2026-11-04","check_out","2026-11-04T20:00:00Z");
    await add("2026-11-05","check_in","2026-11-05T12:00:00Z");
    await add("2026-11-05","check_out","2026-11-06T13:00:00Z");
    await add("2026-11-01","check_out","2026-11-01T21:00:00Z","rejected");
    const november=await generateAttendanceMonthlySummary(db,"uid","2026-11");
    assert.equal(november.workedMinutes,960);
    assert.equal(november.rejectedCount,1);
    const december=await generateAttendanceMonthlySummary(db,"uid","2026-12");
    assert.equal(december.workedMinutes,0);
    const replay=await generateAttendanceMonthlySummary(db,"uid","2026-11");
    assert.equal(replay.workedMinutes,960);
    const count=await db.prepare("SELECT COUNT(*) AS total FROM attendance_monthly_summaries WHERE employee_uid=? AND year_month=?").bind("uid","2026-11").first();
    assert.equal(count.total,1);
    console.log("VERIFIED_MONTHLY_WORKED_MINUTES:",november.workedMinutes);
    console.log("VERIFIED_OVERNIGHT_MONTH_BOUNDARY");
    console.log("VERIFIED_INVALID_AND_DUPLICATE_PUNCH_EXCLUSION");
    console.log("VERIFIED_MONTHLY_SUMMARY_IDEMPOTENCY");
  } finally { db.database.close(); }
});
