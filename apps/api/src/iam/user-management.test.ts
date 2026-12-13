import { expect, test } from "vitest";
import { suggestUsername } from "./user-management.js";

test("username suggestions follow the existing canonical syntax", () => {
  expect(suggestUsername("  Ásha   Nair ", "staff")).toBe("asha.nair");
  expect(suggestUsername("विद्या", "student")).toBe("student");
  expect(suggestUsername("Amina  Smith-Jones", "faculty")).toBe(
    "amina.smith.jones",
  );
  expect(suggestUsername("abcdefghijklmnopqrstuvwxyz", "parent")).toHaveLength(
    24,
  );
});
