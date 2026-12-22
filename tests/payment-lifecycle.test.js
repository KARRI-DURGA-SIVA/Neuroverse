const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { computeSessionPrice, CREDIT_PACKS } = require("../lib/pricing");
const { getRazorpayConfig, getRazorpayMode, isRazorpayEnabled, razorpayRequest, verifyCheckoutSignature } = require("../lib/razorpay");
const { createZoomMeeting, findZoomMeetingForSession, updateZoomMeetingDuration } = require("../lib/zoom");
const { canJoinSession, resolveSessionWindow } = require("../lib/sessionTime");

test("wallet credit packs use the configured four-card strategy", () => {
  assert.deepEqual(
    CREDIT_PACKS.map((pack) => pack.credits),
    [150, 350, 550, 950]
  );
});

test("session pricing uses selected level and duration", () => {
  const beginner = computeSessionPrice({
    baseRate: 20,
    mentorLevel: "expert",
    sessionLevel: "beginner",
    skillDifficultyFactor: 1,
    mentorAvgRating: 0,
    mentorTotalReviews: 0,
    hours: 2,
  });
  const expert = computeSessionPrice({
    baseRate: 20,
    mentorLevel: "beginner",
    sessionLevel: "expert",
    skillDifficultyFactor: 1,
    mentorAvgRating: 0,
    mentorTotalReviews: 0,
    hours: 2,
  });

  assert.equal(beginner.pricePerHour, 10);
  assert.equal(beginner.totalChargedToLearner, 22);
  assert.equal(expert.pricePerHour, 40);
  assert.equal(expert.totalChargedToLearner, 88);
});

test("session scheduling supports up to three hours and rejects longer bookings", () => {
  const valid = resolveSessionWindow({
    scheduledStart: "2027-01-20T10:00:00.000Z",
    durationMinutes: 180,
    timeZone: "Asia/Kolkata",
  });
  assert.equal(valid.durationMinutes, 180);
  assert.throws(
    () => resolveSessionWindow({ scheduledStart: "2027-01-20T10:00:00.000Z", durationMinutes: 181 }),
    /between 30 and 180 minutes/
  );
});

test("confirmed Zoom meetings remain available to both participants", () => {
  const session = {
    status: "confirmed",
    scheduled_start: "2027-01-20T10:00:00.000Z",
    session_end_at: "2027-01-20T11:00:00.000Z",
    meeting_link: "https://zoom.test/join/private",
  };
  assert.equal(canJoinSession(session, Date.parse("2027-01-20T09:44:59.000Z")), true);
  assert.equal(canJoinSession(session, Date.parse("2027-01-20T09:45:00.000Z")), true);
  assert.equal(canJoinSession(session, Date.parse("2027-01-20T10:30:00.000Z")), true);
  assert.equal(canJoinSession(session, Date.parse("2027-01-20T11:05:01.000Z")), true);
  assert.equal(canJoinSession({ ...session, status: "completed" }), false);
});

test("Razorpay checkout signature rejects tampering", () => {
  const secret = "unit-test-secret";
  const signature = crypto.createHmac("sha256", secret).update("order_1|pay_1").digest("hex");
  assert.equal(verifyCheckoutSignature("order_1", "pay_1", signature, secret), true);
  assert.equal(verifyCheckoutSignature("order_1", "pay_2", signature, secret), false);
  assert.equal(verifyCheckoutSignature("order_1", "pay_1", "invalid", secret), false);
});

test("Razorpay enables wallet checkout without the optional config ID", () => {
  const previousValues = Object.fromEntries(["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_CONFIG_ID", "RAZORPAY_CREDIT_PACK_PRICES_INR"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    RAZORPAY_KEY_ID: "rzp_test_key",
    RAZORPAY_KEY_SECRET: "unit-test-secret",
    RAZORPAY_CONFIG_ID: "",
    RAZORPAY_CREDIT_PACK_PRICES_INR: "150,350,550,950",
  });
  try {
    assert.equal(isRazorpayEnabled(getRazorpayConfig()), true);
    assert.equal(getRazorpayMode(getRazorpayConfig()), "test");
    assert.equal(getRazorpayMode({ ...getRazorpayConfig(), keyId: "rzp_live_example" }), "live");
  } finally {
    for (const [key, value] of Object.entries(previousValues)) restoreEnv(key, value);
  }
});

