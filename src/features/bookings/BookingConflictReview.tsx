import { useEffect, useRef, useState } from "react";

import {
  CoreBookingService,
  type CoreBookingConflictReport,
} from "../../services/CoreBookingService";

import { CoreApiError } from "../../services/coreApiClient";
import BookingItemStaffAttributionEditor from "./BookingItemStaffAttributionEditor";

type Props = {
  date: string;
  language: "ar" | "en";
  canCorrect?: boolean;
  onBookingChanged?: () => void;
};

const reasons: Record<string, [string, string]> = {
  approved_leave: [
    "إجازة معتمدة",
    "Approved leave",
  ],
  partial_leave: [
    "تعارض مع إجازة جزئية",
    "Partial leave conflict",
  ],
  outside_shift: [
    "خارج ساعات العمل المعتمدة",
    "Outside authorized working hours",
  ],
  absence: [
    "غياب الموظفة",
    "Staff absence",
  ],
  staff_inactive: [
    "الموظفة غير نشطة",
    "Inactive staff",
  ],
  inactive: [
    "الموظفة غير نشطة",
    "Inactive staff",
  ],
  staff_unassigned: [
    "لم تُحدد موظفة للخدمة",
    "No assigned staff",
  ],
  staff_service_not_assigned: [
    "الموظفة غير مرتبطة بالخدمة",
    "Staff not assigned to service",
  ],
  no_working_window: [
    "لا توجد فترة عمل متاحة",
    "No working window",
  ],
  no_hr_schedule: [
    "لا يوجد جدول عمل معتمد",
    "No approved work schedule",
  ],
  service_schedule_requires_review: [
    "موعد الخدمة يحتاج إلى مراجعة",
    "Service schedule requires review",
  ],
};

export default function BookingConflictReview(props: Props) {
  return (
    <ConflictReviewForDate
      key={props.date}
      {...props}
    />
  );
}

