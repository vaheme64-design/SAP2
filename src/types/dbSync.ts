export interface SyncEntityCounts {
  parts: number;
  contracts: number;
  coils: number;
  orders: number;
  manufacturingOrders: number;
  inventoryDocs: number;
  transactions: number;
  boms: number;
  routings: number;
}

export interface CloudSyncManifest {
  schemaVersion: 1;
  revision: number;
  contentHash: string;
  updatedAt: string;
  deviceLabel: string;
  counts: SyncEntityCounts;
}

export type GitSyncStatusCode =
  | 'IN_SYNC'
  | 'REMOTE_AHEAD'
  | 'LOCAL_AHEAD'
  | 'DIVERGED'
  | 'CLOUD_NOT_CONFIGURED'
  | 'CLOUD_UNREACHABLE'
  | 'CLOUD_EMPTY';

export interface CloudSyncCheckResult {
  state: GitSyncStatusCode;
  checkedAt: string;
  cached: boolean;
  autoCheckEnabled: boolean;
  checkIntervalSec: number;
  deviceLabel: string;
  cloudConfigured: boolean;
  cloudReachable: boolean;
  latencyMs?: number;
  localHash: string;
  localRevision: number;
  localUpdatedAt?: string;
  localCounts?: SyncEntityCounts;
  lastSyncedCloudHash?: string;
  lastSyncedCloudRevision?: number;
  lastSyncedCloudAt?: string;
  cloudManifest?: CloudSyncManifest | null;
  messageFa: string;
  error?: string;
}

export type DbSyncJobKind = 'PUSH' | 'PULL' | 'ACTIVE_SYNC';

export type DbSyncJobStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export type DbSyncStepStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'WARNING' | 'FAILED';

export interface DbSyncJobStep {
  key: string;
  title: string;
  status: DbSyncStepStatus;
  detail?: string;
  durationMs?: number;
  completedItems?: number;
  totalItems?: number;
}

export interface DbSyncJobLog {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  stage: string;
  message: string;
}

export interface DbSyncJobProgress {
  id: string;
  kind: DbSyncJobKind;
  status: DbSyncJobStatus;
  progressPercent: number;
  currentStepKey: string;
  currentStageLabel: string;
  currentDetail?: string;
  failedStage?: string;
  error?: string;
  warnings: string[];
  message?: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  elapsedMs: number;
  steps: DbSyncJobStep[];
  logs: DbSyncJobLog[];
  result?: any;
}

export interface BackgroundCloudSyncStatus {
  status: 'IDLE' | 'SCHEDULED' | 'SYNCING' | 'ERROR';
  localFirstPriority: boolean;
  backgroundCloudSyncEnabled: boolean;
  cloudConfigured: boolean;
  resolvedTarget: 'LOCAL' | 'CLOUD' | 'HYBRID_DISK';
  pendingChangesCount: number;
  lastQueuedAt?: string;
  lastSyncedAt?: string;
  lastSummary?: string;
  lastError?: string;
  lastTriggerPath?: string;
  retryCount: number;
}

