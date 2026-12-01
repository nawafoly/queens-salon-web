import React, { useRef, useState } from "react";
import { sendPasswordResetEmail } from "firebase/auth";
import { Link } from "react-router-dom";
import { auth } from "../services/firebase";
import "../styles/AuthMobile.css";

const GENERIC_SUCCESS =
  "إذا كان البريد الإلكتروني مرتبطًا بحساب، فستصلك رسالة تحتوي على رابط آمن لإعادة تعيين كلمة المرور. يرجى التحقق من البريد الوارد والرسائل غير المرغوب فيها.";

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const ForgotPassword: React.FC = () => {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  const requestInFlight = useRef(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (requestInFlight.current || success) return;

    setError("");
    setSuccess("");

    const normalizedEmail = email.trim();

    if (!isValidEmail(normalizedEmail)) {
      setError("يرجى إدخال بريد إلكتروني صحيح.");
      return;
    }

    requestInFlight.current = true;
    setLoading(true);

    try {
      await sendPasswordResetEmail(auth, normalizedEmail);
      setSuccess(GENERIC_SUCCESS);
    } catch (cause: unknown) {
      const code =
        typeof cause === "object" &&
        cause !== null &&
        "code" in cause
          ? String(cause.code)
          : "";

      if (
        code === "auth/user-not-found" ||
        code === "auth/user-disabled" ||
        code === "auth/invalid-credential"
      ) {
        setSuccess(GENERIC_SUCCESS);
      } else if (code === "auth/too-many-requests") {
        setError(
          "تم إرسال طلبات كثيرة. يرجى المحاولة لاحقًا."
        );
      } else if (code === "auth/network-request-failed") {
        setError(
          "تعذر الاتصال بالخدمة. تحقق من اتصال الإنترنت وحاول مرة أخرى."
        );
      } else {
        setError(
          "تعذر إكمال الطلب حاليًا. يرجى المحاولة لاحقًا أو التواصل مع الإدارة."
        );
      }
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="fp-page madan-auth-shell">
      <div className="fp-card">
        <div className="madan-auth-kicker">
          MALIKAT · ACCOUNT RECOVERY
        </div>

        <h2 className="fp-title">
          {success ? "طلب استعادة كلمة المرور" : "نسيت كلمة المرور؟"}
        </h2>

        <p className="fp-subtitle">
          أدخل البريد الإلكتروني المرتبط بحسابك للحصول على رابط
          آمن لإعادة تعيين كلمة المرور.
        </p>

        {error && (
          <div className="fp-alert fp-error" role="alert">
            {error}
          </div>
        )}

        {success && (
          <div
            className="fp-alert fp-success"
            role="status"
            aria-live="polite"
          >
            {success}
          </div>
        )}

        {!success && (
          <form
            className="fp-form"
            onSubmit={handleSubmit}
            aria-busy={loading}
          >
            <label className="fp-label" htmlFor="recovery-email">
              البريد الإلكتروني المسجل
            </label>

            <input
              id="recovery-email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@email.com"
              className="fp-input"
              dir="ltr"
              required
              disabled={loading}
            />

            <button
              className="fp-btn"
              type="submit"
              disabled={loading}
            >
              {loading
                ? "جارٍ إرسال الطلب..."
                : "إرسال رابط الاستعادة"}
            </button>
          </form>
        )}

        <div className="fp-done">
          <Link to="/login" className="fp-login">
            العودة إلى تسجيل الدخول
          </Link>
        </div>
      </div>
    </div>
  );
};

export default ForgotPassword;