
import { getPool, query } from "../../../lib/db.js";
import { getAuthenticatedUser } from "../../../lib/auth.js";

export default async function handler(req, res) {
  res.setHeader(
    "Cache-Control",
    "no-store, no-cache, must-revalidate"
  );

  try {
    const authUser = getAuthenticatedUser(req);
    const userId = authUser?.userId ?? authUser?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "Not authenticated",
      });
    }

    if (req.method === "GET") {
      const result = await query("SELECT * FROM skills ORDER BY name ASC");

      return res.status(200).json({
        success: true,
        skills: result.rows,
      });
    }

    if (req.method === "POST") {
      const name = typeof req.body?.name === "string"
        ? req.body.name.trim().replace(/\s+/g, " ")
        : "";
      if (!name || name.length > 80) {
        return res.status(400).json({
          success: false,
          error: "Skill name must be between 1 and 80 characters",
        });
      }

      const client = await getPool().connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext(LOWER($1)))", [name]);
        const existing = await client.query(
          `SELECT * FROM skills
           WHERE LOWER(name) = LOWER($1)
           ORDER BY id
           LIMIT 1`,
          [name]
        );
        if (existing.rows.length) {
          await client.query("COMMIT");
          return res.status(200).json({ success: true, skill: existing.rows[0], duplicate: true });
        }

        const inserted = await client.query(
          `INSERT INTO skills (name, category, test_type, is_custom)
           VALUES ($1, 'general', 'mcq', true)
           RETURNING *`,
          [name]
        );
        await client.query("COMMIT");
        return res.status(201).json({ success: true, skill: inserted.rows[0] });
      } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") {
          const existing = await query(
            "SELECT * FROM skills WHERE LOWER(name) = LOWER($1) ORDER BY id LIMIT 1",
            [name]
          );
          if (existing.rows.length) {
            return res.status(200).json({ success: true, skill: existing.rows[0], duplicate: true });
          }
        }
        throw error;
      } finally {
        client.release();
      }
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({
      success: false,
      error: "Method not allowed",
    });
  } catch (error) {
    console.error("Skills API error:", error);

    return res.status(500).json({
      success: false,
      error: "Failed to load skills",
    });
  }
}
