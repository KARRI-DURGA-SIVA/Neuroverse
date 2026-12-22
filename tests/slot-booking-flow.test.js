const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const jwt = require("jsonwebtoken");
const path = require("node:path");
const { formatSlotDate, normalizeSlotDate } = require("../lib/slotDate.js");

const previousDatabaseUrl = process.env.DATABASE_URL;
const previousJwtSecret = process.env.JWT_SECRET;
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/neuroverse_test";
process.env.JWT_SECRET = "slot-booking-test-secret";

const projectRoot = path.resolve(__dirname, "..");
const originalJsLoader = require.extensions[".js"];
require.extensions[".js"] = function loadProjectModule(module, filename) {
  const relativePath = path.relative(projectRoot, filename);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath) || relativePath.split(path.sep).includes("node_modules")) {
    return originalJsLoader(module, filename);
  }

  const { transformSync } = require("next/dist/build/swc");
  const source = fs.readFileSync(filename, "utf8");
  const { code } = transformSync(source, {
    jsc: { parser: { syntax: "ecmascript", jsx: true }, target: "es2022" },
    module: { type: "commonjs" },
  });
  module._compile(code, filename);
};

test("slot dates normalize date-only and ISO timestamp values without appending a second time", () => {
  assert.equal(normalizeSlotDate("2027-04-03"), "2027-04-03");
  assert.equal(normalizeSlotDate("2027-04-03T00:00:00.000Z"), "2027-04-03");
  assert.equal(formatSlotDate("2027-04-03T00:00:00.000Z"), formatSlotDate("2027-04-03"));
  assert.equal(normalizeSlotDate("2027-02-30"), null);
});

test("publishing, booking, reserving credits, and Zoom confirmation preserve one slot date", async () => {
  const pool = require("../lib/db.js").getPool();
  const slotsModule = require("../pages/api/slots.js");
  const bookModule = require("../pages/api/sessions/book.js");
  const confirmModule = require("../pages/api/sessions/[id]/confirm.js");
  const previousConnect = pool.connect;
  const previousQuery = pool.query;
  const previousFetch = global.fetch;
  const previousZoomEnv = Object.fromEntries(
    ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_USER_ID"].map((key) => [key, process.env[key]])
  );
  Object.assign(process.env, {
    ZOOM_ACCOUNT_ID: "test-account",
    ZOOM_CLIENT_ID: "test-client",
    ZOOM_CLIENT_SECRET: "test-secret",
    ZOOM_USER_ID: "me",
  });

  const slotDate = getFutureDate();
  const state = {
    slot: null,
    session: null,
    learnerCredits: 100,
    mentorCredits: 10,
    bookingQueries: [],
    transactions: [],
  };
  const client = {
    query: (sql, params = []) => queryDatabase(state, sql, params),
    release() {},
  };
  pool.connect = async () => client;
  pool.query = (sql, params = []) => queryDatabase(state, sql, params);
  global.fetch = async (url, options = {}) => {
    if (String(url).startsWith("https://zoom.us/oauth/token")) {
      return Response.json({ access_token: "test-token", expires_in: 3600 });
    }
    if (String(url).includes("/meetings?type=scheduled")) {
      return Response.json({ meetings: [] });
    }
    if (options.method === "POST") {
      return Response.json({
        id: 88001,
        uuid: "zoom-test-uuid",
        join_url: "https://zoom.test/join/88001",
        start_url: "https://zoom.test/host/secret",
        start_time: state.session.scheduled_start,
        duration: 60,
      });
    }
    throw new Error(`Unexpected Zoom request: ${url}`);
  };

  try {
    const cookie = `neuroverse_token=${jwt.sign({ userId: "11" }, process.env.JWT_SECRET)}`;
    const publishResponse = mockResponse();
    await slotsModule.default({
      method: "POST",
      headers: { cookie },
      body: { date: slotDate, startTime: "09:00" },
    }, publishResponse);

    assert.equal(publishResponse.statusCode, 201);
    assert.equal(publishResponse.body.slot.slot_date, slotDate);
    assert.equal(state.slot.status, "open");

    const mentorSlotsResponse = mockResponse();
    await slotsModule.default({
      method: "GET",
      headers: { cookie },
      query: { mine: "true" },
    }, mentorSlotsResponse);
    assert.equal(mentorSlotsResponse.statusCode, 200);
    assert.equal(mentorSlotsResponse.body.slots[0].slot_date, slotDate);

    const learnerSlotsResponse = mockResponse();
    await slotsModule.default({
      method: "GET",
      headers: { cookie },
      query: { enrollmentId: "91" },
    }, learnerSlotsResponse);
    assert.equal(learnerSlotsResponse.statusCode, 200);
    assert.equal(learnerSlotsResponse.body.slots[0].slot_date, slotDate);

    const bookingResponse = mockResponse();
    await bookModule.default({
      method: "POST",
      headers: { cookie },
      body: { slotId: state.slot.id, enrollmentId: "91", requestKey: "slot-booking-test-1" },
    }, bookingResponse);

    assert.equal(bookingResponse.statusCode, 201, bookingResponse.body?.error);
    assert.equal(bookingResponse.body.session.session_date, slotDate);
    assert.equal(bookingResponse.body.session.payment_status, "reserved");
    assert.equal(state.slot.status, "booked");
    assert.equal(state.learnerCredits, 100);
    assert.equal(state.transactions.length, 0);
    const wallet = await require("../lib/sessionSettlement.js").availableCreditsForLearner(client, "11");
    assert.equal(wallet.balance, 100);
    assert.equal(wallet.reserved, state.session.total_charged_to_learner);
    assert.equal(wallet.available, 100 - state.session.total_charged_to_learner);
    assert.ok(state.bookingQueries.some(({ sql, params }) =>
      sql.includes("session_date = $2") && params[1] === slotDate
    ));

    const confirmResponse = mockResponse();
    await confirmModule.default({
      method: "POST",
      headers: { cookie },
      query: { id: state.session.id },
      body: { scheduledStart: state.session.scheduled_start },
    }, confirmResponse);

    assert.equal(confirmResponse.statusCode, 200, confirmResponse.body?.error);
    assert.equal(confirmResponse.body.session.status, "confirmed");
    assert.equal(confirmResponse.body.session.payment_status, "reserved");
    assert.equal(confirmResponse.body.session.meeting_link, "https://zoom.test/join/88001");
    assert.equal(confirmResponse.body.session.meeting_link.includes("/host/"), false);
    assert.equal(state.learnerCredits, 100);
    assert.equal(state.transactions.length, 0);
  } finally {
    pool.connect = previousConnect;
    pool.query = previousQuery;
    global.fetch = previousFetch;
    restoreEnv("DATABASE_URL", previousDatabaseUrl);
    restoreEnv("JWT_SECRET", previousJwtSecret);
    for (const [key, value] of Object.entries(previousZoomEnv)) restoreEnv(key, value);
  }
});

