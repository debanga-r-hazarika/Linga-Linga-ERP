import { describe, expect, it } from "vitest";
import { bulkIdentitySources } from "@great/shared";
import {
  IdentitySourceRegistry,
  type IdentitySourceAdapter,
} from "./bulk-source-adapter.js";

describe("future identity source integration contract", () => {
  it("keeps future sources unavailable until an adapter is registered explicitly", () => {
    const registry = new IdentitySourceRegistry();
    for (const source of ["admissions-crm", "asr-portal"] as const) {
      expect(
        bulkIdentitySources.find(({ id }) => id === source)?.available,
      ).toBe(false);
      expect(registry.get(source)).toBeUndefined();
    }
  });

  it("prevents duplicate adapter registration for a stable source identifier", () => {
    const adapter: IdentitySourceAdapter = {
      source: "admissions-crm",
      async discover() {
        return { available: true, categories: ["student"], fields: [] };
      },
      async search() {
        return { records: [] };
      },
      async check(_context, reference) {
        return {
          record: {
            ...reference,
            category: "student",
            eligibility: "stale",
            attributes: {},
          },
          idempotencyKey: reference.source + "/" + reference.recordId,
          auditReference: reference.recordId,
        };
      },
      async reconcile() {},
    };
    const registry = new IdentitySourceRegistry();
    registry.register(adapter);
    expect(registry.get("admissions-crm")).toBe(adapter);
    expect(() => registry.register(adapter)).toThrow(/already registered/);
  });
});
