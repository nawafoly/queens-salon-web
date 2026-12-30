import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./historical-payroll-settings.css";
import {
  CoreHrService,
  type CoreHistoricalPayrollAmounts,
} from "../../services/CoreHrService";
import { payrollActionErrorMessage } from "../../services/coreErrorMessages";
import { CoreApiError } from "../../services/coreApiClient";

type Props = {
  employeeId: string;
  employeeName: string;
  payrollMonth: string;
  baselineBaseSalaryHalalas: number;
  baselineAllowancesHalalas: number;
  onClose: () => void;
  onBeforeSave: () => void;
  onSaveNotSent: () => void;
  onSaved: (expected: {
    employeeId: string;
    payrollMonth: string;
    expectedRevision: number;
    reconciledConflict?: boolean;
    baseSalaryHalalas: number;
    allowancesHalalas: number;
  }) => Promise<{
    employeeId: string;
    payrollMonth: string;
    baseSalaryHalalas: number;
    allowancesHalalas: number;
  }>;
  onCompleted: () => void;
};

const fields = [
  ["baseSalaryHalalas", "الراتب الأساسي"],
  ["housingAllowanceHalalas", "بدل السكن"],
  ["transportationAllowanceHalalas", "بدل النقل"],
  ["otherAllowancesHalalas", "البدلات الأخرى"],
] as const;

type AmountKey = typeof fields[number][0];

type FormAmounts = Record<AmountKey, string>;

const emptyAmounts: FormAmounts = {
  baseSalaryHalalas: "",
  housingAllowanceHalalas: "0",
  transportationAllowanceHalalas: "0",
  otherAllowancesHalalas: "0",
};

function normalizeDigits(value: string) {
  return value
    .trim()
    .replace(/[\u0660-\u0669]/g, (digit) =>
      String(digit.charCodeAt(0) - 0x660)
    )
    .replace(/[\u06f0-\u06f9]/g, (digit) =>
      String(digit.charCodeAt(0) - 0x6f0)
    )
    .replace(/\u066b/g, ".");
}

function parseHalalas(value: string): number | null {
  const normalized = normalizeDigits(value);

  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [whole, fraction = ""] = normalized.split(".");
  const amount =
    Number(whole) * 100 +
    Number(fraction.padEnd(2, "0"));

  return Number.isSafeInteger(amount) && amount >= 0
    ? amount
    : null;
}

function parseAmounts(form: FormAmounts):
  CoreHistoricalPayrollAmounts | null {
  const baseSalaryHalalas = parseHalalas(form.baseSalaryHalalas);
  const housingAllowanceHalalas = parseHalalas(form.housingAllowanceHalalas);
  const transportationAllowanceHalalas = parseHalalas(form.transportationAllowanceHalalas);
  const otherAllowancesHalalas = parseHalalas(form.otherAllowancesHalalas);

  if (
    baseSalaryHalalas === null ||
    baseSalaryHalalas <= 0 ||
    housingAllowanceHalalas === null ||
    transportationAllowanceHalalas === null ||
    otherAllowancesHalalas === null
  ) {
    return null;
  }

  const total =
    baseSalaryHalalas +
    housingAllowanceHalalas +
    transportationAllowanceHalalas +
    otherAllowancesHalalas;

  if (!Number.isSafeInteger(total)) return null;

  return {
    baseSalaryHalalas,
    housingAllowanceHalalas,
    transportationAllowanceHalalas,
    otherAllowancesHalalas,
  };
}

function formatAmount(value: number) {
  return new Intl.NumberFormat("ar-SA-u-nu-latn", {
    style: "currency",
    currency: "SAR",
  }).format(value / 100);
}

