import { expect, test } from "bun:test";
import { givenName } from "../web/screens/NoAccess";

test("thanks greeting — English uses the first word, Vietnamese the last", () => {
  expect(givenName("  Linh Tran ", "en")).toBe("Linh");
  expect(givenName("Trần Thị Lan", "vi")).toBe("Lan");
  expect(givenName("Nam", "vi")).toBe("Nam");
});
