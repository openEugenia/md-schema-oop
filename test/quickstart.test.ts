import { describe, expect, it } from "vitest";
import { quickstart } from "../examples/quickstart.ts";

describe("README quick start", () => {
  it("runs", async () => {
    await expect(quickstart()).resolves.toBe(
      "@misc{hybrid2026,\n  title = {Neuro-symbolic hybridization},\n  year = {2026}\n}",
    );
  });
});
