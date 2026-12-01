import { auth, getAuthSessionGeneration } from "./firebase";

export function captureAuthSession(expectedUid?: string) {
  const user = auth.currentUser;
  const generation = getAuthSessionGeneration();

  if (!user || user.isAnonymous || !user.uid) {
    throw new Error("auth_session_required");
  }

  if (expectedUid && user.uid !== expectedUid) {
    throw new Error("auth_session_identity_mismatch");
  }

  const isCurrent = () =>
    auth.currentUser === user &&
    !user.isAnonymous &&
    getAuthSessionGeneration() === generation;

  const assertCurrent = () => {
    if (!isCurrent()) {
      throw new Error("auth_session_changed");
    }
  };

  return {
    user,
    uid: user.uid,
    generation,
    isCurrent,
    assertCurrent,

    async getToken(forceRefresh = false) {
      assertCurrent();

      const token = await user.getIdToken(forceRefresh);

      assertCurrent();

      if (!token) {
        throw new Error("auth_session_token_missing");
      }

      return token;
    },
  };
}