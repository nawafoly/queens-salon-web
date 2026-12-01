import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(
  "src/pages/ForgotPassword.tsx",
  "utf8"
);

test("password recovery uses Firebase authentication", () => {
  assert.match(
    source,
    /import\s*\{\s*sendPasswordResetEmail\s*\}\s*from\s*["']firebase\/auth["']/
  );

  assert.match(
    source,
    /await\s+sendPasswordResetEmail\(auth,\s*normalizedEmail\)/
  );
});

test("password recovery never accesses browser credential storage", () => {
  assert.doesNotMatch(
    source,
    /\b(?:localStorage|sessionStorage|indexedDB)\b/
  );
});

test("password recovery never validates OTP in the browser", () => {
  assert.doesNotMatch(
    source,
    /\b(?:enteredOtp|handleVerifyOtp|setOtp|handleResetPassword)\b/
  );
});

test("password recovery does not call the legacy OTP endpoint", () => {
  assert.doesNotMatch(
    source,
    /send-otp-email|localhost:5173|SERVER_URL/
  );
});

test("password recovery does not store a new password locally", () => {
  assert.doesNotMatch(
    source,
    /\b(?:newPassword|confirmPassword|writeUsers|readUsers|StoredUser)\b/
  );
});

test("account-specific errors use a generic recovery response", () => {
  assert.match(
    source,
    /auth\/user-not-found[\s\S]*?auth\/user-disabled[\s\S]*?auth\/invalid-credential[\s\S]*?setSuccess\(GENERIC_SUCCESS\)/
  );
});

test("duplicate recovery requests are blocked while pending", () => {
  assert.match(
    source,
    /if\s*\(requestInFlight\.current\s*\|\|\s*success\)\s*return/
  );

  assert.match(source, /requestInFlight\.current\s*=\s*true/);

  assert.match(
    source,
    /finally\s*\{[\s\S]*?requestInFlight\.current\s*=\s*false/
  );
});

test("network failures do not report a successful password change", () => {
  assert.match(
    source,
    /auth\/network-request-failed[\s\S]*?setError\(/
  );

  assert.doesNotMatch(
    source,
    /تم تغيير كلمة المرور بنجاح|تم تحديث كلمة المرور بنجاح/
  );
});

test("existing recovery page styling is preserved", () => {
  assert.match(source, /AuthMobile\.css/);
  assert.match(source, /fp-page/);
  assert.match(source, /fp-card/);
  assert.match(source, /fp-form/);
});

test("existing reset page uses Firebase verification and confirmation", () => {
  const reset = fs.readFileSync(
    "src/pages/ResetPassword.tsx",
    "utf8"
  );

  assert.match(reset, /verifyPasswordResetCode\(auth,\s*oobCode\)/);

  assert.match(
    reset,
    /confirmPasswordReset\(auth,\s*oobCode,\s*newPassword\)/
  );
});