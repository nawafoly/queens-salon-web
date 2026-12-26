import { useEffect, useId, useState } from "react";
import { fetchCompleteAttendanceRecordsFromWorker, reviewAttendancePunchFromWorker, type AttendanceWorkerRecord } from "../../services/attendanceWorkerService";
import { attendanceReconciliationMessage } from "../../services/attendanceOperationClient";
import { useEmployeeLanguage } from "./employeeLanguage";

const hourOptions = Array.from({ length: 24 }, (_, value) => String(value).padStart(2, "0"));
const minuteOptions = Array.from({ length: 60 }, (_, value) => String(value).padStart(2, "0"));

function riyadhPunchParts(timestamp: string) {
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) return { date: "", time: "" };
  const local = new Date(milliseconds + 3 * 3600000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 19) };
}

export default function AttendancePunchReview({ employeeId, employeeUid, date, canExclude, canRestore, onReload }: {
  employeeId: string; employeeUid: string; date: string;
  canExclude: boolean; canRestore: boolean; onReload: () => void;
}) {
  const { tr, language } = useEmployeeLanguage();
  const titleId = useId();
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
  const validCorrection = !correcting || Boolean(correctedDate && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(correctedTime) &&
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

  function beginReview(record: AttendanceWorkerRecord, action: NonNullable<typeof selection>["action"]) {
    if (action === "correct_record_time") {
      const local = riyadhPunchParts(record.serverTime);
      setCorrectedDate(local.date);
      setCorrectedTime(local.time.slice(0, 5));
    }
    setSelection({ record, action });
    setError("");
    setNotice("");
    setReason("");
  }

  function cancelReview() {
    setSelection(null);
    setReason("");
    setError("");
  }

  const refresh = () => {
    cancelReview();
    setNotice("");
    setRecords(null);
    setRevision(value => value + 1);
  };

  return (
    <section className="dsv2-punch-review" aria-labelledby={titleId}>
      <header className="dsv2-punch-review__header">
        <div>
          <h3 id={titleId} className="dsv2-punch-review__title">{tr("مراجعة البصمات الأصلية", "Original punch review")}</h3>
          <p className="dsv2-punch-review__description">{tr("تصحيح أو استبعاد أو استعادة بصمة محددة مع حفظ الأصل في سجل التدقيق.", "Correct, exclude or restore individual punches while retaining original evidence.")}</p>
        </div>
        <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-punch-review__refresh" disabled={busy} onClick={refresh}>
          {tr("تحديث البصمات", "Refresh punches")}
        </button>
      </header>
      {error && !selection && <p className="dsv2-punch-review__feedback" role="alert">{error}</p>}
      {notice && <p className="dsv2-punch-review__feedback" role="status">{notice}</p>}
      {records === null ? (!error && <p role="status">{tr("جاري تحميل السجلات...", "Loading records...")}</p>) : records.length === 0 ? <p>{tr("لا توجد بصمات.", "No punches.")}</p> : (
        <div className="dsv2-punch-review__records">
          {records.map(record => {
            const excluded = record.administrativelyExcluded === true && record.rejectionReason === "admin_excluded_punch";
            const allowed = record.result === "allowed";
            const action = excluded ? "restore_record" : "exclude_record";
            const selected = selection?.record.id === record.id;
            const local = riyadhPunchParts(record.serverTime);
            return (
              <article key={record.id} className="dsv2-punch-review__record" data-selected={selected} data-tone={excluded ? "excluded" : allowed ? "allowed" : "rejected"}>
                <div className="dsv2-punch-review__record-head">
                  <strong>{record.type === "check_in" ? tr("حضور", "Check-in") : tr("انصراف", "Check-out")}</strong>
                  <span className="dsv2-punch-review__badge">
                    {excluded ? tr("مستبعدة من الاحتساب", "Excluded") : allowed ? tr("محتسبة", "Included") : tr("مرفوضة من النظام", "Rejected")}
                  </span>
                </div>
                <div className="dsv2-punch-review__stamp">
                  <time className="dsv2-punch-review__clock" dir="ltr" dateTime={record.serverTime}>{local.time || "—"}</time>
                  <span dir="ltr">{local.date || "—"}</span>
                </div>
                <p className="dsv2-punch-review__location">{tr("الموقع", "Location")}: {record.zoneName || "—"}</p>
                <small className="dsv2-punch-review__record-id" dir="ltr" title={record.id}>{record.id}</small>
                {!selected && (allowed || excluded) && (
                  <div className="dsv2-punch-review__actions">
                    {allowed && canRestore && <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy || Boolean(selection) || !local.time} onClick={() => beginReview(record, "correct_record_time")}>{tr("تصحيح الوقت", "Correct time")}</button>}
                    {(excluded ? canRestore : allowed && canExclude) && <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy || Boolean(selection)} onClick={() => beginReview(record, action)}>{excluded ? tr("استعادة البصمة", "Restore punch") : tr("استبعاد البصمة", "Exclude punch")}</button>}
                  </div>
                )}
                {selected && selection && (
                  <div className="dsv2-punch-review__editor" role="group" aria-label={tr("مراجعة البصمة المختارة", "Selected punch review")}>
                    <strong className="dsv2-punch-review__editor-title">{correcting ? tr("تصحيح وقت البصمة", "Correct punch time") : selection.action === "exclude_record" ? tr("تأكيد الاستبعاد", "Confirm exclusion") : tr("تأكيد الاستعادة", "Confirm restoration")}</strong>
                    {correcting && <>
                      <label className="dsv2-punch-review__field">
                        <span>{tr("تاريخ البصمة الصحيح", "Correct punch date")}</span>
                        <select className="dsv2-select" dir="ltr" value={correctedDate} disabled={busy} onChange={event => setCorrectedDate(event.target.value)}>
                          <option value={date}>{date}</option>
                          {selection.record.type === "check_out" && <option value={nextDate}>{nextDate}</option>}
                        </select>
                      </label>
                      <div className="dsv2-punch-review__field">
                        <div className="dsv2-punch-review__time-heading">
                          <span>{tr("الوقت الصحيح · 24 ساعة", "Correct time · 24-hour")}</span>
                          <strong dir="ltr">{correctedTime}</strong>
                        </div>
                        <div className="dsv2-punch-review__time-fields">
                          <label className="dsv2-punch-review__field">
                            <span>{tr("الساعة", "Hour")}</span>
                            <select className="dsv2-select" dir="ltr" value={correctedTime.slice(0, 2)} disabled={busy} onChange={event => setCorrectedTime(`${event.target.value}:${correctedTime.slice(3, 5)}`)}>
                              {hourOptions.map(hour => <option key={hour} value={hour}>{hour}</option>)}
                            </select>
                          </label>
                          <label className="dsv2-punch-review__field">
                            <span>{tr("الدقيقة", "Minute")}</span>
                            <select className="dsv2-select" dir="ltr" value={correctedTime.slice(3, 5)} disabled={busy} onChange={event => setCorrectedTime(`${correctedTime.slice(0, 2)}:${event.target.value}`)}>
                              {minuteOptions.map(minute => <option key={minute} value={minute}>{minute}</option>)}
                            </select>
                          </label>
                        </div>
                      </div>
                      <p className="dsv2-punch-review__hint">{tr("بتوقيت الرياض. يبقى يوم الدوام", "Riyadh time. Work day remains")} <bdi>{date}</bdi> {tr("كما هو.", "unchanged.")}</p>
                    </>}
                    <label className="dsv2-punch-review__field">
                      <span>{tr("سبب المراجعة (إلزامي)", "Review reason (required)")}</span>
                      <textarea className="dsv2-textarea" maxLength={500} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
                    </label>
                    {error && <p className="dsv2-punch-review__feedback" role="alert">{error}</p>}
                    <div className="dsv2-punch-review__actions">
                      <button type="button" className="dsv2-btn dsv2-btn--primary" disabled={busy || !reason.trim() || !validCorrection} onClick={() => void save()}>{busy ? tr("جاري الحفظ...", "Saving...") : tr("حفظ المراجعة", "Save review")}</button>
                      <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy} onClick={cancelReview}>{tr("إلغاء", "Cancel")}</button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
