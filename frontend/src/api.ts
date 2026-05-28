import type { HealthResponse, JobResponse, LocalUploadFile, PredictOptions, UploadMode, UploadResponse } from './types';

const DEFAULT_API_BASE = 'https://8000-dep-01ksn603yr0hbpte94dp9hk87c-d.cloudspaces.litng.ai';
export const API_BASE = String(import.meta.env.VITE_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (path.startsWith('http')) return path;
  return `${API_BASE}${path}`;
}

export function assetUrl(path?: string | null): string | undefined {
  if (!path) return undefined;
  if (path.startsWith('http')) return path;
  return apiUrl(path);
}

export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch(apiUrl('/api/health'), { signal });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export function uploadFiles(
  mode: UploadMode,
  files: LocalUploadFile[],
  onProgress: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<UploadResponse> {
  const form = new FormData();
  form.append('mode', mode);
  files.forEach((item) => {
    form.append('files', item.file, item.file.name);
    form.append('relative_paths', item.relativePath);
    form.append('sides', item.side || '');
  });

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl('/api/uploads'));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText));
      } else {
        reject(new Error(xhr.responseText || `Upload failed with ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    if (signal) {
      if (signal.aborted) {
        xhr.abort();
      } else {
        signal.addEventListener('abort', () => xhr.abort(), { once: true });
      }
    }
    xhr.send(form);
  });
}

export async function predictJob(jobId: string, options: PredictOptions): Promise<JobResponse> {
  const res = await fetch(apiUrl(`/api/jobs/${jobId}/predict`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function getJob(jobId: string): Promise<JobResponse> {
  const res = await fetch(apiUrl(`/api/jobs/${jobId}`));
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function listJobs(limit = 50): Promise<JobResponse[]> {
  const res = await fetch(apiUrl(`/api/jobs?limit=${encodeURIComponent(String(limit))}`));
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function deleteJob(jobId: string): Promise<void> {
  const res = await fetch(apiUrl(`/api/jobs/${jobId}`), { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(await res.text());
}
