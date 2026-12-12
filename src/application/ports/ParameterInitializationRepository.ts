import type {
  InitializationConfigSnapshot,
  PreviewInitializationSnapshotInput,
  SemanticInitializationSnapshotItem
} from "@/domain/parameters/initializationTypes";

/** Project creation is atomic via the admin client. This port only reads source previews. */
export interface ParameterInitializationRepository {
  previewSnapshot(input: PreviewInitializationSnapshotInput): Promise<SemanticInitializationSnapshotItem[]>;
  previewCompleteCopy?(input: PreviewInitializationSnapshotInput): Promise<{ items: SemanticInitializationSnapshotItem[]; configSnapshots: InitializationConfigSnapshot[] }>;
}
