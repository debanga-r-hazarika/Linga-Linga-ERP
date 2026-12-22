import type {
  FutureIdentitySource,
  IdentityProvisioningResult,
  IdentitySourceRecord,
  IdentitySourceReference,
  IdentityCategory,
} from "@great/shared";
import type { DatabaseTransaction } from "@great/database";
import type { AdministrativeAuthority } from "./authority.js";

type SourceContext = {
  authority: AdministrativeAuthority;
  tx: DatabaseTransaction;
};

export interface IdentitySourceAdapter {
  readonly source: FutureIdentitySource;
  discover(context: SourceContext): Promise<{
    available: boolean;
    reason?: string;
    categories: readonly IdentityCategory[];
    fields: readonly { key: string; label: string; targetAttribute?: string }[];
  }>;
  search(
    context: SourceContext,
    query: {
      search?: string;
      category?: IdentityCategory;
      cursor?: string;
      pageSize: number;
      filters?: Readonly<Record<string, string>>;
    },
  ): Promise<{ records: IdentitySourceRecord[]; cursor?: string }>;
  check(
    context: SourceContext,
    reference: IdentitySourceReference,
  ): Promise<{
    record: IdentitySourceRecord;
    existingAccountId?: string;
    idempotencyKey: string;
    auditReference: string;
  }>;
  reconcile(
    context: SourceContext,
    result: IdentityProvisioningResult,
  ): Promise<void>;
}

export class IdentitySourceRegistry {
  private readonly adapters = new Map<
    FutureIdentitySource,
    IdentitySourceAdapter
  >();

  register(adapter: IdentitySourceAdapter) {
    if (this.adapters.has(adapter.source))
      throw new Error(
        "Identity source adapter already registered: " + adapter.source,
      );
    this.adapters.set(adapter.source, adapter);
  }

  get(source: FutureIdentitySource) {
    return this.adapters.get(source);
  }
}
