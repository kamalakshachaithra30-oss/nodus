import type {
  AiActionDraftRecord,
  AiMemoryItemRecord,
  AiPreferencesRecord,
  AiUsageSummary,
} from "@nodus/shared-types";

export interface AiUsageLogInput {
  requestId: string;
  userId: string;
  taskType: string;
  provider: string;
  model: string;
  isCloud: boolean;
  estimatedTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  injectionFlagged: boolean;
}

export interface AiStore {
  getPreferences(userId: string): Promise<AiPreferencesRecord>;
  updatePreferences(
    userId: string,
    patch: Partial<Omit<AiPreferencesRecord, "userId" | "updatedAt">>
  ): Promise<AiPreferencesRecord>;

  getUsageSummary(userId: string, dailyLimit: number): Promise<AiUsageSummary>;
  recordUsage(input: AiUsageLogInput): Promise<void>;

  listMemory(userId: string): Promise<AiMemoryItemRecord[]>;
  addMemory(userId: string, label: string, value: string): Promise<AiMemoryItemRecord>;
  deleteMemory(userId: string, id: string): Promise<boolean>;

  listDrafts(userId: string): Promise<AiActionDraftRecord[]>;
  updateDraftDecision(
    userId: string,
    draftId: string,
    decision: "approve" | "reject",
    editedPayload?: string
  ): Promise<AiActionDraftRecord>;

  recordFeedback(userId: string, requestId: string, rating: "helpful" | "unhelpful", note?: string): Promise<void>;
}