export default function HistoricalPayrollSettingsModal({
  employeeId,
  employeeName,
  payrollMonth,
  baselineBaseSalaryHalalas,
  baselineAllowancesHalalas,
  onClose,
  onBeforeSave,
  onSaveNotSent,
  onSaved,
  onCompleted,
}: Props) {
  const [form, setForm] = useState<FormAmounts>(emptyAmounts);
  const [reason, setReason] = useState("");
  const [revision, setRevision] = useState<number | null>(null);
  const [previousReason, setPreviousReason] = useState("");
  const [baselineAmounts, setBaselineAmounts] = useState({
    baseSalaryHalalas: baselineBaseSalaryHalalas,
    allowancesHalalas: baselineAllowancesHalalas,
  });
  const [requiresAllowanceBreakdown, setRequiresAllowanceBreakdown] =
    useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [correctionSaved, setCorrectionSaved] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const correctionSavedRef = useRef(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const saveLock = useRef(false);
  const mounted = useRef(false);
  const dialogRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    setLoading(true);
    setError("");
    setRevision(null);
    setForm(emptyAmounts);
    setReason("");
    setPreviousReason("");
    setRequiresAllowanceBreakdown(false);
    setBaselineAmounts({
      baseSalaryHalalas: baselineBaseSalaryHalalas,
      allowancesHalalas: baselineAllowancesHalalas,
    });

    CoreHrService.getHistoricalPayrollSettings({
      employeeId,
      payrollMonth,
    })
      .then((result) => {
        if (!active) return;

        setRevision(result.revision);

        if (result.settings) {
          const settings = result.settings;

          setForm({
            baseSalaryHalalas:
              (settings.baseSalaryHalalas / 100).toFixed(2),
            housingAllowanceHalalas:
              (settings.housingAllowanceHalalas / 100).toFixed(2),
            transportationAllowanceHalalas:
              (settings.transportationAllowanceHalalas / 100).toFixed(2),
            otherAllowancesHalalas:
              (settings.otherAllowancesHalalas / 100).toFixed(2),
          });

          setPreviousReason(settings.correctionReason);
          setBaselineAmounts({
            baseSalaryHalalas: settings.baseSalaryHalalas,
            allowancesHalalas:
              settings.housingAllowanceHalalas +
              settings.transportationAllowanceHalalas +
              settings.otherAllowancesHalalas,
          });
        } else {
          const baseValid =
            Number.isSafeInteger(baselineBaseSalaryHalalas) &&
            baselineBaseSalaryHalalas > 0;

          const noAllowances = baselineAllowancesHalalas === 0;

          setRequiresAllowanceBreakdown(!noAllowances);

          setForm({
            baseSalaryHalalas: baseValid
              ? (baselineBaseSalaryHalalas / 100).toFixed(2)
              : "",
            housingAllowanceHalalas: noAllowances ? "0.00" : "",
            transportationAllowanceHalalas: noAllowances ? "0.00" : "",
            otherAllowancesHalalas: noAllowances ? "0.00" : "",
          });
        }
      })
      .catch((loadError) => {
        if (!active) return;

        setError(
          payrollActionErrorMessage(
            loadError,
            "تعذر تحميل إعدادات الراتب التاريخي."
          )
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    employeeId,
    payrollMonth,
    reload,
    baselineBaseSalaryHalalas,
    baselineAllowancesHalalas,
  ]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;

    dialogRef.current?.focus();

    return () => {
      previous?.focus();
    };
  }, []);

  const amounts = parseAmounts(form);

  const total = amounts
    ? Object.values(amounts).reduce((sum, value) => sum + value, 0)
    : null;

  const previousTotal =
    baselineAmounts.baseSalaryHalalas +
    baselineAmounts.allowancesHalalas;

  const previousTotalValid =
    Number.isSafeInteger(baselineAmounts.baseSalaryHalalas) &&
    baselineAmounts.baseSalaryHalalas > 0 &&
    Number.isSafeInteger(baselineAmounts.allowancesHalalas) &&
    baselineAmounts.allowancesHalalas >= 0 &&
    Number.isSafeInteger(previousTotal);

  const wageDifference =
    total !== null && previousTotalValid
      ? total - previousTotal
      : null;

  const canSave =
    !correctionSaved &&
    !loading &&
    !saving &&
    revision !== null &&
    amounts !== null &&
    reason.trim().length >= 5 &&
    reason.trim().length <= 1000;

  const uncertainWriteRef = useRef(false);
  const [canRetryOriginalWrite, setCanRetryOriginalWrite] = useState(false);

  type HistoricalSaveRequest =
    Parameters<typeof CoreHrService.saveHistoricalPayrollSettings>[0];

  type HistoricalSaveResult =
    Awaited<ReturnType<typeof CoreHrService.getHistoricalPayrollSettings>>;

  const pendingSaveRef = useRef<HistoricalSaveRequest | null>(null);

  const matchesRequestedCorrection = (
    result: HistoricalSaveResult,
    request: HistoricalSaveRequest
  ): boolean => {
    const settings = result.settings;
    const expectedRevision = request.expectedRevision + 1;

    return (
      settings !== null &&
      Number.isSafeInteger(expectedRevision) &&
      result.revision === expectedRevision &&
      settings.revision === expectedRevision &&
      settings.employeeId === request.employeeId &&
      settings.payrollMonth === request.payrollMonth &&
      settings.baseSalaryHalalas ===
        request.amounts.baseSalaryHalalas &&
      settings.housingAllowanceHalalas ===
        request.amounts.housingAllowanceHalalas &&
      settings.transportationAllowanceHalalas ===
        request.amounts.transportationAllowanceHalalas &&
      settings.otherAllowancesHalalas ===
        request.amounts.otherAllowancesHalalas &&
      settings.correctionReason.trim() ===
        request.correctionReason.trim()
    );
  };

  const submit = async () => {
    if (
      !canSave ||
      !amounts ||
      revision === null ||
      saveLock.current ||
      correctionSavedRef.current
    ) return;

    // Reject a known offline state before acquiring any financial lock.
    if (
      typeof navigator !== "undefined" &&
      navigator.onLine === false
    ) {
      setError(
        payrollActionErrorMessage(
          new CoreApiError(0, "core_api:offline", ""),
          "\u063a\u064a\u0631 \u0645\u062a\u0635\u0644 \u0628\u0627\u0644\u0625\u0646\u062a\u0631\u0646\u062a."
        )
      );
      return;
    }

    try {
      onBeforeSave();
    } catch (lockError) {
      setError(
        payrollActionErrorMessage(
          lockError,
          "تعذر بدء تصحيح الراتب لوجود عملية مالية متعارضة."
        )
      );
      return;
    }

    saveLock.current = true;
    setSaving(true);
    setError("");

    try {
      const request: HistoricalSaveRequest = {
        employeeId,
        payrollMonth,
        expectedRevision: revision,
        amounts: { ...amounts },
        correctionReason: reason.trim(),
      };

      pendingSaveRef.current = request;

      const result =
        await CoreHrService.saveHistoricalPayrollSettings(request);

      if (!matchesRequestedCorrection(result, request)) {
        throw new Error("core_payroll:historical_save_unverified");
      }

      correctionSavedRef.current = true;

      if (!mounted.current) return;

      setCorrectionSaved(true);

      try {
        const preview = await onSaved({
          employeeId: request.employeeId,
          payrollMonth: request.payrollMonth,
          expectedRevision: request.expectedRevision + 1,
          baseSalaryHalalas: request.amounts.baseSalaryHalalas,
          allowancesHalalas:
            request.amounts.housingAllowanceHalalas +
            request.amounts.transportationAllowanceHalalas +
            request.amounts.otherAllowancesHalalas,
        });

        if (
          preview.employeeId !== request.employeeId ||
          preview.payrollMonth !== request.payrollMonth ||
          preview.baseSalaryHalalas !==
            request.amounts.baseSalaryHalalas ||
          preview.allowancesHalalas !==
            request.amounts.housingAllowanceHalalas +
            request.amounts.transportationAllowanceHalalas +
            request.amounts.otherAllowancesHalalas
        ) {
          throw new Error("core_payroll:historical_preview_mismatch");
        }

        pendingSaveRef.current = null;

        if (mounted.current) onCompleted();
      } catch {
        if (!mounted.current) return;

        setPreviewFailed(true);
        setError(
          "تم حفظ التصحيح بنجاح، لكن تعذرت إعادة المعاينة. أعد المحاولة دون حفظ التصحيح مرة أخرى."
        );
      }
    } catch (saveError) {
      if (!mounted.current) return;

      // These exact 400 codes are emitted by validation before the D1 write.
      // Never unlock on a generic 400, a revision conflict, or transport failure.
      if (
        saveError instanceof CoreApiError &&
        !correctionSavedRef.current &&
        (
          (saveError.status === 0 && (
            saveError.code === "core_api:offline" ||
            saveError.code === "core_api:write_not_sent"
          )) ||
          (saveError.status === 400 && [
            "core_payroll:historical_settings_invalid",
            "core_payroll:historical_month_invalid",
            "core_payroll:historical_identity_invalid",
            "core_payroll:historical_salary_invalid",
            "core_payroll:historical_reason_required",
          ].includes(saveError.code))
        )
      ) {
        pendingSaveRef.current = null;
        uncertainWriteRef.current = false;
        correctionSavedRef.current = false;

        setCorrectionSaved(false);
        setPreviewFailed(false);

        onSaveNotSent();

        setError(
          payrollActionErrorMessage(
            saveError,
            "\u0644\u0645 \u064a\u062a\u0645 \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062a\u0635\u062d\u064a\u062d. \u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0627\u062a\u0635\u0627\u0644 \u0648\u0623\u0639\u062f \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629."
          )
        );

        return;
      }

      uncertainWriteRef.current = true;
      correctionSavedRef.current = true;
      setCorrectionSaved(true);
      setPreviewFailed(true);
      setRevision(null);

      setError(
        payrollActionErrorMessage(
          saveError,
          "تعذر التحقق من نتيجة الحفظ. لا تكرر الحفظ قبل التحقق من حالة التصحيح."
        )
      );
    } finally {
      saveLock.current = false;

      if (mounted.current) setSaving(false);
    }
  };

  const retryPreview = async (retryOriginalWrite = false) => {
    if (
      saveLock.current ||
      !correctionSavedRef.current
    ) return;

    if (retryOriginalWrite && (
      !canRetryOriginalWrite ||
      !uncertainWriteRef.current
    )) return;

    saveLock.current = true;
    setSaving(true);
    setError("");
    setCanRetryOriginalWrite(false);

    try {
      const request = pendingSaveRef.current;

      if (!request) {
        throw new Error("core_payroll:historical_request_missing");
      }

      let result = await CoreHrService.getHistoricalPayrollSettings({
        employeeId: request.employeeId,
        payrollMonth: request.payrollMonth,
      });

      if (
        uncertainWriteRef.current &&
        result.revision === request.expectedRevision
      ) {
        if (!retryOriginalWrite) {
          setCanRetryOriginalWrite(true);
          setPreviewFailed(true);
          setError(
            "لم تظهر مراجعة جديدة. يمكنك إعادة إرسال التصحيح الأصلي بنفس البيانات ورقم المراجعة."
          );
          return;
        }

        // The original immutable request retains its CAS revision.
        // Never advance the revision or rebuild it from the form.
        try {
          result = await CoreHrService.saveHistoricalPayrollSettings(request);
        } catch {
          // A concurrent original request may have committed.
          // Reconcile against authoritative server state.
          result = await CoreHrService.getHistoricalPayrollSettings({
            employeeId: request.employeeId,
            payrollMonth: request.payrollMonth,
          });
        }

        if (result.revision === request.expectedRevision) {
          setCanRetryOriginalWrite(true);
          setPreviewFailed(true);
          setError(
            "لم يتأكد تنفيذ التصحيح. تحقق من الاتصال ثم أعد التحقق."
          );
          return;
        }
      }

      if (!matchesRequestedCorrection(result, request)) {
        uncertainWriteRef.current = true;

        const latest = result.settings;

        if (
          !latest ||
          !Number.isSafeInteger(result.revision) ||
          result.revision <= request.expectedRevision ||
          latest.revision !== result.revision ||
          latest.employeeId !== request.employeeId ||
          latest.payrollMonth !== request.payrollMonth
        ) {
          throw new Error("core_payroll:historical_save_unverified");
        }

        const latestAllowances =
          latest.housingAllowanceHalalas +
          latest.transportationAllowanceHalalas +
          latest.otherAllowancesHalalas;

        if (
          !Number.isSafeInteger(latestAllowances) ||
          latestAllowances < 0
        ) {
          throw new Error("core_payroll:historical_save_unverified");
        }

        await onSaved({
          employeeId: latest.employeeId,
          payrollMonth: latest.payrollMonth,
          expectedRevision: latest.revision,
          reconciledConflict: true,
          baseSalaryHalalas: latest.baseSalaryHalalas,
          allowancesHalalas: latestAllowances,
        });

        pendingSaveRef.current = null;
        uncertainWriteRef.current = false;

        if (mounted.current) onCompleted();

        return;
      }

      uncertainWriteRef.current = false;

      const preview = await onSaved({
          employeeId: request.employeeId,
          payrollMonth: request.payrollMonth,
          expectedRevision: request.expectedRevision + 1,
          baseSalaryHalalas: request.amounts.baseSalaryHalalas,
          allowancesHalalas:
            request.amounts.housingAllowanceHalalas +
            request.amounts.transportationAllowanceHalalas +
            request.amounts.otherAllowancesHalalas,
        });

      if (
        preview.employeeId !== request.employeeId ||
        preview.payrollMonth !== request.payrollMonth ||
        preview.baseSalaryHalalas !==
          request.amounts.baseSalaryHalalas ||
        preview.allowancesHalalas !==
          request.amounts.housingAllowanceHalalas +
          request.amounts.transportationAllowanceHalalas +
          request.amounts.otherAllowancesHalalas
      ) {
        throw new Error("core_payroll:historical_preview_mismatch");
      }

      pendingSaveRef.current = null;
      uncertainWriteRef.current = false;

      if (mounted.current) onCompleted();
    } catch {
      if (!mounted.current) return;

      setPreviewFailed(true);
      setError(
        uncertainWriteRef.current
          ? "لم يتم التحقق من تطابق التصحيح المحفوظ مع الطلب. العمليات المالية محمية حتى اكتمال التحقق."
          : "تعذرت إعادة معاينة التصحيح المحفوظ. أعد المعاينة دون تكرار الحفظ."
      );
    } finally {
      saveLock.current = false;

      if (mounted.current) setSaving(false);
    }
  };

  return createPortal(
    <div
      className="dashboard-v2 payroll-modal-backdrop"
      role="presentation"
      dir="rtl"
    >
      <aside
        ref={dialogRef}
        tabIndex={-1}
        className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference historical-payroll-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="historical-payroll-settings-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saveLock.current && !correctionSavedRef.current) {
            event.preventDefault();
            onClose();
          }

          if (event.key !== "Tab") return;

          const elements = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href]'
            )
          ).filter((element) => element.getClientRects().length > 0);

          const first = elements[0];
          const last = elements[elements.length - 1];

          if (!first || !last) {
            event.preventDefault();
            return;
          }

          if (
            event.shiftKey &&
            (document.activeElement === first ||
             document.activeElement === event.currentTarget)
          ) {
            event.preventDefault();
            last.focus();
          } else if (
            !event.shiftKey &&
            document.activeElement === last
          ) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <header>
          <div>
            <span>إعداد مالي مستقل للفترة</span>
            <h2 id="historical-payroll-settings-title">
              تصحيح الراتب التاريخي
            </h2>
            <p className="historical-payroll-identity"><bdi>{employeeName}</bdi><span>{payrollMonth}</span></p>
          </div>

          <button
            type="button"
            disabled={saving || correctionSaved}
            aria-label="إغلاق"
            onClick={() => {
              if (!saveLock.current && !correctionSavedRef.current) onClose();
            }}
          >
            <span aria-hidden="true">&#215;</span>
          </button>
        </header>

        <div className="historical-payroll-body">
        <p className="dsv2-section-caption">
          يطبق هذا التصحيح على الشهر المحدد فقط. لا يغير الراتب الحالي في الملف الوظيفي، ولا يعتمد المسيرة أو يسجل صرفها.
        </p>

        {loading ? (
          <p role="status">جار تحميل إعدادات الشهر...</p>
        ) : null}

        {error ? (
          <p role="alert" className="historical-payroll-error">
            {error}
          </p>
        ) : null}

        {!loading && revision === null && !correctionSaved ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => setReload((value) => value + 1)}
          >
            إعادة تحميل إعدادات الشهر
          </button>
        ) : null}

        {!loading && revision !== null && !correctionSaved ? (
          <>
            <article className="payroll-readiness-card is-setup">
              <strong>
                {revision === 0
                  ? "إنشاء إعداد تاريخي"
                  : `تعديل الإعداد التاريخي — مراجعة ${revision}`}
              </strong>

              <small>أدخل المبالغ الفعلية المستحقة لهذه الفترة.</small>

              {previousReason ? (
                <small>سبب التصحيح السابق: {previousReason}</small>
              ) : null}
            </article>

            {requiresAllowanceBreakdown ? (
              <article className="payroll-readiness-card is-setup">
                <strong>توزيع البدلات مطلوب</strong>
                <small>
                  إجمالي البدلات في المسير:
                  {" "}
                  {Number.isSafeInteger(baselineAllowancesHalalas) &&
                   baselineAllowancesHalalas >= 0
                    ? formatAmount(baselineAllowancesHalalas)
                    : "غير متاح"}
                </small>
                <small>
                  أدخل التوزيع الفعلي للبدلات، واكتب صفرا للبدل غير المستحق.
                </small>
              </article>
            ) : null}

            <div className="historical-payroll-fields">
            {fields.map(([key, label]) => (
              <label key={key}>
                <span>{label} — ريال سعودي</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={20}
                  dir="ltr"
                  disabled={saving}
                  value={form[key]}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      [key]: event.target.value,
                    }))
                  }
                />
              </label>
            ))}
            </div>

            <article className="payroll-readiness-card is-total historical-payroll-total">
              <span>مقارنة الأجر الثابت قبل الخصومات</span>

              <div className="historical-payroll-comparison-row">
                <span>الأجر السابق</span>
                <bdi>
                  {previousTotalValid
                    ? formatAmount(previousTotal)
                    : "غير متاح"}
                </bdi>
              </div>

              <div className="historical-payroll-comparison-row">
                <span>الأجر بعد التصحيح</span>
                <bdi>
                  {total === null
                    ? "غير متاح"
                    : formatAmount(total)}
                </bdi>
              </div>

              <div className="historical-payroll-comparison-row">
                <span>الفرق</span>
                <bdi className={
                  wageDifference === null || wageDifference === 0
                    ? ""
                    : wageDifference > 0
                      ? "is-increase"
                      : "is-decrease"
                }>
                  {wageDifference === null
                    ? "غير متاح"
                    : `${wageDifference > 0 ? "+" : ""}${formatAmount(wageDifference)}`}
                </bdi>
              </div>

              <small>المقارنة تخص الأجر الثابت فقط. يحتسب صافي الراتب بعد إعادة المعاينة.</small>
            </article>

            <label>
              <span>سبب التصحيح — إلزامي</span>
              <textarea
                rows={3}
                maxLength={1000}
                disabled={saving}
                value={reason}
                placeholder="اذكر سبب اختلاف إعدادات هذا الشهر عن الملف الحالي"
                onChange={(event) => setReason(event.target.value)}
              />
              <small>{reason.trim().length}/1000</small>
            </label>

            {!amounts ? (
              <small>أدخل راتبا أساسيا أكبر من صفر وبدلات غير سالبة، بمنزلتين عشريتين كحد أقصى.</small>
            ) : null}
          </>
        ) : null}

        {correctionSaved ? (
          <article className="payroll-readiness-card">
            <strong>
              {uncertainWriteRef.current
                ? "نتيجة الحفظ غير مؤكدة"
                : "تم حفظ تصحيح الراتب"}
            </strong>
            <small>
              {uncertainWriteRef.current
                ? "تحقق من حالة التصحيح قبل تنفيذ أي عملية مالية أخرى."
                : "تم التحقق من الحفظ. إعادة المحاولة تخص المعاينة فقط."}
            </small>
          </article>
        ) : null}

        {correctionSaved && canRetryOriginalWrite ? (
          <article className="payroll-readiness-card">
            <strong>استرداد التصحيح الأصلي</strong>
            <small>
              سيتم إعادة إرسال نفس الطلب دون تغيير المبالغ أو رقم المراجعة.
              تبقى العمليات المالية محمية حتى التحقق وإعادة المعاينة.
            </small>
            <button
              type="button"
              disabled={saving}
              onClick={() => void retryPreview(true)}
            >
              إعادة إرسال التصحيح الأصلي
            </button>
          </article>
        ) : null}

        </div>

        <footer>
          <button
            type="button"
            disabled={saving || correctionSaved}
            onClick={() => {
              if (!saveLock.current && !correctionSavedRef.current) onClose();
            }}
          >
            إلغاء
          </button>

          {correctionSaved ? (
            <button
              type="button"
              disabled={saving || !previewFailed}
              onClick={() => void retryPreview()}
            >
              {saving
                ? "جار إعادة المعاينة..."
                : uncertainWriteRef.current
                   ? "التحقق من حالة الحفظ"
                   : "إعادة محاولة المعاينة"}
            </button>
          ) : (
            <button
              type="button"
              disabled={!canSave}
              onClick={() => void submit()}
            >
              {saving ? "جار الحفظ..." : "حفظ تصحيح هذا الشهر"}
            </button>
          )}
        </footer>
      </aside>
    </div>,
    document.body
  );
}
