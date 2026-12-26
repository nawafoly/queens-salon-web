import { useEffect, useState } from "react";
import { fetchCompleteAttendanceRecordsFromWorker, reviewAttendancePunchFromWorker, type AttendanceWorkerRecord } from "../../services/attendanceWorkerService";
import { attendanceReconciliationMessage } from "../../services/attendanceOperationClient";
import { useEmployeeLanguage } from "./employeeLanguage";

export default function AttendancePunchReview({ employeeId, employeeUid, date, canExclude, canRestore, onReload }: {
  employeeId: string; employeeUid: string; date: string;
  canExclude: boolean; canRestore: boolean; onReload: () => void;
}) {
  const { tr, language } = useEmployeeLanguage();
  const [records, setRecords] = useState<AttendanceWorkerRecord[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selection, setSelection] = useState<{ record: AttendanceWorkerRecord; action: "exclude_record" | "restore_record" | "correct_record_time" } | null>(null);
  const [reason, setReason] = useState("");
  const [correctedDate, setCorrectedDate] = useState("");
  const [correctedTime, setCorrectedTime] = useState("");
  const nextDate = new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const correcting = selection?.action === "correct_record_time";
  const validCorrection = !correcting || Boolean(correctedDate && /^\d{2}:\d{2}$/.test(correctedTime) &&
    (correctedDate === date || (selection?.record.type === "check_out" && correctedDate === nextDate)));
  useEffect(() => {
    let active = true;
    setRecords(null);
    fetchCompleteAttendanceRecordsFromWorker({ employeeUid, employeeDocId: employeeId, fromDate: date, toDate: date })
      .then(data => { if (active) setRecords(data.records); })
      .catch(err => { if (active) setError(String(err?.message || err)); });
    return () => { active = false; };
  }, [employeeId, employeeUid, date, revision]);

  async function save() {
    if (!selection || busy || !reason.trim() || !records || !validCorrection ||
        (selection.action === "exclude_record" ? !canExclude : !canRestore)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await reviewAttendancePunchFromWorker({
        employeeUid, employeeId, date, recordId: selection.record.id,
        expectedServerTime: selection.record.serverTime, action: selection.action, note: reason,
        ...(correcting ? {correctedDate, correctedTime} : {}),
      });
      setNotice(attendanceReconciliationMessage(result, language === "en") ||
        tr("تم حفظ المراجعة وإعادة احتساب الأثر المالي.", "Review saved and financial impact reconciled."));
      setSelection(null); setReason(""); setRecords(null); setRevision(value => value + 1);
      onReload();
    } catch (err) {
      setError(String((err as Error)?.message || err));
    } finally { setBusy(false); }
  }

  return <section className="dsv2-card dsv2-card--padded dsv2-stack dsv2-stack--sm">
    <h3>{tr("مراجعة البصمات الأصلية", "Original punch review")}</h3>
    <p>{tr("صحح وقت بصمة محددة أو استبعدها أو استعدها مع حفظ الدليل الأصلي في سجل التدقيق.", "Correct, exclude or restore an individual punch with original evidence retained in the audit log.")}</p>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy} onClick={() => { setError(""); setSelection(null); setRecords(null); setRevision(value=>value+1); }}>{tr("تحديث البصمات", "Refresh punches")}</button>
    {records === null ? (!error && <p>{tr("جاري تحميل السجلات...", "Loading records...")}</p>) : records.length === 0 ? <p>{tr("لا توجد بصمات.", "No punches.")}</p> : records.map(record => {
      const excluded = record.administrativelyExcluded === true && record.rejectionReason === "admin_excluded_punch";
      const allowed = record.result === "allowed";
      const action = excluded ? "restore_record" : "exclude_record";
      return <div key={record.id} className="dsv2-card dsv2-card--padded dsv2-stack dsv2-stack--sm">
        <strong>{record.type === "check_in" ? tr("حضور", "Check-in") : tr("انصراف", "Check-out")} · {new Date(record.serverTime).toLocaleString(language === "en" ? "en-GB" : "ar-SA-u-nu-latn", { timeZone: "Asia/Riyadh", dateStyle:"short", timeStyle:"medium" })}</strong>
        <span>{record.zoneName || "—"} · {excluded ? tr("مستبعدة من الاحتساب", "Excluded from calculation") : allowed ? tr("محتسبة", "Included") : tr("مرفوضة من النظام", "Rejected by system")}</span>
        <small dir="ltr">{record.id}</small>
        {allowed && canRestore && <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy || Boolean(selection)} onClick={() => {
          const local = new Date(Date.parse(record.serverTime) + 3 * 3600000).toISOString();
          setCorrectedDate(local.slice(0,10)); setCorrectedTime(local.slice(11,16));
          setSelection({record, action:"correct_record_time"}); setReason("");
        }}>{tr("تصحيح وقت هذه البصمة", "Correct this punch time")}</button>}
        {(excluded ? canRestore : allowed && canExclude) && <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy || Boolean(selection)} onClick={() => {setSelection({record, action}); setReason("");}}>{excluded ? tr("استعادة البصمة", "Restore punch") : tr("استبعاد هذه البصمة", "Exclude this punch")}</button>}
      </div>;
    })}
    {selection && <div className="dsv2-stack dsv2-stack--sm">
      <strong>{correcting ? tr("تصحيح وقت البصمة", "Correct punch time") : selection.action === "exclude_record" ? tr("تأكيد الاستبعاد", "Confirm exclusion") : tr("تأكيد الاستعادة", "Confirm restoration")}</strong>
      <small dir="ltr">{selection.record.id}</small>
      {correcting && <>
        <label>{tr("تاريخ البصمة الصحيح", "Correct punch date")}<input type="date" value={correctedDate} min={date} max={selection.record.type === "check_out" ? nextDate : date} disabled={busy} onChange={event=>setCorrectedDate(event.target.value)} /></label>
        <label>{tr("الوقت الصحيح (24 ساعة)", "Correct time (24-hour)")}<input type="time" value={correctedTime} disabled={busy} onChange={event=>setCorrectedTime(event.target.value)} /></label>
        <p>{tr("وقت البصمة بتوقيت الرياض. يبقى يوم الدوام كما هو.", "Riyadh local time. The original work day is retained.")}</p>
      </>}
      <label>{tr("سبب المراجعة (إلزامي)", "Review reason (required)")}<textarea className="dsv2-textarea" maxLength={500} value={reason} disabled={busy} onChange={event=>setReason(event.target.value)} /></label>
      <button type="button" className="dsv2-btn dsv2-btn--primary" disabled={busy || !reason.trim() || !validCorrection} onClick={() => void save()}>{tr("حفظ المراجعة", "Save review")}</button>
      <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy} onClick={()=>{setSelection(null);setReason("");}}>{tr("إلغاء", "Cancel")}</button>
    </div>}
  </section>;
}
