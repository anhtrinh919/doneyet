import { generateKeyPairSync, randomBytes } from "node:crypto";

import { createFamily, DEFAULT_FAMILY_NAME, dbPath, getFamily, openDb } from "./db";
import { cleanName } from "./names";
import { familyLink } from "./shared/constants";
import { now, serverTimeZone } from "./time";

function createKeys(): {
  familyKey: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
} {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privateJwk = privateKey.export({ format: "jwk" });

  if (
    typeof privateJwk.x !== "string"
    || typeof privateJwk.y !== "string"
    || typeof privateJwk.d !== "string"
  ) {
    throw new Error("Node crypto did not export the P-256 key material");
  }

  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(privateJwk.x, "base64url"),
    Buffer.from(privateJwk.y, "base64url"),
  ]);

  return {
    familyKey: randomBytes(32).toString("base64url"),
    vapidPublicKey: publicKey.toString("base64url"),
    vapidPrivateKey: privateJwk.d,
  };
}

export function runSetup(dataDir: string, familyName = ""): { link: string; created: boolean } {
  // Same 40-character rule as a family started in the app.
  const name = cleanName(familyName) || DEFAULT_FAMILY_NAME;
  if ([...name].length > 40) throw new Error("Keep the family name to 40 characters.");
  const db = openDb(dataDir);

  try {
    const existing = getFamily(db, 1);
    if (existing) {
      return { link: familyLink(existing.familyKey), created: false };
    }

    const keys = createKeys();
    // shortcut: zone fixed at start, add a settings choice if families move.
    createFamily(db, { ...keys, createdAt: now(), name, timeZone: serverTimeZone() });
    const inserted = db.query<{ changes: number }, []>(
      "SELECT changes() AS changes",
    ).get()!.changes === 1;
    const family = getFamily(db, 1);
    if (!family) throw new Error("Family setup did not create a family row");
    return { link: familyLink(family.familyKey), created: inserted };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const dataDir = process.env.TOGGLE_DATA_DIR || "./data";
  try {
    // The name comes from the command line, or from a person at a terminal; scripts get the default.
    const typed = process.argv[2] ?? (process.stdin.isTTY ? prompt(`Family name (Enter for "${DEFAULT_FAMILY_NAME}"):`) : null);
    console.log(runSetup(dataDir, typed ?? "").link);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${dataDir} (${dbPath(dataDir)}): ${message}`);
    process.exitCode = 1;
  }
}
