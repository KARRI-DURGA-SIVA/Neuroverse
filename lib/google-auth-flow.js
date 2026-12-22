export const GOOGLE_REDIRECT_PENDING_KEY = "neuroverse_google_redirect_pending";

export async function beginGoogleSignIn(auth, provider, { popup, redirect, storage }) {
  try {
    return await popup(auth, provider);
  } catch (error) {
    if (error?.code !== "auth/popup-blocked") throw error;

    storage.setItem(GOOGLE_REDIRECT_PENDING_KEY, "true");
    try {
      await redirect(auth, provider);
      return null;
    } catch (redirectError) {
      storage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
      throw redirectError;
    }
  }
}
