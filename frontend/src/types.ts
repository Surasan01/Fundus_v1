export type UploadMode = 'single' | 'pair' | 'folder';
export type FileStatus = 'queued' | 'uploading' | 'uploaded' | 'processing' | 'done' | 'failed';
export type JobStatus = 'uploaded' | 'processing' | 'done' | 'failed';

export interface LocalUploadFile {
  key: string;
  file: File;
  relativePath: string;
  side?: string;
  status: FileStatus;
  progress: number;
  error?: string;
  width?: number;
  height?: number;
}

export interface UploadedFileInfo {
  file_id: string;
  original_name: string;
  relative_path: string;
  side?: string | null;
  status: FileStatus;
  size_bytes: number;
  original_url: string;
  width?: number | null;
  height?: number | null;
}

export interface UploadResponse {
  job_id: string;
  mode: UploadMode;
  status: JobStatus;
  files: UploadedFileInfo[];
}

export interface PredictOptions {
  run_dr_if_ungradable: boolean;
  cam_enabled: boolean;
  batch_concurrency: number;
}

export interface GateHeadResult {
  probability_gradable: number;
  threshold_gradable: number;
  label: 'gradable' | 'ungradable';
}

export interface GateResult {
  overall: GateHeadResult;
  dr: GateHeadResult;
  dme: GateHeadResult;
  label: 'gradable' | 'ungradable';
}

export interface TypeHeadResult {
  probability: number;
  threshold: number;
  label: 'positive' | 'negative';
}

export interface TypeResult {
  DME: TypeHeadResult;
  ERM: TypeHeadResult;
  Drusen: TypeHeadResult;
  OtherDx: TypeHeadResult;
}

export interface DRResult {
  status: 'predicted' | 'skipped_by_gate' | 'failed';
  predicted_class?: number | null;
  predicted_label?: string | null;
  probabilities: Record<string, number>;
  referable?: boolean | null;
  threshold_note?: string | null;
  warning?: string | null;
}

export interface ImageArtifact {
  label: string;
  url: string;
  width?: number | null;
  height?: number | null;
}

export interface FilePrediction {
  file_id: string;
  original_name: string;
  side?: string | null;
  status: FileStatus;
  error?: string | null;
  original_url?: string | null;
  width?: number | null;
  height?: number | null;
  artifacts: Record<string, ImageArtifact>;
  gate?: GateResult | null;
  type?: TypeResult | null;
  dr?: DRResult | null;
}

export interface JobResponse {
  job_id: string;
  mode: UploadMode;
  status: JobStatus;
  progress: number;
  files: UploadedFileInfo[];
  predictions: FilePrediction[];
  options?: PredictOptions | null;
  error?: string | null;
  meta: Record<string, unknown>;
}

export interface HealthResponse {
  ok: boolean;
  device: string;
  models: Array<{ name: string; ok: boolean; loaded: boolean; files: Record<string, boolean> }>;
}
