import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoreBookingService } from "../../services/CoreBookingService";
import DashboardSelectV2 from "../../components/dashboard-v2/DashboardSelectV2";
import type { CoreBooking, CoreBookingItem } from "../../types/coreApi";

type StaffRow = { id: string; name: string };
type Props = {
  bookingId: string;
  canCorrect: boolean;
  operationalOnly?: boolean;
  focusItemId?: string;
  onOperationalChange?: () => void;
  language: "ar" | "en";
};

function displayStaff(item: CoreBookingItem) {
  return item.staffName || item.staffId || "—";
}

// This section always reads the actual Core booking items, not the flattened
// legacy booking/first-service projection used by the main edit form.
export default function BookingItemStaffAttributionEditor({
  bookingId,
  canCorrect,
  language,
  operationalOnly = false,
  focusItemId,
  onOperationalChange,
}: Props) {
  const [booking, setBooking] = useState<CoreBooking | null>(null);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [candidateError, setCandidateError] = useState("");
  const [candidateDate, setCandidateDate] = useState("");
  const [excludedLegacyCount, setExcludedLegacyCount] = useState(0);
  const [search, setSearch] = useState("");
  const [editingItemId, setEditingItemId] = useState("");
  const [staffId, setStaffId] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const candidateRequest = useRef(0);
  const english = language === "en";
  // Some Core records use the historical `booked` alias for confirmed bookings.
  const isConfirmedBooking = booking?.status === "confirmed" || String(booking?.status) === "booked";

  const displayedItems = (booking?.items || []).filter(
    item => !focusItemId || item.id === focusItemId
  );

  const refresh = useCallback(async () => {
    const result = await CoreBookingService.get(bookingId);
    setBooking(result);
  }, [bookingId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setBooking(null);
    setLoadError("");
    setError("");
    setSuccess("");
    setEditingItemId("");
    setReason("");
    candidateRequest.current += 1;
    void CoreBookingService.get(bookingId).then(details => {
      if (!active) return;
      setBooking(details);
    }).catch(() => {
      if (active) setLoadError(english ? "Could not load service assignments from Core." : "تعذر تحميل بنود الخدمات من Core.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; candidateRequest.current += 1; };
  }, [bookingId, english, reloadToken]);

  const openCorrection = (item: CoreBookingItem) => {
    if (!canCorrect) return;

    if (operationalOnly && (
      !isConfirmedBooking ||
      !item.staffId ||
      item.id !== focusItemId
    )) return;

    const request = ++candidateRequest.current;
    setEditingItemId(item.id);
    setStaffId("");
    setReason("");
    setSearch("");
    setStaff([]);
    setCandidateError("");
    setCandidateDate("");
    setExcludedLegacyCount(0);
    setError("");
    setSuccess("");
    setCandidateLoading(true);
    const loadCandidates = isConfirmedBooking
      ? CoreBookingService.listItemStaffChangeCandidates
      : CoreBookingService.listItemStaffCorrectionCandidates;
    void loadCandidates(bookingId, item.id)
      .then(data => {
        if (candidateRequest.current !== request) return;
        setStaff(data.candidates);
        setCandidateDate(data.serviceDate);
        setExcludedLegacyCount(data.excludedLegacyIdentityCount);
      })
      .catch(() => {
        if (candidateRequest.current !== request) return;
        setCandidateError(english
          ? "Could not verify eligible staff for this service date."
          : "تعذر التحقق من الموظفات المؤهلات في تاريخ هذه الخدمة.");
      })
      .finally(() => {
        if (candidateRequest.current === request) setCandidateLoading(false);
      });
  };

  const closeCorrection = () => {
    candidateRequest.current += 1;
    setEditingItemId("");
    setStaffId("");
    setReason("");
  };

  const duplicateNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of staff) {
      const key = row.name.toLocaleLowerCase("ar");
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [staff]);

  const filteredStaff = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("ar");
    return staff.filter(row =>
      !term || `${row.name} ${row.id}`.toLocaleLowerCase("ar").includes(term)
    );
  }, [staff, search]);

  const correct = async (item: CoreBookingItem) => {
    if (!canCorrect || busy || !staffId || reason.trim().length < 10) return;

    if (operationalOnly && (
      !isConfirmedBooking ||
      !item.staffId ||
      item.id !== focusItemId
    )) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const submit = isConfirmedBooking
        ? CoreBookingService.changeConfirmedItemStaff
        : CoreBookingService.correctCompletedItemStaff;
      await submit(bookingId, item.id, {
        expectedStaffId: item.staffId || "",
        staffId,
        reason: reason.trim(),
      });
      if (operationalOnly && onOperationalChange) {
        onOperationalChange();
        return;
      }

      await refresh();
      closeCorrection();
      setStaffId("");
      setReason("");
      setSuccess(isConfirmedBooking
        ? (english ? "Only this service's upcoming staff and held time slots were changed." : "تم تغيير موظفة هذه الخدمة ونقل موعدها بأمان دون تعديل بقية الخدمات.")
        : (english ? "Only this service's staff assignment was corrected and audited." : "تم تصحيح إسناد هذه الخدمة وحدها وتسجيل العملية في سجل التدقيق."));
    } catch (e: unknown) {
      const code = e && typeof e === "object" && "code" in e ? String(e.code) : "";
      const messages: Record<string, string> = {
        "core_booking_item:confirmed_booking_required": "هذا الإجراء متاح للحجز المؤكد فقط.",
        "core_booking_item:slot_integrity_requires_review": "أقفال وقت الخدمة غير متطابقة؛ يلزم تدقيق الحجز قبل تغيير الموظفة.",
        "core_booking:staff_slot_conflict": "الموظفة محجوزة في هذا الموعد. اختاري موظفة أخرى.",
        "core_booking:staff_unavailable": "الموظفة غير متاحة في موعد الخدمة أو لديها إجازة.",
        "core_booking:staff_service_not_assigned": "الموظفة غير مرتبطة بهذه الخدمة حاليًا.",
        "core_booking_item:concurrent_staff_change": "تغيّر إسناد الخدمة من جلسة أخرى. أعيدي فتح الحجز.",
        "core_booking_item:target_not_employed_on_service_date": "الموظفة المختارة ليست ضمن فترة عملها بتاريخ تنفيذ الخدمة.",
        "core_booking_item:approved_payroll_requires_review": "يوجد راتب معتمد لهذه الفترة؛ يلزم مراجعته قبل تصحيح إسناد الخدمة.",
        "core_booking_item:closed_financial_day_requires_review": "هذا اليوم المالي مقفل؛ يلزم مسار مراجعة مالي معتمد قبل تغيير إسناد الخدمة.",
        "core_booking_item:target_ledger_reconciliation_required": "حركات التارجت لهذه الخدمة غير قابلة للتسوية الآمنة تلقائيًا؛ يلزم مراجعتها قبل التصحيح.",
        "core_booking_item:target_summary_requires_review": "توجد خلاصة تارجت أو مكافأة محسوبة لإحدى الموظفتين؛ يلزم مراجعة الاستحقاق والراتب قبل تصحيح الخدمة.",
        "core_booking_item:noncanonical_staff_identity_requires_review": "هذه هوية موظفة قديمة بترميز مكرر؛ لا يمكن استخدامها في التصحيح قبل تدقيق وربط الهوية.",
      };
      setError(messages[code] || (english
        ? "Correction was rejected. Refresh and verify the employee."
        : "تعذر التصحيح. حدّثي الحجز وتحققي من الموظفة."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bk-attribution" aria-label={english ? "Services and assigned staff" : "الخدمات والموظفات المسجلات"}>
      <header className="bk-attribution__head">
        <strong>{english ? "Staff assigned to each service" : "الموظفة المسجلة لكل خدمة"}</strong>
        <small>{english ? "Each service has an independent audited assignment." : "لكل خدمة إسناد مستقل؛ التصحيح لا يغيّر بقية الخدمات."}</small>
      </header>
      {loading ? (
        <small className="bk-helper-text">{english ? "Loading service items..." : "جاري تحميل بنود الخدمات..."}</small>
      ) : loadError ? (
        <div className="bk-attribution__load-failure" role="alert">
          <span>{loadError}</span>
          <button type="button" className="dsv2-btn dsv2-btn--secondary"
            onClick={() => setReloadToken(token => token + 1)}>
            {english ? "Retry loading services" : "إعادة تحميل الخدمات"}
          </button>
        </div>
      ) : displayedItems.length === 0 ? (
        <small className="bk-helper-text">{english ? "No service items." : "لا توجد بنود خدمات."}</small>
      ) : (
        <div className="bk-attribution__list">
          {displayedItems.map(item => (
            <article key={item.id} className="bk-attribution__item">
              <div className="bk-attribution__summary">
                <strong className="bk-attribution__service">{item.serviceNameSnapshot}</strong>
                <span className="bk-attribution__staff">
                  {english ? "Recorded staff" : "الموظفة المسجلة"}: <strong>{displayStaff(item)}</strong>
                </span>
                {canCorrect && (
                  <details className="bk-attribution__details">
                    <summary>{english ? "Audit identifiers" : "عرض معرفات التدقيق"}</summary>
                    <small className="bk-attribution__id" dir="ltr">{item.id} · {item.staffId || "—"}</small>
                  </details>
                )}
              </div>
              {canCorrect &&
                (operationalOnly
                  ? isConfirmedBooking && Boolean(item.staffId)
                  : booking?.status === "completed" || isConfirmedBooking
                ) && (
                editingItemId !== item.id ? (
                  <button type="button" className="dsv2-btn dsv2-btn--secondary bk-attribution__open"
                    onClick={() => openCorrection(item)}>
                    {isConfirmedBooking
                      ? (english ? "Change staff for this service" : "تغيير موظفة هذه الخدمة فقط")
                      : (english ? "Correct this service's staff" : "تصحيح موظفة هذه الخدمة فقط")}
                  </button>
                ) : (
                  <div className="bk-attribution__correction">
                    <div className="bk-attribution__fields">
                      <div className="bk-attribution__field">
                        <span className="bk-field-label">{isConfirmedBooking
                          ? (english ? "New specialist for this appointment" : "الموظفة الجديدة لهذا الموعد")
                          : (english ? "Actual specialist" : "الموظفة التي نفذت الخدمة فعلًا")}</span>
                        <input type="search" className="bk-input" autoComplete="off" value={search}
                          disabled={busy || candidateLoading || !!candidateError}
                          onChange={e => { setSearch(e.target.value); setStaffId(""); }}
                          placeholder={english ? "Search eligible staff..." : "ابحثي عن الموظفة المؤهلة..."}
                          aria-label={english ? "Search eligible staff" : "البحث في الموظفات المؤهلات"} />
                        {/* The booking dialog is portalled outside the dashboard shell. */}
                        <div className="dashboard-v2 bk-attribution__picker-scope">
                          <DashboardSelectV2
                            value={staffId}
                            placeholder={candidateLoading
                              ? (english ? "Checking eligibility..." : "جاري التحقق من الأهلية...")
                              : (english ? "Select eligible staff" : "اختاري الموظفة المؤهلة")}
                            disabled={busy || candidateLoading || !!candidateError || filteredStaff.length === 0}
                            options={filteredStaff.map(row => ({
                              value: row.id,
                              label: (duplicateNameCounts.get(row.name.toLocaleLowerCase("ar")) || 0) > 1
                                ? `${row.name} — ${row.id}` : row.name,
                            }))}
                            onChange={value => setStaffId(value)}
                          />
                        </div>
                        <small className="bk-helper-text" aria-live="polite">
                          {candidateDate && (english ? `Service date: ${candidateDate}. ` : `تاريخ الخدمة: ${candidateDate}. `)}
                          {english ? `${filteredStaff.length} staff with employment dates matching this service.` : `الموظفات المطابقة فترة عملهن لتاريخ الخدمة: ${filteredStaff.length}.`}
                        </small>
                        {staffId && <small className="bk-attribution__id" dir="ltr">ID: {staffId}</small>}
                        {excludedLegacyCount > 0 && (
                          <small className="bk-attribution__legacy">
                            {english
                              ? `${excludedLegacyCount} legacy encoded identity record(s) excluded; no automatic merging.`
                              : `استُبعد ${excludedLegacyCount} سجل بهوية قديمة مشفّرة؛ لا يتم دمج الهويات تلقائيًا.`}
                          </small>
                        )}
                        {!candidateLoading && !candidateError && staff.length === 0 && (
                          <small className="bk-attribution__legacy">
                            {english ? "No staff with a verified employment period on this date." : "لا توجد موظفات بفترة توظيف موثقة في تاريخ الخدمة."}
                          </small>
                        )}
                        {!candidateLoading && !candidateError && staff.length > 0 && filteredStaff.length === 0 && (
                          <small className="bk-helper-text">{english ? "No matching employee." : "لا توجد موظفة مطابقة للبحث."}</small>
                        )}
                        {candidateError && <small className="bk-inline-error" role="alert">{candidateError}</small>}
                      </div>
                      <label className="bk-attribution__field">
                        <span className="bk-field-label">{isConfirmedBooking
                          ? (english ? "Reason for changing staff" : "سبب تغيير الموظفة")
                          : (english ? "Audited correction reason" : "سبب التصحيح الموثق")}</span>
                        <textarea className="bk-input" rows={3} maxLength={1000} value={reason} disabled={busy}
                          onChange={e => setReason(e.target.value)}
                          placeholder={isConfirmedBooking
                            ? (english ? "Why is the assigned staff changing?" : "اذكري سبب تغيير موظفة الخدمة.")
                            : (english ? "Describe the verified evidence of who performed this service." : "اذكري الدليل الذي يؤكد من نفذت هذه الخدمة.")} />
                      </label>
                    </div>
                    <p className="bk-attribution__notice">
                      {isConfirmedBooking
                        ? (english ? "Availability and service qualification are checked again on save. Only this service's assignment and held time slots change; payments stay untouched."
                            : "تُفحص أهلية الموظفة وتعارض المواعيد مجددًا عند الحفظ؛ يتغير إسناد هذه الخدمة وأقفال وقتها فقط دون المساس بالمدفوعات.")
                        : (english ? "Employment dates are checked here; closed financial days, payroll and bonus-ledger restrictions are checked again on save. Invoice, payment and other services remain unchanged."
                            : "القائمة تتحقق من فترة العمل؛ قيود الإقفال المالي والرواتب والتارجت تُفحص مجددًا عند الحفظ. لن تتغير الفاتورة أو المدفوعات أو بقية الخدمات.")}
                    </p>
                    <div className="bk-attribution__actions">
                      <button type="button" className="dsv2-btn dsv2-btn--primary"
                        disabled={busy || candidateLoading || !!candidateError || !staffId || staffId === (item.staffId || "") || reason.trim().length < 10}
                        onClick={() => void correct(item)}>
                        {busy ? (english ? "Saving..." : "جاري الحفظ...") : isConfirmedBooking
                          ? (english ? "Confirm staff change" : "تأكيد تغيير الموظفة")
                          : (english ? "Confirm audited correction" : "تأكيد التصحيح الموثق")}
                      </button>
                      <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={busy}
                        onClick={closeCorrection}>{english ? "Cancel" : "إلغاء"}</button>
                    </div>
                  </div>
                )
              )}
            </article>
          ))}
        </div>
      )}
      {operationalOnly && booking && !isConfirmedBooking && (
        <small className="bk-helper-text">
          {english
            ? "This booking is no longer confirmed. Operational reassignment is unavailable."
            : "?? ??? ????? ??????? ?? ???? ????? ??????? ???????? ?? ??? ???????."}
        </small>
      )}

      {operationalOnly && displayedItems.some(item => !item.staffId) && (
        <small className="bk-helper-text">
          {english
            ? "Unassigned services require a separate booking review."
            : "?????? ??? ??????? ????? ??? ?????? ????? ??? ?????? ??????."}
        </small>
      )}

      {error && <div className="bk-inline-error" role="alert">{error}</div>}
      {success && <small role="status">{success}</small>}
    </section>
  );
}
