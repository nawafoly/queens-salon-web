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

test("B03-D21 canonical document isolation",async()=>{
  const db=migratedD1("../attendance-migrations/");
  try {
    let seq=0;
    const add=async(doc,type,time,result="allowed")=>db.prepare("INSERT INTO attendance_records(id,employee_uid,employee_doc_id,type,server_time,location_lat,location_lng,location_accuracy,result,accuracy_accepted,created_by_uid,created_by_role,created_at,updated_at,work_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("isolation-"+(++seq),"shared-uid",doc,type,time,0,0,1,result,1,"shared-uid","employee",time,time,"2026-11-10").run();
    await add("employee-a","check_in","2026-11-10T12:00:00Z");
    await add("employee-a","check_out","2026-11-10T20:00:00Z");
    await add("employee-b","check_in","2026-11-10T10:00:00Z");
    await add("employee-b","check_out","2026-11-10T21:00:00Z");
    await add("employee-b","check_in","2026-11-10T09:00:00Z","rejected");
    await add("","check_in","2026-11-10T08:00:00Z");
    const summary=await generateAttendanceMonthlySummary(db,"shared-uid","2026-11","employee-a");
    assert.equal(summary.employeeDocId,"employee-a");
    assert.equal(summary.workedMinutes,480);
    assert.equal(summary.checkInCount,1);
    assert.equal(summary.checkOutCount,1);
    assert.equal(summary.rejectedCount,0);
    assert.equal(summary.sourceRecordsCount,2);
    const saved=await db.prepare("SELECT * FROM attendance_monthly_summaries WHERE employee_uid=? AND year_month=?").bind("shared-uid","2026-11").first();
    assert.equal(saved.employee_doc_id,"employee-a");
    assert.equal(saved.worked_minutes,480);
    await assert.rejects(()=>generateAttendanceMonthlySummary(db,"shared-uid","2026-11","employee-b"),/attendance_monthly_summary_identity_conflict/);
    const preserved=await db.prepare("SELECT employee_doc_id,worked_minutes FROM attendance_monthly_summaries WHERE employee_uid=? AND year_month=?").bind("shared-uid","2026-11").first();
    assert.equal(preserved.employee_doc_id,"employee-a");
    assert.equal(preserved.worked_minutes,480);
    console.log("VERIFIED_MONTHLY_IDENTITY_OVERWRITE_BLOCKED");
    console.log("VERIFIED_CANONICAL_DOCUMENT_ISOLATION");
    console.log("VERIFIED_CONFLICTING_RECORD_EXCLUSION");
    console.log("VERIFIED_MONTHLY_SUMMARY_MINUTES:",summary.workedMinutes);
  } finally { db.database.close(); }
});

test("B03-D31 monthly metadata preservation",async()=>{
  const db=migratedD1("../attendance-migrations/");
  try {
    let seq=0;
    const add=async(type,time,device,result="allowed")=>db.prepare("INSERT INTO attendance_records(id,employee_uid,employee_doc_id,type,server_time,location_lat,location_lng,location_accuracy,result,accuracy_accepted,created_by_uid,created_by_role,created_at,updated_at,device_info) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("metadata-"+(++seq),"uid","employee",type,time,0,0,1,result,1,"uid","employee",time,time,JSON.stringify({deviceId:device})).run();
    await add("check_in","2026-06-01T05:00:00Z","device-a");
    await add("check_out","2026-06-01T14:00:00Z","device-a");
    await add("check_in","2026-06-02T05:10:00Z","device-b");
    await add("check_out","2026-06-02T14:10:00Z","device-b");
    await add("check_in","2026-06-03T05:00:00Z","device-rejected","rejected");
    await add("check_in","2026-07-01T05:00:00Z","device-july");
    for (const zoneId of ["main-office","project-zone","outside-month-zone"]) {
      await db.prepare("INSERT INTO work_zones(id,name,type,center_lat,center_lng,radius_meters,active,created_at,updated_at,created_by_uid,updated_by_uid) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(zoneId,zoneId,"radius",24.7,46.6,100,1,"2026-01-01","2026-01-01","test-admin","test-admin").run();
    }

await db.prepare("UPDATE attendance_records SET zone_id=? WHERE id IN (?,?)").bind("main-office","metadata-1","metadata-2").run();
    await db.prepare("UPDATE attendance_records SET zone_id=? WHERE id IN (?,?)").bind("project-zone","metadata-3","metadata-4").run();
    await db.prepare("UPDATE attendance_records SET zone_id=? WHERE id=?").bind("main-office","metadata-5").run();
    await db.prepare("UPDATE attendance_records SET zone_id=? WHERE id=?").bind("outside-month-zone","metadata-6").run();

const before=await db.prepare("SELECT * FROM attendance_records ORDER BY id").all();
    const summary=await generateAttendanceMonthlySummary(db,"uid","2026-06","employee");
    const replay=await generateAttendanceMonthlySummary(db,"uid","2026-06","employee");
    assert.equal(summary.workedMinutes,1080);
    assert.equal(summary.presentDays,2);
    assert.equal(summary.sourceRecordsCount,5);
    assert.equal(summary.rejectedCount,1);
    assert.equal(Date.parse(summary.firstCheckIn),Date.parse("2026-06-01T05:00:00Z"));
    assert.equal(Date.parse(summary.lastCheckOut),Date.parse("2026-06-02T14:10:00Z"));
    assert.deepEqual([...summary.deviceIds].sort(),["device-a","device-b","device-rejected"]);
    assert.deepEqual([...summary.zoneIds].sort(),["main-office","project-zone"]);
    console.log("VERIFIED_MONTHLY_ZONE_IDS");

assert.equal(replay.id,summary.id);
    assert.deepEqual(await db.prepare("SELECT * FROM attendance_records ORDER BY id").all(),before);
    console.log("VERIFIED_MONTHLY_METADATA");
    console.log("VERIFIED_SOURCE_RECORDS_UNCHANGED");
    console.log("VERIFIED_MONTHLY_WORKED_MINUTES:",summary.workedMinutes);
  } finally { db.database.close(); }
});
