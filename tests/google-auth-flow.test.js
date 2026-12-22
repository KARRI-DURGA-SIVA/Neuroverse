const test = require("node:test");
const assert = require("node:assert/strict");

async function getFlow() {
  return import("../lib/google-auth-flow.js");
}

test("blocked Google popup falls back to redirect and records the pending result", async () => {
  const { beginGoogleSignIn, GOOGLE_REDIRECT_PENDING_KEY } = await getFlow();
  const calls = [];
  const storage = {
    setItem(key, value) {
      calls.push(["setItem", key, value]);
    },
    removeItem(key) {
      calls.push(["removeItem", key]);
    },
  };
  const auth = {};
  const provider = {};

  const result = await beginGoogleSignIn(auth, provider, {
    popup: async () => {
      throw { code: "auth/popup-blocked" };
    },
    redirect: async (actualAuth, actualProvider) => {
      calls.push(["redirect", actualAuth, actualProvider]);
    },
    storage,
  });

  assert.equal(result, null);
  assert.deepEqual(calls, [
    ["setItem", GOOGLE_REDIRECT_PENDING_KEY, "true"],
    ["redirect", auth, provider],
  ]);
});

test("other popup errors are surfaced without starting a redirect", async () => {
  const { beginGoogleSignIn } = await getFlow();
  const popupError = new Error("Google sign-in cancelled");
  let redirectCalled = false;

  await assert.rejects(
    beginGoogleSignIn({}, {}, {
      popup: async () => {
        throw popupError;
      },
      redirect: async () => {
        redirectCalled = true;
      },
      storage: { setItem() {}, removeItem() {} },
    }),
    (error) => error === popupError
  );
  assert.equal(redirectCalled, false);
});

test("failed redirect clears its pending marker and surfaces the redirect error", async () => {
  const { beginGoogleSignIn, GOOGLE_REDIRECT_PENDING_KEY } = await getFlow();
  const redirectError = new Error("Redirect failed");
  const removed = [];

  await assert.rejects(
    beginGoogleSignIn({}, {}, {
      popup: async () => {
        throw { code: "auth/popup-blocked" };
      },
      redirect: async () => {
        throw redirectError;
      },
      storage: {
        setItem() {},
        removeItem(key) {
          removed.push(key);
        },
      },
    }),
    (error) => error === redirectError
  );
  assert.deepEqual(removed, [GOOGLE_REDIRECT_PENDING_KEY]);
});
