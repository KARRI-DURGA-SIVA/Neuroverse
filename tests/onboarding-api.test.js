const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.DATABASE_URL ||= "postgresql://test:test@localhost:5432/neuroverse_test";
process.env.JWT_SECRET = "onboarding-test-secret";

let loadedModules;
async function getModules() {
  if (!loadedModules) {
    loadedModules = Promise.all([
      import("../lib/db.js"),
      import("../lib/auth.js"),
      import("../pages/api/auth/signup.js"),
      import("../pages/api/skills/index.js"),
      import("../pages/api/user/skills.js"),
    ]).then(([db, auth, signup, skills, userSkills]) => ({
      pool: db.default,
      auth,
      signupHandler: signup.default,
      skillsHandler: skills.default,
      userSkillsHandler: userSkills.default,
    }));
  }
  return loadedModules;
}

test("signup sets a cookie accepted by the onboarding authentication helper", async () => {
  const { pool, auth, signupHandler } = await getModules();
  const originalQuery = pool.query;
  const response = mockResponse();
  pool.query = async (sql) => {
    if (sql.includes("SELECT id FROM users")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO users")) {
      return { rows: [{ id: "17", name: "Learner", email: "learner@example.test" }], rowCount: 1 };
    }
    throw new Error(`Unexpected signup query: ${sql}`);
  };

  try {
    await signupHandler({
      method: "POST",
      body: { name: "Learner", email: "learner@example.test", password: "password123" },
    }, response);
  } finally {
    pool.query = originalQuery;
  }

  assert.equal(response.statusCode, 201);
  const cookie = response.headers["Set-Cookie"];
  assert.match(cookie, /^neuroverse_token=/);
  const token = decodeURIComponent(cookie.match(/neuroverse_token=([^;]+)/)[1]);
  const user = auth.getUserFromReq({ headers: { cookie: `neuroverse_token=${token}` } });
  assert.equal(user.id, "17");
});

test("custom skill POST creates a catalog entry and reuses a case-insensitive match", async () => {
  const { pool, skillsHandler } = await getModules();
  const originalConnect = pool.connect;
  let inserted;
  let insertCount = 0;
  const client = {
    async query(sql, params = []) {
      const statement = sql.replace(/\s+/g, " ").trim();
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
      if (statement.startsWith("SELECT pg_advisory_xact_lock")) return { rows: [] };
      if (statement.startsWith("SELECT * FROM skills")) {
        return { rows: inserted && inserted.name.toLowerCase() === params[0].toLowerCase() ? [inserted] : [] };
      }
      if (statement.startsWith("INSERT INTO skills")) {
        insertCount += 1;
        inserted = {
          id: 101,
          name: params[0],
          category: "general",
          test_type: "mcq",
          is_custom: true,
        };
        return { rows: [inserted] };
      }
      throw new Error(`Unexpected skills query: ${statement}`);
    },
    release() {},
  };
  pool.connect = async () => client;

  function request(name) {
    return {
      method: "POST",
      headers: {
        cookie: `neuroverse_token=${jwt.sign({ userId: "17" }, process.env.JWT_SECRET)}`,
      },
      body: { name },
    };
  }

  try {
    const first = mockResponse();
    await skillsHandler(request("Rust"), first);
    const duplicate = mockResponse();
    await skillsHandler(request("RUST"), duplicate);

    assert.equal(first.statusCode, 201);
    assert.equal(first.body.skill.is_custom, true);
    assert.equal(duplicate.statusCode, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(insertCount, 1);
  } finally {
    pool.connect = originalConnect;
  }
});

test("Continue saves known and learning skills with the new signup cookie", async () => {
  const { pool, userSkillsHandler } = await getModules();
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (sql, params) => {
    statements.push({ sql, params });
    return { rows: [] };
  };
  const response = mockResponse();

  try {
    await userSkillsHandler({
      method: "POST",
      headers: {
        cookie: `neuroverse_token=${jwt.sign({ userId: "17" }, process.env.JWT_SECRET)}`,
      },
      body: {
        known: [101],
        learning: [{ skillId: 102, desiredLevel: "intermediate" }],
      },
    }, response);
  } finally {
    pool.query = originalQuery;
  }

  assert.equal(response.statusCode, 200);
  assert.equal(statements.length, 2);
  assert.match(statements[0].sql, /VALUES \(\$1, \$2, 'known'\)/);
  assert.deepEqual(statements[0].params, ["17", 101]);
  assert.match(statements[1].sql, /'learning', \$3/);
  assert.deepEqual(statements[1].params, ["17", 102, "intermediate"]);
});

function mockResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}
