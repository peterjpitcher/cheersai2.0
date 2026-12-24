import { requireFeatureContext } from "@/lib/auth/features";
import { assertOwner } from "@/lib/auth/roles";
import { requireAuthContext } from "@/lib/auth/server";
import { createServiceSupabaseClient } from "@/lib/supabase/service";
import { isSchemaMissingError } from "@/lib/supabase/errors";
import {
  checkManagementBaseUrl,
  DEFAULT_MANAGEMENT_APP_BASE_URL,
  MANAGEMENT_BASE_URL_NOT_ALLOWED_MESSAGE,
} from "./base-url";
import {
  hasStoredKey,
  ManagementKeyDecryptError,
  readStoredConnection,
  STORED_KEY_COLUMNS,
  writeStoredConnection,
} from "./stored-key";

export { DEFAULT_MANAGEMENT_APP_BASE_URL };

/** A refusal whose message is written for the person filling in the form. */
export class ManagementConnectionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagementConnectionInputError";
  }
}

export const MANAGEMENT_CONNECTION_SCHEMA_MISSING_MESSAGE =
  "Management app connection is unavailable because the database schema is missing. Run the latest Supabase migrations, then configure the connection in Settings.";

export interface ManagementConnectionSummary {
  baseUrl: string;
  enabled: boolean;
  configured: boolean;
  hasApiKey: boolean;
  lastTestedAt?: string;
  lastTestStatus?: "ok" | "error";
  lastTestMessage?: string;
}

export interface ManagementConnectionConfig {
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
}

interface ManagementConnectionRow {
  account_id: string;
  base_url: string;
  api_key: string | null;
  api_key_encrypted: string | null;
  enabled: boolean;
  last_tested_at: string | null;
  last_test_status: "ok" | "error" | null;
  last_test_message: string | null;
}

const SUMMARY_COLUMNS = `account_id, base_url, ${STORED_KEY_COLUMNS}, enabled, last_tested_at, last_test_status, last_test_message`;

interface SaveConnectionInput {
  baseUrl: string;
  apiKey?: string;
  enabled: boolean;
}

interface UpdateConnectionTestResultInput {
  status: "ok" | "error";
  message: string;
}

export async function getManagementConnectionSummary(): Promise<ManagementConnectionSummary> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  const { data, error } = await supabase
    .from("management_app_connections")
    .select(SUMMARY_COLUMNS)
    .eq("account_id", accountId)
    .maybeSingle<ManagementConnectionRow>();

  // The settings form saves what this returns, so a failed read is never an empty connection.
  if (error) {
    throw error;
  }

  return toSummary(data ?? null);
}

export async function getManagementConnectionConfig(): Promise<ManagementConnectionConfig> {
  const { accountId } = await requireFeatureContext("managementImport");
  const supabase = createServiceSupabaseClient();

  const { data, error } = await readStoredConnection(supabase, accountId);

  if (error) {
    if (isSchemaMissingError(error)) {
      throw new Error(MANAGEMENT_CONNECTION_SCHEMA_MISSING_MESSAGE);
    }
    throw error;
  }

  if (!data?.apiKey) {
    throw new Error("Management app connection is not configured.");
  }

  if (!data.enabled) {
    throw new Error("Management app connection is disabled.");
  }

  return {
    baseUrl: data.baseUrl,
    apiKey: data.apiKey,
    enabled: data.enabled,
  } satisfies ManagementConnectionConfig;
}

