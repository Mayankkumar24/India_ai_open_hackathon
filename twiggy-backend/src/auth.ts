import {
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { z } from "zod";
import { tx } from "./db.js";
import { normalize, profileSchema, requireThat } from "./catalog.js";
const credentials = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  password: z.string().min(10).max(128),
});
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (e, b) => (e ? reject(e) : resolve(b)),
    ),
  );
}
function hash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export async function account(
  mode: "login" | "signup" | "eval",
  body: unknown,
) {
  let owner = randomUUID() as string;
  let email: string | null = null,
    stored: string | null = null;
  if (mode !== "eval") {
    const creds = credentials.parse(body);
    email = creds.email;
    if (mode === "signup") {
      const salt = randomBytes(16).toString("hex");
      stored =
        salt + "." + (await derive(creds.password, salt)).toString("hex");
    } else {
      const [user] = await tx((q) =>
        q("SELECT id,password_hash FROM users WHERE email=$1", [email]),
      );
      const [salt, key] = (
        user?.password_hash ?? "dummy." + "00".repeat(64)
      ).split(".");
      const actual = await derive(creds.password, salt);
      requireThat(
        timingSafeEqual(actual, Buffer.from(key, "hex")) && user,
        "INVALID_CREDENTIALS",
        401,
      );
      owner = user.id;
    }
  }
  const token = randomBytes(32).toString("base64url");
  return tx(async (q) => {
    if (mode !== "login") {
      const profile = normalize(
        profileSchema.parse(
          mode === "signup"
            ? z.object({ profile: profileSchema }).parse(body).profile
            : body,
        ),
      );
      const rows = await q(
        "INSERT INTO users(id,email,password_hash,profile) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id",
        [owner, email, stored, JSON.stringify(profile)],
      );
      requireThat(rows.length, "EMAIL_IN_USE");
    }
    await q("INSERT INTO sessions(digest,owner) VALUES($1,$2)", [
      hash(token),
      owner,
    ]);
    return { token };
  });
}
export async function authenticate(header?: string) {
  const match = header?.match(/^Bearer ([\w-]{43})$/i);
  requireThat(match, "TOKEN_REQUIRED", 401);
  const digest = hash(match[1]);
  const [session] = await tx((q) =>
    q("SELECT owner FROM sessions WHERE digest=$1 AND expires>now()", [digest]),
  );
  requireThat(session, "TOKEN_INVALID", 401);
  return { owner: session.owner as string, digest };
}
