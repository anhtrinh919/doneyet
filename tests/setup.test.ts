import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";

import { getFamily, openDb } from "../src/db";
import { runSetup as runSetupInProcess } from "../src/setup";

const temporaryDirectories: string[] = [];

function temporaryDirectory(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function runSetup(dataDir: string, ...args: string[]) {
  return Bun.spawnSync({
    cmd: ["bun", "src/setup.ts", ...args],
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, TOGGLE_DATA_DIR: dataDir },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function startSetup(dataDir: string) {
  return Bun.spawn({
    cmd: ["bun", "src/setup.ts"],
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, TOGGLE_DATA_DIR: dataDir },
    stdout: "pipe",
    stderr: "pipe",
  });
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop()!;
    try {
      chmodSync(directory, 0o700);
    } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("setup command", () => {
  test("the first family takes the server's own zone, from TZ", () => {
    const dataDir = temporaryDirectory("toggle-setup-zone-");
    const result = Bun.spawnSync({
      cmd: ["bun", "src/setup.ts"],
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, TOGGLE_DATA_DIR: dataDir, TZ: "America/New_York" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const db = openDb(dataDir);
    try {
      expect(getFamily(db, 1)?.timeZone).toBe("America/New_York");
    } finally {
      db.close();
    }
  });

  test("prints the link on the address TOGGLE_PUBLIC_URL names, without a doubled slash", () => {
    const dataDir = temporaryDirectory("toggle-setup-url-");
    const result = Bun.spawnSync({
      cmd: ["bun", "src/setup.ts"],
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, TOGGLE_DATA_DIR: dataDir, TOGGLE_PUBLIC_URL: "https://toggle.example.com/" },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toMatch(/^https:\/\/toggle\.example\.com\/join\/[A-Za-z0-9_-]{43}\n$/);
  });

  test("reports whether this setup call created the family", () => {
    const dataDir = temporaryDirectory("toggle-setup-created-");

    const first = runSetupInProcess(dataDir);
    const second = runSetupInProcess(dataDir);

    expect(first.created).toBe(true);
    expect(second).toEqual({ link: first.link, created: false });
  });

  test("creates usable keys once and prints the same link on the second run", async () => {
    const dataDir = temporaryDirectory("toggle-setup-");
    const first = runSetup(dataDir);

    expect(first.exitCode).toBe(0);
    const firstOutput = first.stdout.toString();
    expect(firstOutput).toMatch(/^https:\/\/doneyet\.me\/join\/[A-Za-z0-9_-]{43}\n$/);
    expect(first.stderr.toString()).toBe("");

    const database = new Database(join(dataDir, "toggle.sqlite"));
    const before = database.query<{
      id: number;
      familyKey: string;
      vapidPublicKey: string;
      vapidPrivateKey: string;
      createdAt: number;
    }, []>("SELECT * FROM family").get()!;
    database.close();

    const second = runSetup(dataDir);
    expect(second.exitCode).toBe(0);
    expect(second.stdout.toString()).toBe(firstOutput);

    const reopened = new Database(join(dataDir, "toggle.sqlite"));
    const after = reopened.query("SELECT * FROM family").get();
    reopened.close();

    expect(after).toEqual(before);
    expect(Buffer.from(before.familyKey, "base64url")).toHaveLength(32);
    const publicKey = Buffer.from(before.vapidPublicKey, "base64url");
    expect(publicKey).toHaveLength(65);
    expect(publicKey[0]).toBe(0x04);
    expect(Buffer.from(before.vapidPrivateKey, "base64url")).toHaveLength(32);

    const x = publicKey.subarray(1, 33).toString("base64url");
    const y = publicKey.subarray(33, 65).toString("base64url");
    const importedPublicKey = await crypto.subtle.importKey(
      "raw",
      publicKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const importedPrivateKey = await crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x,
        y,
        d: before.vapidPrivateKey,
        ext: true,
        key_ops: ["sign"],
      },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const message = new TextEncoder().encode("toggle setup key check");
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      importedPrivateKey,
      message,
    );

    expect(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      importedPublicKey,
      signature,
      message,
    )).toBe(true);
  });

  test("reports the data folder, database path, and system error", () => {
    const parent = temporaryDirectory("toggle-invalid-data-dir-");
    const dataDir = join(parent, "not-a-directory");
    writeFileSync(dataDir, "blocking file");

    const result = runSetup(dataDir);
    const errorOutput = result.stderr.toString();

    expect(result.exitCode).toBe(1);
    expect(errorOutput).toContain(dataDir);
    expect(errorOutput).toContain(join(dataDir, "toggle.sqlite"));
    expect(errorOutput).toMatch(/EEXIST|ENOTDIR/);
  });

  test("concurrent setup runs all print the stored family link", async () => {
    const dataDir = temporaryDirectory("toggle-concurrent-setup-");
    const processes = Array.from({ length: 8 }, () => startSetup(dataDir));
    const results = await Promise.all(processes.map(async (process) => {
      const [exitCode, stdout, stderr] = await Promise.all([
        process.exited,
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    }));

    expect(results.every(({ exitCode }) => exitCode === 0)).toBe(true);
    expect(results.every(({ stderr }) => stderr === "")).toBe(true);
    expect(new Set(results.map(({ stdout }) => stdout)).size).toBe(1);
    expect(results[0]!.stdout).toMatch(
      /^https:\/\/doneyet\.me\/join\/[A-Za-z0-9_-]{43}\n$/,
    );
  });

  test.skipIf(process.getuid?.() === 0)("reports the data path when it cannot create the database", () => {
    const parent = temporaryDirectory("toggle-readonly-");
    const dataDir = join(parent, "blocked");
    chmodSync(parent, 0o500);

    const result = runSetup(dataDir);

    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(dataDir);
  });

  test("names the first family from the argument", () => {
    const dataDir = temporaryDirectory("toggle-setup-name-");
    const result = runSetup(dataDir, "The Smiths");
    expect(result.exitCode).toBe(0);

    const database = new Database(join(dataDir, "toggle.sqlite"));
    expect(database.query("SELECT name FROM family").all()).toEqual([{ name: "The Smiths" }]);
    database.close();
  });

  test("with no name and no terminal, the family is called My family", () => {
    const dataDir = temporaryDirectory("toggle-setup-default-name-");
    // Bun.spawnSync gives the child no terminal, like a script or a Docker build.
    expect(runSetup(dataDir).exitCode).toBe(0);

    const database = new Database(join(dataDir, "toggle.sqlite"));
    expect(database.query("SELECT name FROM family").all()).toEqual([{ name: "My family" }]);
    database.close();
  });

  test("a name longer than 40 characters stops setup before it writes anything", () => {
    const dataDir = temporaryDirectory("toggle-setup-long-name-");
    const result = runSetup(dataDir, "x".repeat(41));
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("40");
    expect(existsSync(join(dataDir, "toggle.sqlite"))).toBe(false);
  });

  test("running setup again with another name keeps the stored family and its link", () => {
    const dataDir = temporaryDirectory("toggle-setup-rename-");
    const first = runSetup(dataDir, "The Smiths");
    const second = runSetup(dataDir, "Someone Else");

    expect(second.stdout.toString()).toBe(first.stdout.toString());
    const database = new Database(join(dataDir, "toggle.sqlite"));
    expect(database.query("SELECT name FROM family").all()).toEqual([{ name: "The Smiths" }]);
    database.close();
  });

  test("a fresh install holds no chores: no dog chore, no sample", () => {
    const dataDir = temporaryDirectory("toggle-setup-no-chores-");
    runSetupInProcess(dataDir, "The Smiths");

    const db = openDb(dataDir);
    try {
      expect(getFamily(db, 1)!.name).toBe("The Smiths");
      expect(db.query("SELECT count(*) AS n FROM chore").get()).toEqual({ n: 0 });
      expect(db.query("SELECT count(*) AS n FROM slot").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
