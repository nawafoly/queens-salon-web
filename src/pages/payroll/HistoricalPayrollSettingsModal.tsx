import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CoreHrService,
  type CoreHistoricalPayrollAmounts,
} from "../../services/CoreHrService";
import { payrollActionErrorMessage } from "../../services/coreErrorMessages";

type Props = {
  employeeId: string;
  employeeName: string;
  payrollMonth: string;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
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
  return new Intl.NumberFormat("ar-SA", {
    style: "currency",
    currency: "SAR",
  }).format(value / 100);
}

export default function HistoricalPayrollSettingsModal({
  employeeId,
  employeeName,
  payrollMonth,
  onClose,
  onSaved,
  onCompleted,
}: Props) {
  const [form, setForm] = useState<FormAmounts>(emptyAmounts);
  const [reason, setReason] = useState("");
  const [revision, setRevision] = useState<number | null>(null);
  const [previousReason, setPreviousReason] = useState("");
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
  }, [employeeId, payrollMonth, reload]);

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

  const canSave =
    !correctionSaved &&
    !loading &&
    !saving &&
    revision !== null &&
    amounts !== null &&
    reason.trim().length >= 5 &&
    reason.trim().length <= 1000;

  const submit = async () => {
    if (
      !canSave ||
      !amounts ||
      revision === null ||
      saveLock.current ||
      correctionSavedRef.current
    ) return;

    saveLock.current = true;
    setSaving(true);
    setError("");

    try {
      await CoreHrService.saveHistoricalPayrollSettings({
        employeeId,
        payrollMonth,
        expectedRevision: revision,
        amounts,
        correctionReason: reason.trim(),
      });

      correctionSavedRef.current = true;

      if (!mounted.current) return;

      setCorrectionSaved(true);

      try {
        await onSaved();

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

      setError(
        payrollActionErrorMessage(
          saveError,
          "تعذر حفظ تصحيح الراتب التاريخي."
        )
      );

      // Require a fresh server read before retrying an uncertain write.
      setRevision(null);
    } finally {
      saveLock.current = false;

      if (mounted.current) setSaving(false);
    }
  };

  const retryPreview = async () => {
    if (
      saveLock.current ||
      !correctionSavedRef.current
    ) return;

    saveLock.current = true;
    setSaving(true);
    setError("");

    try {
      await onSaved();

      if (mounted.current) onCompleted();
    } catch {
      if (!mounted.current) return;

      setPreviewFailed(true);
      setError(
        "التصحيح محفوظ، لكن المعاينة غير متاحة حاليا."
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
        className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference"
        role="dialog"
        aria-modal="true"
        aria-labelledby="historical-payroll-settings-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saveLock.current) {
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
            <p>{employeeName} ? {payrollMonth}</p>
          </div>

          <button
            type="button"
            disabled={saving}
            aria-label="إغلاق"
            onClick={onClose}
          >
            ?
          </button>
        </header>

        <p className="dsv2-section-caption">
          يطبق هذا التصحيح على الشهر المحدد فقط. لا يغير الراتب الحالي في الملف الوظيفي، ولا يعتمد المسيرة أو يسجل صرفها.
        </p>

        {loading ? (
          <p role="status">جار تحميل إعدادات الشهر...</p>
        ) : null}

        {error ? (
          <p role="alert" className="dsv2-section-caption">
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

            <article className="payroll-readiness-card is-total">
              <span>إجمالي الأجر الثابت قبل الخصومات</span>
              <strong>
                {total === null ? "?" : formatAmount(total)}
              </strong>
              <small>لا يمثل هذا المبلغ صافي الراتب بعد الحضور والتأمينات.</small>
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
            <strong>تم حفظ تصحيح الراتب</strong>
            <small>
              لا حاجة إلى حفظ التصحيح مرة أخرى.
              إعادة المحاولة تخص المعاينة فقط.
            </small>
          </article>
        ) : null}

        <footer>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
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
