import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { getRedirectResult, signInWithPopup, signInWithRedirect } from "firebase/auth";
import { apiFetch } from "../lib/api-client";
import { getFirebaseGoogleAuth } from "../lib/firebase-client";
import { beginGoogleSignIn, GOOGLE_REDIRECT_PENDING_KEY } from "../lib/google-auth-flow";

export default function GoogleAuthButton({ mode = "login", onError }) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const redirectResultHandled = useRef(false);

  useEffect(() => {
    let redirectPending;
    try {
      redirectPending = window.sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) === "true";
    } catch (error) {
      onError?.(error.message || "Unable to restore Google sign-in. Please try again.");
      return;
    }

    if (!redirectPending || redirectResultHandled.current) return;
    redirectResultHandled.current = true;

    try {
      window.sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    } catch (error) {
      onError?.(error.message || "Unable to restore Google sign-in. Please try again.");
      return;
    }

    setLoading(true);
    onError?.("");
    async function completeRedirectSignIn() {
      try {
        const { auth } = getFirebaseGoogleAuth();
        const credential = await getRedirectResult(auth);
        if (!credential) {
          throw new Error("Google sign-in could not be completed. Please try again.");
        }
        await completeGoogleSignIn(credential, mode, router);
      } catch (error) {
        onError?.(getGoogleAuthErrorMessage(error));
      } finally {
        setLoading(false);
      }
    }

    completeRedirectSignIn();
  }, [mode, onError, router]);

  async function continueWithGoogle() {
    setLoading(true);
    onError?.("");
    try {
      const { auth, provider } = getFirebaseGoogleAuth();
      const credential = await beginGoogleSignIn(auth, provider, {
        popup: signInWithPopup,
        redirect: signInWithRedirect,
        storage: window.sessionStorage,
      });
      if (credential) await completeGoogleSignIn(credential, mode, router);
    } catch (error) {
      onError?.(getGoogleAuthErrorMessage(error));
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

async function completeGoogleSignIn(credential, mode, router) {
  const idToken = await credential.user.getIdToken();
  const result = await apiFetch("/api/auth/google", {
    method: "POST",
    body: JSON.stringify({ idToken }),
  });
  await router.push(result.isNewUser || mode === "signup" ? "/onboarding" : "/dashboard");
}

function getGoogleAuthErrorMessage(error) {
  if (error?.code === "auth/popup-closed-by-user") return "Google sign-in was cancelled.";
  if (error?.code === "auth/popup-blocked") return "Your browser blocked Google sign-in. Please allow redirects and try again.";
  if (error?.code === "auth/unauthorized-domain") return "Google sign-in is not enabled for this domain. Please contact support.";
  if (error?.code === "auth/operation-not-allowed") return "Google sign-in is not enabled for this account.";
  return error?.message || "Google sign-in failed.";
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