test("Razorpay order requests use the configured server credentials", async () => {
  const previousFetch = global.fetch;
  const previousId = process.env.RAZORPAY_KEY_ID;
  const previousSecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "unit-test-secret";
  global.fetch = async (url, options) => {
    assert.equal(url, "https://api.razorpay.com/v1/orders");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from("rzp_test_key:unit-test-secret").toString("base64")}`);
    assert.deepEqual(JSON.parse(options.body), { amount: 900, currency: "INR" });
    return Response.json({ id: "order_test", amount: 900, currency: "INR" });
  };
  try {
    const order = await razorpayRequest("/orders", { method: "POST", body: { amount: 900, currency: "INR" } });
    assert.equal(order.id, "order_test");
  } finally {
    global.fetch = previousFetch;
    restoreEnv("RAZORPAY_KEY_ID", previousId);
    restoreEnv("RAZORPAY_KEY_SECRET", previousSecret);
  }
});

test("Zoom meeting creation returns only the participant join URL", async () => {
  const previousFetch = global.fetch;
  const previousValues = Object.fromEntries(["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_USER_ID"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    ZOOM_ACCOUNT_ID: "account_test",
    ZOOM_CLIENT_ID: "client_test",
    ZOOM_CLIENT_SECRET: "secret_test",
    ZOOM_USER_ID: "me",
  });
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    if (String(url).startsWith("https://zoom.us/oauth/token")) return Response.json({ access_token: "test-token", expires_in: 3600 });
    return Response.json({ id: 12345, join_url: "https://zoom.test/join/12345", start_url: "https://zoom.test/host/secret", uuid: "abc123" });
  };
  try {
    const meeting = await createZoomMeeting({
      sessionId: "42",
      title: "Test lesson",
      scheduledStart: "2026-11-01T10:00:00.000Z",
      durationMinutes: 60,
    });
    assert.equal(meeting.id, "12345");
    assert.equal(meeting.joinUrl, "https://zoom.test/join/12345");
    assert.match(calls[1].url, /\/users\/me\/meetings$/);
    assert.equal(JSON.parse(calls[1].options.body).duration, 60);
    assert.equal(JSON.parse(calls[1].options.body).start_time, "2026-11-01T10:00:00.000Z");

    await updateZoomMeetingDuration("12345", 75);
    assert.equal(calls[2].options.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[2].options.body), { duration: 75 });
  } finally {
    global.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousValues)) restoreEnv(key, value);
  }
});

test("Zoom retry finds an existing meeting by session agenda", async () => {
  const previousFetch = global.fetch;
  const previousValues = Object.fromEntries(["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_USER_ID"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    ZOOM_ACCOUNT_ID: "account_test",
    ZOOM_CLIENT_ID: "client_test",
    ZOOM_CLIENT_SECRET: "secret_test",
    ZOOM_USER_ID: "me",
  });
  global.fetch = async (url, options) => {
    if (String(url).startsWith("https://zoom.us/oauth/token")) {
      return Response.json({ access_token: "retry-test-token", expires_in: 3600 });
    }
    assert.match(String(url), /\/users\/me\/meetings\?type=scheduled&page_size=300$/);
    assert.equal(options.method, "GET");
    return Response.json({ meetings: [
      { id: 98765, agenda: "NuNovers session 42", join_url: "https://zoom.test/join/98765" },
      { id: 98766, agenda: "Another session", join_url: "https://zoom.test/join/98766" },
    ] });
  };
  try {
    const meeting = await findZoomMeetingForSession("42");
    assert.equal(meeting.id, "98765");
    assert.equal(meeting.joinUrl, "https://zoom.test/join/98765");
  } finally {
    global.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousValues)) restoreEnv(key, value);
  }
});

function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
