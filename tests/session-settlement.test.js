const test = require("node:test");
const assert = require("node:assert/strict");
const { settleCompletedSession, releaseSessionReservation } = require("../lib/sessionSettlement");

test("completion transfers reserved credits exactly once", async () => {
  const state = {
    session: {
      id: 42,
      learner_id: 1,
      mentor_id: 2,
      payment_status: "reserved",
      payment_attempt: 1,
      meeting_started_at: new Date().toISOString(),
      total_charged_to_learner: 22,
      credited_to_mentor: 18,
      status: "in_progress",
    },
    users: { 1: 50, 2: 10 },
    transactions: [],
  };
  const client = fakeSettlementClient(state);

  const first = await settleCompletedSession(client, 42);
  const second = await settleCompletedSession(client, 42);

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(state.users[1], 28);
  assert.equal(state.users[2], 28);
  assert.equal(state.session.payment_status, "paid");
  assert.equal(state.session.status, "completed");
  assert.equal(state.transactions.length, 2);
});

test("failed session releases a reservation without changing balances", async () => {
  const state = {
    session: { id: 43, learner_id: 1, mentor_id: 2, payment_status: "reserved", status: "confirmed" },
    users: { 1: 50, 2: 10 },
    transactions: [],
  };
  const client = fakeSettlementClient(state);
  await releaseSessionReservation(client, 43, "Meeting failed");
  assert.equal(state.session.payment_status, "released");
  assert.deepEqual(state.users, { 1: 50, 2: 10 });
  assert.equal(state.transactions.length, 0);
});

function fakeSettlementClient(state) {
  return {
    async query(sql, params = []) {
      const compact = sql.replace(/\s+/g, " ").trim();
      if (compact.startsWith("SELECT * FROM sessions WHERE id")) return { rows: [state.session] };
      if (compact.startsWith("SELECT id FROM users")) return { rows: [] };
      if (compact.startsWith("SELECT credits FROM users")) return { rows: [{ credits: state.users[params[0]] }] };
      if (compact.startsWith("UPDATE users SET credits = credits -")) {
        state.users[params[1]] -= Number(params[0]);
        return { rows: [] };
      }
      if (compact.startsWith("UPDATE users SET credits = credits +")) {
        state.users[params[1]] += Number(params[0]);
        return { rows: [] };
      }
      if (compact.startsWith("INSERT INTO transactions")) {
        state.transactions.push({ userId: params[0], credits: params[1] }, { userId: params[3], credits: params[4] });
        return { rows: [] };
      }
      if (compact.startsWith("UPDATE sessions") && compact.includes("payment_status = 'paid'")) {
        state.session = { ...state.session, status: params[1], payment_status: "paid" };
        return { rows: [state.session] };
      }
      if (compact.startsWith("UPDATE sessions") && compact.includes("payment_status = 'released'")) {
        if (state.session.payment_status !== "reserved") return { rows: [] };
        state.session = { ...state.session, payment_status: "released", payment_reference: null };
        return { rows: [state.session] };
      }
      if (compact.startsWith("INSERT INTO notifications")) return { rows: [] };
      throw new Error(`Unexpected test query: ${compact}`);
    },
  };
}