function ConflictReviewForDate({
  date,
  language,
  canCorrect = false,
  onBookingChanged,
}: Props) {
  const english = language === "en";

  const label = (ar: string, en: string) =>
    english ? en : ar;

  const [report, setReport] =
    useState<CoreBookingConflictReport | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pageNumber, setPageNumber] = useState(1);

  const [target, setTarget] = useState<{
    bookingId: string;
    bookingItemId: string;
  } | null>(null);

  const [changed, setChanged] = useState(false);

  const sequence = useRef(0);
  const busy = useRef(false);

  useEffect(() => {
    return () => {
      sequence.current += 1;
      busy.current = false;
    };
  }, []);

  async function load(nextPage = false) {
    if (busy.current || !date) return;

    if (
      nextPage &&
      (!report?.hasMore || !report.nextCursor)
    ) {
      return;
    }

    const requestId = ++sequence.current;

    const previous = report;

    setTarget(null);
    setChanged(false);

    busy.current = true;
    setLoading(true);
    setError("");
    setReport(null);

    try {
      const result =
        await CoreBookingService.listAvailabilityConflicts({
          date,
          limit: 20,
          ...(nextPage && previous
            ? {
                cursor: previous.nextCursor!,
                availabilityRevision:
                  previous.availabilityRevision,
              }
            : {}),
        });

      if (sequence.current !== requestId) return;

      if (
        result.date !== date ||
        !Array.isArray(result.conflicts) ||
        result.conflictCount !== result.conflicts.length
      ) {
        throw new Error("Invalid conflict report");
      }

      setReport(result);

      setPageNumber(
        current => nextPage ? current + 1 : 1
      );
    } catch (e: unknown) {
      if (sequence.current !== requestId) return;

      setReport(null);

      if (e instanceof CoreApiError && e.status === 409) {
        setError(label(
          "تغير جدول العمل أو الحجوزات أثناء الفحص. أعيدي الفحص من البداية.",
          "Schedules or bookings changed. Restart the review."
        ));
      } else if (
        e instanceof CoreApiError &&
        [401, 403].includes(e.status)
      ) {
        setError(label(
          "تعذر الوصول إلى التقرير بالصلاحيات الحالية.",
          "Your current permissions do not allow this review."
        ));
      } else {
        setError(label(
          "تعذر تحميل تقرير التعارضات. أعيدي المحاولة.",
          "Could not load the conflict report. Please retry."
        ));
      }
    } finally {
      if (sequence.current === requestId) {
        busy.current = false;
        setLoading(false);
      }
    }
  }

  return (
    <section
      className="bk-attribution"
      aria-label={label(
        "مراجعة تعارضات الحجوزات",
        "Booking conflict review"
      )}
      aria-busy={loading}
    >
      <header className="bk-attribution__head">
        <strong>
          {label(
            "الحجوزات التي تحتاج إلى مراجعة",
            "Bookings requiring review"
          )}
        </strong>

        <small>
          {label(
            "فحص أهلية تنفيذ الحجوزات دون تعديلها أو إلغائها.",
            "Review booking eligibility without changing or cancelling appointments."
          )}
        </small>
      </header>

      <div className="bk-attribution__actions">
        <button
          type="button"
          className="dsv2-btn dsv2-btn--secondary"
          disabled={loading || !date}
          onClick={() => void load()}
        >
          {loading
            ? label("جاري الفحص...", "Checking...")
            : label("فحص التعارضات", "Check conflicts")}
        </button>

        <small dir="ltr">{date}</small>
      </div>

      {error && (
        <div className="bk-inline-error" role="alert">
          {error}
        </div>
      )}

      {!report && !loading && !error && (
        <small className="bk-helper-text">
          {label(
            "اضغطي على فحص التعارضات لقراءة الحالة الحالية.",
            "Select Check conflicts to review current availability."
          )}
        </small>
      )}

      {changed && (
        <p className="bk-helper-text" role="status">
          {label(
            "?? ??? ????? ???????. ????? ??? ????????? ?????? ?? ?????? ???????.",
            "Staff change saved. Check conflicts again to verify the current state."
          )}
        </p>
      )}

      {report && (
        <>
          <div className="bk-helper-text" role="status">
            {label("الصفحة", "Page")}: {pageNumber}
            {" | "}
            {label("البنود المفحوصة", "Items reviewed")}:{" "}
            {report.scannedCount}
            {" | "}
            {label("تعارضات الصفحة", "Page conflicts")}:{" "}
            {report.conflictCount}
          </div>

          {report.conflicts.length === 0 && (
            <p className="bk-helper-text">
              {label(
                "لا توجد تعارضات في البنود المفحوصة بهذه الصفحة.",
                "No conflicts in the items reviewed on this page."
              )}
            </p>
          )}

          <div className="bk-attribution__list">
            {report.conflicts.map(conflict => {
              const reason =
                reasons[conflict.reason] ||
                [
                  "تحتاج أهلية تنفيذ الخدمة إلى مراجعة",
                  "Service eligibility requires review",
                ];

              return (
                <article
                  className="bk-attribution__item"
                  key={conflict.bookingItemId}
                >
                  <div className="bk-attribution__summary">
                    <strong className="bk-attribution__service">
                      {conflict.serviceName || conflict.serviceId}
                    </strong>

                    <span>
                      {label("الحجز", "Booking")}:{" "}
                      {conflict.publicId || conflict.bookingId}
                    </span>

                    <span dir="ltr">
                      {conflict.startTime || "-"}
                      {" - "}
                      {conflict.endTime || "-"}
                    </span>

                    {conflict.bufferMin > 0 && (
                      <small>
                        {label("وقت إضافي بين الخدمات", "Buffer")}:{" "}
                        {conflict.bufferMin}{" "}
                        {label("دقيقة", "min")}
                      </small>
                    )}

                    <strong className="bk-inline-error">
                      {reason[english ? 1 : 0]}
                    </strong>

                    <details>
                      <summary>
                        {label("تفاصيل المراجعة", "Review details")}
                      </summary>
                      <small dir="ltr">
                        {conflict.staffId || "-"}
                        {" / "}
                        {conflict.bookingItemId}
                        {" / "}
                        {conflict.reason}
                      </small>
                    </details>
                  </div>

                  <button
                    type="button"
                    className="dsv2-btn dsv2-btn--secondary"
                    onClick={() => setTarget({
                      bookingId: conflict.bookingId,
                      bookingItemId: conflict.bookingItemId,
                    })}
                  >
                    {label("?????? ??????", "Review service")}
                  </button>
                </article>
              );
            })}
          </div>

          {report.hasMore && (
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              disabled={loading || !report.nextCursor}
              onClick={() => void load(true)}
            >
              {label("الصفحة التالية", "Next page")}
            </button>
          )}
        </>
      )}
      {target && (
        <div className="bk-attribution__list">
          <div className="bk-attribution__actions">
            <strong>
              {label(
                "?????? ?????? ????????",
                "Affected service review"
              )}
            </strong>

            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={() => setTarget(null)}
            >
              {label("????? ????????", "Close review")}
            </button>
          </div>

          <BookingItemStaffAttributionEditor
            key={JSON.stringify(target)}
            bookingId={target.bookingId}
            focusItemId={target.bookingItemId}
            language={language}
            canCorrect={canCorrect}
            operationalOnly
            onOperationalChange={() => {
              sequence.current += 1;
              busy.current = false;
              setLoading(false);
              setReport(null);
              setTarget(null);
              setChanged(true);
              setError("");
              onBookingChanged?.();
            }}
          />
        </div>
      )}
    </section>
  );
}
