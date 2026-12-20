import { useState } from "react";
import { useRouter } from "next/router";
import { signInWithPopup } from "firebase/auth";
import { apiFetch } from "../lib/api-client";
import { getFirebaseGoogleAuth } from "../lib/firebase-client";

export default function GoogleAuthButton({ mode = "login", onError }) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  async function continueWithGoogle() {
    setLoading(true);
    onError?.("");
    try {
      const { auth, provider } = getFirebaseGoogleAuth();
      const credential = await signInWithPopup(auth, provider);
      const idToken = await credential.user.getIdToken();
      const result = await apiFetch("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ idToken }),
      });
      await router.push(result.isNewUser || mode === "signup" ? "/onboarding" : "/dashboard");
    } catch (error) {
      const message = error?.code === "auth/popup-closed-by-user"
        ? "Google sign-in was cancelled."
        : error?.code === "auth/popup-blocked"
          ? "Your browser blocked the Google sign-in window. Allow pop-ups and try again."
          : error.message || "Google sign-in failed.";
      onError?.(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <button type="button" onClick={continueWithGoogle} disabled={loading} className="flex w-full items-center justify-center gap-3 rounded-lg border border-[#d8dce5] bg-white px-4 py-2.5 text-sm font-medium text-[#25304a] transition hover:bg-[#f8f9fc] disabled:cursor-not-allowed disabled:opacity-60">
      <GoogleLogo />
      {loading ? "Connecting to Google..." : "Continue with Google"}
    </button>
  );
}

function GoogleLogo() {
  return (
    <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M21.6 12.23c0-.71-.06-1.4-.18-2.07H12v3.91h5.38a4.6 4.6 0 0 1-2 3.02v2.54h3.24c1.9-1.75 2.98-4.32 2.98-7.4Z" />
      <path fill="#34A853" d="M12 22c2.7 0 4.97-.9 6.63-2.42l-3.24-2.54c-.9.6-2.05.96-3.39.96-2.61 0-4.82-1.76-5.61-4.13H3.04v2.62A10 10 0 0 0 12 22Z" />
      <path fill="#FBBC05" d="M6.39 13.87A6.02 6.02 0 0 1 6.08 12c0-.65.11-1.28.31-1.87V7.51H3.04A10 10 0 0 0 2 12c0 1.61.39 3.14 1.04 4.49l3.35-2.62Z" />
      <path fill="#EA4335" d="M12 6c1.47 0 2.79.51 3.83 1.5l2.87-2.87A9.65 9.65 0 0 0 12 2a10 10 0 0 0-8.96 5.51l3.35 2.62C7.18 7.76 9.39 6 12 6Z" />
    </svg>
  );
}