function queryDatabase(state, sql, params = []) {
  const statement = sql.replace(/\s+/g, " ").trim();
  state.bookingQueries.push({ sql: statement, params });

  if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
  if (statement.startsWith("SELECT id FROM users WHERE id = $1 FOR UPDATE")) {
    return { rows: [{ id: params[0] }] };
  }
  if (statement.startsWith("SELECT id FROM courses WHERE mentor_id")) return { rows: [{ id: "501" }] };
  if (statement.startsWith("SELECT id FROM sessions") && statement.includes("scheduled_start < $4")) return { rows: [] };

  if (statement.startsWith("INSERT INTO mentor_slots")) {
    assert.match(statement, /to_char\(slot_date, 'YYYY-MM-DD'\) AS slot_date/);
    state.slot = {
      id: "301",
      mentor_id: "22",
      slot_date: params[1],
      start_time: params[2],
      end_time: params[3],
      time_zone: params[4],
      status: "open",
    };
    return { rows: [{ ...state.slot }] };
  }

  if (statement.startsWith("SELECT * FROM sessions WHERE learner_id = $1 AND request_key")) return { rows: [] };
  if (statement.startsWith("SELECT id, mentor_id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date")) {
    assert.match(statement, /to_char\(slot_date, 'YYYY-MM-DD'\) AS slot_date/);
    return { rows: state.slot ? [{ ...state.slot }] : [] };
  }
  if (statement.startsWith("SELECT slot.id, slot.mentor_id, to_char(slot.slot_date, 'YYYY-MM-DD') AS slot_date")) {
    return { rows: state.slot ? [{ ...state.slot }] : [] };
  }
  if (statement.startsWith("SELECT e.*, c.title")) {
    return { rows: [{
      id: "91",
      course_id: "501",
      learner_id: "11",
      mentor_id: "22",
      status: "active",
      title: "Test course",
      skill_id: "9",
      total_hours: 30,
      base_rate_credits: 15,
      mentor_level: "beginner",
      is_active: true,
      difficulty_factor: 1,
      avg_rating: 0,
      total_reviews: 0,
      mentor_email: "mentor@example.test",
    }] };
  }
  if (statement.startsWith("SELECT COUNT(*)::int AS booked_hours")) return { rows: [{ booked_hours: 0 }] };
  if (statement.startsWith("SELECT id FROM users WHERE id = ANY")) return { rows: [] };
  if (statement.includes("scheduled_start < $5::timestamptz")) return { rows: [] };
  if (statement.includes("session_date = $2")) return { rows: [] };
  if (statement.startsWith("SELECT credits FROM users WHERE id = $1 FOR UPDATE")) {
    return { rows: [{ credits: state.learnerCredits }] };
  }
  if (statement.startsWith("SELECT COALESCE(SUM(total_charged_to_learner)")) {
    const reserved = state.session?.payment_status === "reserved" ? state.session.total_charged_to_learner : 0;
    return { rows: [{ reserved }] };
  }

  if (statement.startsWith("UPDATE mentor_slots SET status = 'booked'")) {
    state.slot = { ...state.slot, status: "booked" };
    return { rows: [{ id: state.slot.id }] };
  }
  if (statement.startsWith("INSERT INTO sessions")) {
    const [
      learnerId, mentorId, courseId, enrollmentId, slotId, scheduledStart, sessionDate,
      startTime, endTime, sessionEndAt, pricePerHour, baseCredits, platformFee,
      totalCharged, creditedToMentor, status, skillLevel, requestKey,
    ] = params;
    state.session = {
      id: "701",
      learner_id: learnerId,
      mentor_id: mentorId,
      course_id: courseId,
      enrollment_id: enrollmentId,
      slot_id: slotId,
      hours: 1,
      scheduled_start: scheduledStart,
      session_date: sessionDate,
      start_time: startTime,
      end_time: endTime,
      duration_minutes: 60,
      session_end_at: sessionEndAt,
      price_per_hour: pricePerHour,
      base_credits: baseCredits,
      platform_fee_credits: platformFee,
      total_charged_to_learner: totalCharged,
      credited_to_mentor: creditedToMentor,
      status,
      meeting_link: null,
      meeting_status: "not_created",
      skill_level: skillLevel,
      payment_status: "reserved",
      payment_attempt: 1,
      request_key: requestKey,
      zoom_duration_minutes: 60,
    };
    return { rows: [{ ...state.session }] };
  }
  if (statement.startsWith("INSERT INTO notifications")) return { rows: [] };

  if (statement.startsWith("SELECT * FROM sessions WHERE id = $1")) {
    return { rows: state.session ? [{ ...state.session }] : [] };
  }
  if (statement.startsWith("UPDATE sessions SET zoom_creation_started_at = now()")) {
    state.session.zoom_creation_started_at = new Date().toISOString();
    return { rows: [] };
  }
  if (statement.startsWith("SELECT title FROM courses WHERE id = $1")) {
    return { rows: [{ title: "Test course" }] };
  }
  if (statement.startsWith("UPDATE sessions SET meeting_status = 'creating'")) {
    state.session.meeting_status = "creating";
    return { rows: [] };
  }
  if (statement.startsWith("UPDATE sessions SET meeting_link = $2")) {
    state.session = {
      ...state.session,
      meeting_link: params[1],
      zoom_meeting_id: params[2],
      zoom_meeting_uuid: params[3],
      zoom_start_time: params[4],
      zoom_duration_minutes: params[5],
      meeting_status: "scheduled",
    };
    return { rows: [] };
  }
  if (statement.startsWith("INSERT INTO session_meeting_jobs")) return { rows: [] };
  if (statement.startsWith("UPDATE sessions SET status = $2, payment_status = 'reserved'")) {
    state.session = {
      ...state.session,
      status: params[1],
      meeting_link: params[2],
      zoom_meeting_id: params[3],
      zoom_meeting_uuid: params[4],
      payment_status: "reserved",
    };
    return { rows: [{ ...state.session }] };
  }
  if (statement.startsWith("SELECT * FROM sessions WHERE id = $1")) {
    return { rows: state.session ? [{ ...state.session }] : [] };
  }

  throw new Error(`Unexpected query in slot booking flow test: ${statement}`);
}

function mockResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = JSON.parse(JSON.stringify(body));
      return this;
    },
  };
}

function getFutureDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
