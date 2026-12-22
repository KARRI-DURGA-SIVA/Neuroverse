import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomBytes } from "crypto";
import { getPool } from "../../../lib/db";
import { setAuthCookie } from "../../../lib/auth";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ message: "Method not allowed" });
  }
  if (!process.env.JWT_SECRET || !process.env.NEXT_PUBLIC_FIREBASE_API_KEY) {
    return res.status(500).json({ message: "Google authentication is not configured" });
  }

  try {
    const idToken = req.body?.idToken;
    if (typeof idToken !== "string" || !idToken) return res.status(400).json({ message: "Firebase ID token is required" });

    const verification = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(process.env.NEXT_PUBLIC_FIREBASE_API_KEY)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken }),
    });
    const verified = await verification.json().catch(() => ({}));
    const firebaseUser = verified.users?.[0];
    if (!verification.ok || !firebaseUser?.localId || !firebaseUser?.email || firebaseUser.emailVerified !== true) {
      return res.status(401).json({ message: "Google identity verification failed" });
    }

    const email = firebaseUser.email.trim().toLowerCase();
    const name = String(firebaseUser.displayName || email.split("@")[0]).trim().slice(0, 120);
    const photo = typeof firebaseUser.photoUrl === "string" ? firebaseUser.photoUrl : null;
    const client = await getPool().connect();
    let user;
    let isNewUser = false;
    try {
      await client.query("BEGIN");
      const existing = await client.query("SELECT id, name, email, profile_pic, credits FROM users WHERE LOWER(email) = $1 FOR UPDATE", [email]);
      user = existing.rows[0];
      if (user) {
        const updated = await client.query(
          `UPDATE users SET firebase_uid = $2, auth_provider = CASE WHEN auth_provider = 'password' THEN 'password,google' ELSE 'google' END,
                    profile_pic = COALESCE(profile_pic, $3), updated_at = now()
            WHERE id = $1 RETURNING id, name, email, profile_pic, credits`,
          [user.id, firebaseUser.localId, photo]
        );
        user = updated.rows[0];
      } else {
        const unusablePassword = await bcrypt.hash(randomBytes(32).toString("hex"), 12);
        const created = await client.query(
          `INSERT INTO users (name, email, password_hash, profile_pic, credits, firebase_uid, auth_provider)
           VALUES ($1,$2,$3,$4,50,$5,'google') RETURNING id, name, email, profile_pic, credits`,
          [name, email, unusablePassword, photo, firebaseUser.localId]
        );
        user = created.rows[0];
        isNewUser = true;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const token = jwt.sign({ userId: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
    setAuthCookie(res, token);
    return res.status(200).json({ message: "Google sign-in successful", user, isNewUser });
  } catch (error) {
    console.error("Google authentication error:", error.message);
    return res.status(500).json({ message: "Unable to complete Google sign-in" });
  }
}
