import { getPool } from "../../../lib/db";
const { getUserFromReq } = require("../../../lib/auth");
const { runOnce } = require("../../../lib/sessionWorker");

export default async function handler(req, res) {
  // Cron endpoints must be protected in production. If CRON_SECRET is set,
  // require the `Authorization: Bearer <secret>` header.
  if (process.env.CRON_SECRET) {
    const auth = req.headers.authorization || "";
    if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
      return res.status(401).json({ error: "Unauthorized" });
    }
  }

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const limit = Math.min(Number(req.query?.limit) || 10, 50);
  try {
    const results = await runOnce(limit);
    return res.status(200).json({ processed: results.length, results });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