export async function saveManagementConnection(input: SaveConnectionInput): Promise<ManagementConnectionSummary> {
  const ctx = await requireFeatureContext("managementImport");
  assertOwner(ctx);
  const { accountId } = ctx;
  const supabase = createServiceSupabaseClient();

  const { data: existing, error: existingError } = await supabase
    .from("management_app_connections")
    .select(SUMMARY_COLUMNS)
    .eq("account_id", accountId)
    .maybeSingle<ManagementConnectionRow>();

  if (existingError) {
    if (isSchemaMissingError(existingError)) {
      throw new Error(MANAGEMENT_CONNECTION_SCHEMA_MISSING_MESSAGE);
    }
    throw existingError;
  }

  const target = checkManagementBaseUrl(input.baseUrl);
  if (!target) {
    throw new ManagementConnectionInputError(MANAGEMENT_BASE_URL_NOT_ALLOWED_MESSAGE);
  }

  // A stored key belongs to the address it was entered for.
  const typedKey = input.apiKey?.trim();
  if (!typedKey && hasStoredKey(existing) && originOf(existing?.base_url ?? "") !== target.origin) {
    throw new ManagementConnectionInputError("The Base URL has changed, so type the API key again.");
  }
  // The stored key is only read when it is being kept, so a new one can always replace it.
  const nextApiKey = typedKey || (hasStoredKey(existing) ? await storedApiKey(supabase, accountId) : "");
  if (!nextApiKey) {
    throw new ManagementConnectionInputError("Provide an API key before saving the management app connection.");
  }

  const { data: saved, error: saveError } = await writeStoredConnection(supabase, {
    accountId,
    baseUrl: target.baseUrl,
    apiKey: nextApiKey,
    enabled: input.enabled,
  })
    .select(SUMMARY_COLUMNS)
    .single<ManagementConnectionRow>();

  if (saveError) {
    if (isSchemaMissingError(saveError)) {
      throw new Error(MANAGEMENT_CONNECTION_SCHEMA_MISSING_MESSAGE);
    }
    throw writeFailure(saveError);
  }

  return toSummary(saved);
}

export async function updateManagementConnectionTestResult(
  input: UpdateConnectionTestResultInput,
): Promise<ManagementConnectionSummary> {
  const ctx = await requireFeatureContext("managementImport");
  assertOwner(ctx);
  const { accountId } = ctx;
  const supabase = createServiceSupabaseClient();

  const nowIso = new Date().toISOString();
  const payload = {
    last_tested_at: nowIso,
    last_test_status: input.status,
    last_test_message: input.message,
    updated_at: nowIso,
  };

  const { data, error } = await supabase
    .from("management_app_connections")
    .update(payload)
    .eq("account_id", accountId)
    .select(SUMMARY_COLUMNS)
    .maybeSingle<ManagementConnectionRow>();

  if (error) {
    if (isSchemaMissingError(error)) {
      throw new Error(MANAGEMENT_CONNECTION_SCHEMA_MISSING_MESSAGE);
    }
    throw writeFailure(error);
  }

  if (!data) {
    throw new Error("Management app connection is not configured.");
  }

  return toSummary(data);
}

function toSummary(row: ManagementConnectionRow | null): ManagementConnectionSummary {
  const baseUrl = row?.base_url ?? DEFAULT_MANAGEMENT_APP_BASE_URL;
  const hasApiKey = hasStoredKey(row);

  return {
    baseUrl,
    enabled: row?.enabled ?? true,
    configured: Boolean(hasApiKey),
    hasApiKey,
    lastTestedAt: row?.last_tested_at ?? undefined,
    lastTestStatus: row?.last_test_status ?? undefined,
    lastTestMessage: row?.last_test_message ?? undefined,
  } satisfies ManagementConnectionSummary;
}

/** A failed write's own details can quote the whole row, key included, so only its code is kept. */
function writeFailure(error: { code?: string }): Error {
  return new Error(`The management app connection could not be saved (${error.code ?? "no code"}).`);
}

/** The key being kept through a save. The encrypted copy is written by the save itself. */
async function storedApiKey(supabase: ReturnType<typeof createServiceSupabaseClient>, accountId: string): Promise<string> {
  try {
    const { data, error } = await readStoredConnection(supabase, accountId, { backfill: false });
    if (error) throw error;
    return data?.apiKey ?? "";
  } catch (error) {
    if (error instanceof ManagementKeyDecryptError) throw new ManagementConnectionInputError(error.message);
    throw error;
  }
}

function originOf(value: string): string | null {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}
