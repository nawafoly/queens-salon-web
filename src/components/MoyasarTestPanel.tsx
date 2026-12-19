import { useCallback, useEffect, useRef, useState } from "react";
import { coreApiRequest } from "../services/coreApiClient";
import "./MoyasarTestPanel.css";

const states = {
  pending: "الفاتورة جاهزة. افتحي ميسر في تبويب جديد ثم ارجعي للتحقق.",
  test_paid: "تحققنا من نجاح الدفع التجريبي. لم يتغيّر رصيد الحجز.",
  expired: "انتهت صلاحية الفاتورة التجريبية.",
  failed: "لم تنجح عملية الدفع التجريبية.",
  canceled: "أُلغيت الفاتورة التجريبية.",
  refunded: "تم استرداد المبلغ التجريبي.",
  voided: "أُبطلت العملية التجريبية.",
  on_hold: "العملية التجريبية معلّقة.",
};
type Result = {
  mode: "test";
  amountHalalas: number;
  currency: "SAR";
  state: keyof typeof states;
  url?: string;
};

export default function MoyasarTestPanel({ publicId }: { publicId: string }) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [data, setData] = useState<Result | null>(null);

  const request = useCallback(async (action: "start" | "refresh") => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(false);
    try {
      const result = await coreApiRequest<Result>("/api/core/client/moyasar-qa", {
        method: "POST", body: { action, publicId }, timeoutMs: 18000,
      });
      if (result?.mode !== "test" || result.currency !== "SAR" ||
          !Number.isSafeInteger(result.amountHalalas) || result.amountHalalas < 100 ||
          !Object.prototype.hasOwnProperty.call(states, result.state)) throw new Error();
      if (result.state === "pending") {
        const url = new URL(result.url || "");
        if (url.origin !== "https://checkout.moyasar.com" || url.username || url.password ||
            !url.pathname.startsWith("/invoices/")) throw new Error();
      }
      setData(result);
    } catch {
      setData(null);
      setError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [publicId]);

  useEffect(() => {
    if (data?.state !== "pending") return;
    const checkOnReturn = () => {
      if (document.visibilityState === "visible") void request("refresh");
    };
    window.addEventListener("focus", checkOnReturn);
    document.addEventListener("visibilitychange", checkOnReturn);
    return () => {
      window.removeEventListener("focus", checkOnReturn);
      document.removeEventListener("visibilitychange", checkOnReturn);
    };
  }, [data?.state, request]);

  return (
    <section className="mk-payment-qa" dir="rtl" aria-label="تجربة الدفع" aria-busy={busy}>
      <strong>ميسر · تجربة فقط</strong>
      <p>استخدمي بيانات اختبار فقط. هذه التجربة لا تخصم أموالًا ولا تؤكد الحجز.</p>
      <div role="status">
        {busy ? "جارٍ التحقق…" : error ? "تعذّر التحقق. راجعي إعدادات التجربة وحالة الفاتورة قبل المحاولة مرة أخرى."
          : data && <><b>{(data.amountHalalas / 100).toFixed(2)} ريال</b> · {states[data.state]}</>}
      </div>
      <div className="mk-payment-qa-actions">
        {!busy && data?.state === "pending" &&
          <a href={data.url} target="_blank" rel="noopener noreferrer">فتح ميسر التجريبي ↗</a>}
        <button type="button" disabled={busy} onClick={() => void request(data ? "refresh" : "start")}>
          {data ? "إعادة التحقق" : error ? "استرجاع أو تجهيز الفاتورة" : "تجهيز فاتورة تجريبية"}
        </button>
      </div>
    </section>
  );
}
