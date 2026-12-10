import { describe, expect, test } from "bun:test";
import { volumeProblem } from "../src/server";

describe("volume check at start", () => {
  test("off Railway, any data folder is fine", () => {
    expect(volumeProblem({}, "./data")).toBeNull();
  });

  test("on Railway, a data folder on the volume is fine", () => {
    const env = { RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_VOLUME_MOUNT_PATH: "/data" };
    expect(volumeProblem(env, "/data/live")).toBeNull();
    expect(volumeProblem(env, "/data")).toBeNull();
  });

  test("on Railway with no volume attached, it refuses", () => {
    expect(volumeProblem({ RAILWAY_ENVIRONMENT_NAME: "production" }, "/data/live")).toContain("no volume");
  });

  test("on Railway, a data folder off the volume is refused", () => {
    const env = { RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_VOLUME_MOUNT_PATH: "/data" };
    expect(volumeProblem(env, "/app/data")).toContain("not on the volume");
    expect(volumeProblem(env, "/database")).toContain("not on the volume");
  });
});
