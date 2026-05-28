import React from 'react';
import ReactDOM from 'react-dom/client';
import { Activity, AlertTriangle, CheckCircle2, CircleDot, Clock3, Download, Eye, FolderOpen, ImagePlus, Moon, Play, Settings2, Stethoscope, Sun, Trash2, UploadCloud, XCircle } from 'lucide-react';
import './styles.css';
import { assetUrl, deleteJob, getHealth, getJob, predictJob, uploadFiles } from './api';
import type { FilePrediction, HealthResponse, LocalUploadFile, PredictOptions, TypeResult, UploadMode, UploadResponse } from './types';
import { RetinaScene } from './RetinaScene';

const modeLabels: Record<UploadMode, string> = {
  single: 'Single image',
  pair: 'Left / Right pair',
  folder: 'Folder batch',
};

const HISTORY_KEY = 'retinal-ai-pilot-history-v1';

const TYPE_HEADS = ['DME', 'ERM', 'Drusen', 'OtherDx'] as const;


type DroppedUpload = { file: File; relativePath?: string; width?: number; height?: number };
type ImageModalState = { url: string; label: string; context?: string };
type ServerStatus = 'checking' | 'starting' | 'online' | 'offline';
type HistoryEntry = {
  id: string;
  createdAt: string;
  mode: UploadMode;
  fileCount: number;
  jobId?: string;
  predictions: FilePrediction[];
  summary: { ungradable: number; referable: number; typePositive: number; failed: number };
};

type FileSystemEntryLike = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (file: File) => void, error?: (err: DOMException) => void) => void;
  createReader?: () => { readEntries: (success: (entries: FileSystemEntryLike[]) => void, error?: (err: DOMException) => void) => void };
};

function isImageFile(file: File) {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|tiff?)$/i.test(file.name);
}


function readImageSize(file: File): Promise<{ width?: number; height?: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const size = { width: img.naturalWidth || undefined, height: img.naturalHeight || undefined };
      URL.revokeObjectURL(url);
      resolve(size);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({});
    };
    img.src = url;
  });
}

function jobIdFromUrl(url?: string | null): string | undefined {
  const match = url?.match(/\/api\/(?:files\/|r2\/sessions\/)([^/?#]+)/);
  return match?.[1];
}

function jobIdFromEntry(entry: HistoryEntry): string | undefined {
  return entry.jobId || jobIdFromUrl(entry.predictions[0]?.original_url);
}

async function readFileEntry(entry: FileSystemEntryLike, prefix = ''): Promise<DroppedUpload[]> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file?.(resolve, reject));
    return isImageFile(file) ? [{ file, relativePath: `${prefix}${file.name}` }] : [];
  }
  if (!entry.isDirectory || !entry.createReader) return [];
  const reader = entry.createReader();
  const children: FileSystemEntryLike[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    children.push(...batch);
  }
  const nested = await Promise.all(children.map((child) => readFileEntry(child, `${prefix}${entry.name}/`)));
  return nested.flat();
}

async function collectDroppedUploads(dataTransfer: DataTransfer): Promise<DroppedUpload[]> {
  const itemEntries = Array.from(dataTransfer.items || [])
    .map((item): FileSystemEntryLike | null => {
      const withEntry = item as DataTransferItem & { webkitGetAsEntry?: () => unknown };
      const entry = withEntry.webkitGetAsEntry?.();
      return entry ? entry as FileSystemEntryLike : null;
    })
    .filter((entry): entry is FileSystemEntryLike => entry !== null);
  if (itemEntries.length) {
    const nested = await Promise.all(itemEntries.map((entry) => readFileEntry(entry)));
    return nested.flat();
  }
  return Array.from(dataTransfer.files).filter(isImageFile).map((file) => ({ file, relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));
}

function readHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) as HistoryEntry[] : [];
  } catch {
    return [];
  }
}

function makeHistoryEntry(jobId: string, mode: UploadMode, predictions: FilePrediction[]): HistoryEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    createdAt: new Date().toISOString(),
    mode,
    jobId,
    fileCount: predictions.length,
    predictions,
    summary: {
      ungradable: predictions.filter((p) => p.gate?.label === 'ungradable').length,
      referable: predictions.filter((p) => p.dr?.referable).length,
      typePositive: predictions.filter((p) => typePositiveCount(p.type) > 0).length,
      failed: predictions.filter((p) => p.status === 'failed').length,
    },
  };
}

function pct(value: number | undefined | null, digits = 1) {
  if (value === undefined || value === null || Number.isNaN(value)) return '-';
  return `${(value * 100).toFixed(digits)}%`;
}

function fileKey(file: File, index: number) {
  return `${file.name}-${file.size}-${file.lastModified}-${index}`;
}

function typePositiveCount(type?: TypeResult | null) {
  if (!type) return 0;
  return Object.values(type).filter((x) => x.label === 'positive').length;
}


function xmlEscape(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeUint16(target: number[], value: number) {
  target.push(value & 0xff, (value >>> 8) & 0xff);
}

function writeUint32(target: number[], value: number) {
  target.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function createZip(files: { name: string; content: string }[]): Blob {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const central: number[] = [];
  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const contentBytes = encoder.encode(file.content);
    const offset = bytes.length;
    const crc = crc32(contentBytes);

    writeUint32(bytes, 0x04034b50);
    writeUint16(bytes, 20);
    writeUint16(bytes, 0x0800);
    writeUint16(bytes, 0);
    writeUint16(bytes, 0);
    writeUint16(bytes, 0);
    writeUint32(bytes, crc);
    writeUint32(bytes, contentBytes.length);
    writeUint32(bytes, contentBytes.length);
    writeUint16(bytes, nameBytes.length);
    writeUint16(bytes, 0);
    bytes.push(...nameBytes, ...contentBytes);

    writeUint32(central, 0x02014b50);
    writeUint16(central, 20);
    writeUint16(central, 20);
    writeUint16(central, 0x0800);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint32(central, crc);
    writeUint32(central, contentBytes.length);
    writeUint32(central, contentBytes.length);
    writeUint16(central, nameBytes.length);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint16(central, 0);
    writeUint32(central, 0);
    writeUint32(central, offset);
    central.push(...nameBytes);
  }

  const centralOffset = bytes.length;
  bytes.push(...central);
  writeUint32(bytes, 0x06054b50);
  writeUint16(bytes, 0);
  writeUint16(bytes, 0);
  writeUint16(bytes, files.length);
  writeUint16(bytes, files.length);
  writeUint32(bytes, central.length);
  writeUint32(bytes, centralOffset);
  writeUint16(bytes, 0);
  return new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function columnName(index: number): string {
  let name = '';
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function makeWorksheetXml(rows: unknown[][]): string {
  const body = rows.map((row, rowIndex) => {
    const r = rowIndex + 1;
    const cells = row.map((value, colIndex) => {
      const ref = `${columnName(colIndex)}${r}`;
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(value)}</t></is></c>`;
    }).join('');
    return `<row r="${r}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${rows[0].map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="22" customWidth="1"/>`).join('')}</cols>
  <sheetData>${body}</sheetData>
  <autoFilter ref="A1:${columnName((rows[0]?.length || 1) - 1)}${rows.length}"/>
</worksheet>`;
}

function createWorkbookBlob(rows: unknown[][]): Blob {
  const sheetXml = makeWorksheetXml(rows);
  return createZip([
    { name: '[Content_Types].xml', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>` },
    { name: '_rels/.rels', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>` },
    { name: 'xl/workbook.xml', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Predictions" sheetId="1" r:id="rId1"/></sheets>
</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
}

function exportPredictionsExcel(predictions: FilePrediction[]) {
  const heads = ['DME', 'ERM', 'Drusen', 'OtherDx'] as const;
  const columns = [
    'image_file',
    'side',
    'status',
    'gate_label',
    'dr_label',
    'dr_referable',
    'type_findings',
    ...heads.map((h) => `${h}_label`),
    'error',
  ];
  const rows = predictions.map((p) => {
    const positiveFindings = heads.filter((h) => p.type?.[h]?.label === 'positive').join('; ');
    const values: Record<string, unknown> = {
      image_file: p.original_name,
      side: p.side || '',
      status: p.status,
      gate_label: p.gate?.label,
      dr_label: p.dr?.status === 'skipped_by_gate' ? 'skipped_by_gate' : p.dr?.predicted_label,
      dr_referable: p.dr?.status === 'predicted' ? (p.dr?.referable ? 'referable' : 'non_referable') : '',
      type_findings: positiveFindings || 'No positive finding',
      error: p.error,
    };
    heads.forEach((h) => {
      values[`${h}_label`] = p.type?.[h]?.label;
    });
    return columns.map((c) => values[c] ?? '');
  });
  const blob = createWorkbookBlob([columns, ...rows]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `retinal_ai_results_${new Date().toISOString().replace(/[:.]/g, '-')}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function App() {
  const [mode, setMode] = React.useState<UploadMode>('single');
  const [files, setFiles] = React.useState<LocalUploadFile[]>([]);
  const [upload, setUpload] = React.useState<UploadResponse | null>(null);
  const [result, setResult] = React.useState<FilePrediction[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState('all');
  const [dark, setDark] = React.useState(false);
  const [health, setHealth] = React.useState<HealthResponse | null>(null);
  const [serverStatus, setServerStatus] = React.useState<ServerStatus>('checking');
  const [imageModal, setImageModal] = React.useState<ImageModalState | null>(null);
  const [history, setHistory] = React.useState<HistoryEntry[]>([]);
  const [selectedHistoryIds, setSelectedHistoryIds] = React.useState<Set<string>>(() => new Set());
  const [historyReady, setHistoryReady] = React.useState(false);
  const [settings, setSettings] = React.useState<PredictOptions>({
    run_dr_if_ungradable: false,
    cam_enabled: true,
    batch_concurrency: 16,
  });
  const uploadAbortRef = React.useRef<AbortController | null>(null);
  const activeUploadJobRef = React.useRef<string | null>(null);
  const historyLoadedRef = React.useRef(false);

  React.useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  React.useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const checkServer = async () => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 9000);
      setServerStatus((prev) => prev === 'online' ? 'checking' : 'starting');
      try {
        const response = await getHealth(controller.signal);
        if (cancelled) return;
        setHealth(response);
        setServerStatus(response.ok ? 'online' : 'offline');
      } catch {
        if (cancelled) return;
        setHealth(null);
        setServerStatus('offline');
      } finally {
        window.clearTimeout(timeout);
        if (!cancelled) timer = window.setTimeout(checkServer, 15000);
      }
    };

    void checkServer();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  React.useEffect(() => {
    if (serverStatus !== 'online' || historyLoadedRef.current) return;
    historyLoadedRef.current = true;
    let cancelled = false;

    const syncHistory = async () => {
      const cached = readHistory();
      if (!cached.length) {
        setHistory([]);
        setHistoryReady(true);
        return;
      }
      const settled = await Promise.allSettled(cached.map(async (entry) => {
        const jobId = jobIdFromEntry(entry);
        if (!jobId) return null;
        const job = await getJob(jobId);
        const predictions = job.predictions || [];
        if (!predictions.length) return null;
        return {
          ...entry,
          jobId: job.job_id,
          mode: job.mode,
          fileCount: predictions.length,
          predictions,
          summary: makeHistoryEntry(job.job_id, job.mode, predictions).summary,
        } as HistoryEntry;
      }));
      if (cancelled) return;
      const verified = settled
        .map((item) => item.status === 'fulfilled' ? item.value : null)
        .filter((entry): entry is HistoryEntry => entry !== null);
      setHistory(verified);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(verified));
      setHistoryReady(true);
    };

    void syncHistory();
    return () => {
      cancelled = true;
    };
  }, [serverStatus]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setImageModal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);


  React.useEffect(() => {
    const hasQueued = files.some((file) => file.status === 'queued');
    if (files.length > 0 && hasQueued && !busy) {
      void handleUpload();
    }
  }, [files, busy]);

  function resetForMode(next: UploadMode) {
    void cancelAllUploads();
    setMode(next);
  }

  async function addFiles(list: FileList | File[] | DroppedUpload[], side?: string) {
    const raw = Array.from(list as ArrayLike<File | DroppedUpload>);
    const selected = raw
      .map((item) => item instanceof File
        ? { file: item, relativePath: (item as File & { webkitRelativePath?: string }).webkitRelativePath || item.name }
        : item)
      .filter((item) => isImageFile(item.file));
    const mapped = await Promise.all(selected.map(async (item, index) => {
      const measured = item.width && item.height ? { width: item.width, height: item.height } : await readImageSize(item.file);
      return {
        key: fileKey(item.file, index + files.length),
        file: item.file,
        relativePath: item.relativePath || item.file.name,
        side,
        status: 'queued' as const,
        progress: 0,
        width: measured.width,
        height: measured.height,
      };
    }));
    if (!mapped.length) return;

    if (upload?.job_id || activeUploadJobRef.current || uploadAbortRef.current) {
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
      await deleteActiveUploadJob();
    }

    setFiles((prev) => {
      const existing = new Set(prev.map((file) => `${file.relativePath}|${file.file.size}|${file.file.lastModified}|${file.side || ''}`));
      const fresh = mapped.filter((file) => !existing.has(`${file.relativePath}|${file.file.size}|${file.file.lastModified}|${file.side || ''}`));
      if (!fresh.length) return prev;

      if (mode === 'pair' && side) {
        return [...prev.filter((file) => file.side !== side), fresh[0]];
      }
      if (mode === 'single') {
        if (prev.length > 0 || fresh.length > 1) setMode('folder');
        return [...prev, ...fresh];
      }
      return [...prev, ...fresh];
    });
    setUpload(null);
    setUploadProgress(0);
  }

  async function deleteActiveUploadJob() {
    const jobId = upload?.job_id || activeUploadJobRef.current;
    if (jobId) {
      try {
        await deleteJob(jobId);
      } catch {
        // Clearing local state should still work even if the server-side cleanup request fails.
      }
    }
    activeUploadJobRef.current = null;
  }

  async function cancelUploadFile(key: string) {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    await deleteActiveUploadJob();
    setUpload(null);
    setResult([]);
    setUploadProgress(0);
    setError(null);
    setFiles((prev) => prev
      .filter((file) => file.key !== key)
      .map((file) => ({ ...file, status: 'queued', progress: 0 })));
    setBusy(false);
  }

  async function cancelAllUploads() {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    await deleteActiveUploadJob();
    setFiles([]);
    setUpload(null);
    setResult([]);
    setUploadProgress(0);
    setError(null);
    setBusy(false);
  }

  async function handleUpload() {
    if (!files.length) return;
    const filesForUpload = files;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setBusy(true);
    setError(null);
    setResult([]);
    setFiles((prev) => prev.map((f) => ({ ...f, status: 'uploading', progress: 0 })));
    try {
      const response = await uploadFiles(mode, filesForUpload, (loaded, total) => {
        const progress = total > 0 ? loaded / total : 0;
        setUploadProgress(progress);
        setFiles((prev) => prev.map((f) => ({ ...f, progress, status: 'uploading' })));
      }, controller.signal);
      if (controller.signal.aborted) return;
      activeUploadJobRef.current = response.job_id;
      setUpload(response);
      setFiles((prev) => prev.map((f) => ({ ...f, status: 'uploaded', progress: 1 })));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : String(err));
      setFiles((prev) => prev.map((f) => ({ ...f, status: 'failed' })));
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setBusy(false);
    }
  }

  async function handlePredict() {
    if (!upload) return;
    setBusy(true);
    setError(null);
    setResult([]);
    try {
      const response = await predictJob(upload.job_id, settings);
      const predictions = response.predictions || [];
      setResult(predictions);
      const nextHistory = [makeHistoryEntry(response.job_id, response.mode, predictions), ...history].slice(0, 20);
      setHistory(nextHistory);
      setHistoryReady(true);
      historyLoadedRef.current = true;
      localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function clearHistoryEntries(ids: string[]) {
    if (!ids.length) return;
    const entries = history.filter((entry) => ids.includes(entry.id));
    await Promise.allSettled(entries.map((entry) => {
      const jobId = jobIdFromEntry(entry);
      return jobId ? deleteJob(jobId) : Promise.resolve();
    }));
    const nextHistory = history.filter((entry) => !ids.includes(entry.id));
    setHistory(nextHistory);
    setSelectedHistoryIds(new Set());
    localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
    const activeJobIds = new Set(entries.map(jobIdFromEntry).filter(Boolean));
    if (result.length && activeJobIds.has(jobIdFromUrl(result[0]?.original_url))) setResult([]);
  }

  const uploadedComplete = !!upload && files.length > 0 && files.every((f) => f.status === 'uploaded');
  const filtered = result.filter((item) => {
    if (filter === 'ungradable') return item.gate?.label === 'ungradable';
    if (filter === 'referable') return item.dr?.referable === true;
    if (filter === 'type_positive') return typePositiveCount(item.type) > 0;
    if (filter === 'failed') return item.status === 'failed';
    return true;
  });

  return (
    <main className={`shell ${busy ? 'is-busy' : ''}`}>
      <header className="topbar">
        <div>
          <p className="eyebrow">Doctor-assist pilot</p>
          <h1>Retinal AI Workbench</h1>
        </div>
        <div className="top-actions">
          <HealthPill health={health} status={serverStatus} />
          <button className="icon-button" onClick={() => setDark((v) => !v)} title="Toggle dark mode">
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </div>
      </header>

      <section className="clinical-banner">
        <div className="banner-copy">
          <div className="hero-kicker"><Stethoscope size={16} /> Clinical retinal review</div>
          <h2>Fundus AI console</h2>
          <p>Gate, DR grading, and retinal findings are reviewed as separate model outputs for doctor-assisted screening.</p>
        </div>
        <div className="banner-status">
          <div><strong>{serverStatus === 'online' ? 'Ready' : serverStatus === 'starting' || serverStatus === 'checking' ? 'Starting' : 'Offline'}</strong><span>server</span></div>
          <div><strong>{files.length}</strong><span>queued</span></div>
          <div><strong>{result.length}</strong><span>results</span></div>
        </div>
        <div className="banner-visual">
          <RetinaScene />
          <div className="scan-caption"><Activity size={15} /> live retinal field</div>
        </div>
      </section>

      <section className="workspace">
        <aside className="control-panel reveal-card">
          <div className="tabs segmented" role="tablist">
            {(Object.keys(modeLabels) as UploadMode[]).map((key) => (
              <button key={key} className={mode === key ? 'active' : ''} onClick={() => resetForMode(key)}>
                {key === 'folder' ? <FolderOpen size={16} /> : <ImagePlus size={16} />}
                {modeLabels[key]}
              </button>
            ))}
          </div>

          <UploadZone mode={mode} onFiles={addFiles} />

          <div className="queue">
            <div className="panel-title"><UploadCloud size={17} /> Upload queue</div>
            {files.length === 0 ? <p className="muted">No images selected.</p> : files.map((file) => <FileRow key={file.key} item={file} onCancel={() => void cancelUploadFile(file.key)} />)}
            {files.length > 0 && <ProgressBar value={uploadProgress} label={`${files.length} file${files.length > 1 ? 's' : ''}`} />}
            {files.length > 0 && <button className="ghost-button danger cancel-all-button" type="button" onClick={() => void cancelAllUploads()}><Trash2 size={14} /> Cancel all uploads</button>}
          </div>

          <div className="settings">
            <div className="panel-title"><Settings2 size={17} /> Settings</div>
            <label className="toggle-row">
              <input type="checkbox" checked={settings.run_dr_if_ungradable} onChange={(e) => setSettings({ ...settings, run_dr_if_ungradable: e.target.checked })} />
              Run DR even if ungradable
            </label>
            <label className="toggle-row">
              <input type="checkbox" checked={settings.cam_enabled} onChange={(e) => setSettings({ ...settings, cam_enabled: e.target.checked })} />
              Generate CAM overlays
            </label>
            <label className="field-row">
              Batch concurrency
              <input type="number" min="1" max="16" value={settings.batch_concurrency} onChange={(e) => setSettings({ ...settings, batch_concurrency: Number(e.target.value) || 1 })} />
            </label>
          </div>

          <div className="action-grid single-action">
            <button className="primary" disabled={!uploadedComplete || busy} onClick={handlePredict}><Play size={18} /> Predict</button>
          </div>
          <p className="auto-upload-note">Images upload automatically after selection or drop.</p>
          {error && <div className="error-box"><AlertTriangle size={16} /> {error}</div>}
          <HistoryPanel
            history={history}
            serverStatus={serverStatus}
            ready={historyReady}
            selectedIds={selectedHistoryIds}
            onToggle={(id) => setSelectedHistoryIds((prev) => {
              const next = new Set(prev);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })}
            onRestore={(entry) => {
              setResult(entry.predictions);
              setMode(entry.mode);
              setFilter('all');
            }}
            onClearSelected={() => clearHistoryEntries(Array.from(selectedHistoryIds))}
            onClearAll={() => clearHistoryEntries(history.map((entry) => entry.id))}
          />
        </aside>

        <section className="results-panel reveal-card delay-1">
          <ResultSummary predictions={result} busy={busy} />
          {result.length > 0 && (
            <div className="result-tools">
              <div className="filters">
                {['all', 'ungradable', 'referable', 'type_positive', 'failed'].map((key) => (
                  <button key={key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>{key.replace('_', ' ')}</button>
                ))}
              </div>
              <button className="download-button" type="button" onClick={() => exportPredictionsExcel(result)}><Download size={16} /> Download Excel</button>
            </div>
          )}
          <div className={mode === 'folder' ? 'result-grid compact' : 'result-grid'}>
            {filtered.map((prediction) => <PredictionCard key={prediction.file_id} item={prediction} onOpenImage={setImageModal} />)}
          </div>
          {!busy && result.length === 0 && <EmptyState />}
        </section>
      </section>
      {imageModal && <ImageModal image={imageModal} onClose={() => setImageModal(null)} />}
    </main>
  );
}

function HealthPill({ health, status }: { health: HealthResponse | null; status: ServerStatus }) {
  if (status === 'online' && health) {
    return <span className="health ok"><CheckCircle2 size={14} /> Server online · {health.device}</span>;
  }
  if (status === 'starting' || status === 'checking') {
    return <span className="health starting"><Activity size={14} /> Starting server</span>;
  }
  return <span className="health offline"><AlertTriangle size={14} /> Server offline</span>;
}

function UploadZone({ mode, onFiles }: { mode: UploadMode; onFiles: (files: FileList | File[] | DroppedUpload[], side?: string) => void | Promise<void> }) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const leftRef = React.useRef<HTMLInputElement | null>(null);
  const rightRef = React.useRef<HTMLInputElement | null>(null);
  const folderProps = mode === 'folder' ? { webkitdirectory: 'true', directory: 'true' } as Record<string, string> : {};

  if (mode === 'pair') {
    return (
      <div className="pair-upload">
        {['left', 'right'].map((side) => (
          <button key={side} className="drop-tile" onClick={() => (side === 'left' ? leftRef : rightRef).current?.click()}>
            <Eye size={22} /> {side === 'left' ? 'Left eye' : 'Right eye'}
            <input ref={side === 'left' ? leftRef : rightRef} type="file" accept="image/*" hidden onChange={(e) => { if (e.target.files) void onFiles(e.target.files, side); }} />
          </button>
        ))}
      </div>
    );
  }

  return (
    <button
      className="drop-zone"
      onClick={() => inputRef.current?.click()}
      onDrop={async (event) => {
        event.preventDefault();
        const dropped = await collectDroppedUploads(event.dataTransfer);
        void onFiles(dropped.length ? dropped : event.dataTransfer.files);
      }}
      onDragOver={(event) => event.preventDefault()}
    >
      <UploadCloud size={28} />
      <span>{mode === 'folder' ? 'Select or drop images or a folder' : 'Select, drag, or drop fundus images'}</span>
      <small>Single image, multiple images, and dropped folders are supported.</small>
      <input ref={inputRef} type="file" accept="image/*" multiple={mode === 'folder'} hidden {...folderProps} onChange={(e) => { if (e.target.files) void onFiles(e.target.files); }} />
    </button>
  );
}

function FileRow({ item, onCancel }: { item: LocalUploadFile; onCancel: () => void }) {
  return (
    <div className="file-row">
      <div><strong>{item.side ? `${item.side}: ` : ''}{item.relativePath}</strong><span>{(item.file.size / 1024 / 1024).toFixed(2)} MB{item.width && item.height ? ` · ${item.width}×${item.height}px` : ''}</span></div>
      <div className="file-row-actions">
        <StatusBadge status={item.status} />
        <button className="queue-cancel-button" type="button" onClick={onCancel} title="Cancel this upload"><XCircle size={15} /></button>
      </div>
    </div>
  );
}

function ProgressBar({ value, label }: { value: number; label: string }) {
  return <div className="progress-wrap"><div className="progress-meta"><span>{label}</span><span>{Math.round(value * 100)}%</span></div><div className="bar"><span style={{ width: `${Math.round(value * 100)}%` }} /></div></div>;
}

function StatusBadge({ status }: { status: string }) {
  const icon = status === 'failed' ? <XCircle size={13} /> : status === 'done' || status === 'uploaded' ? <CheckCircle2 size={13} /> : <Activity size={13} />;
  return <span className={`status ${status}`}>{icon}{status}</span>;
}

function ResultSummary({ predictions, busy }: { predictions: FilePrediction[]; busy: boolean }) {
  const done = predictions.filter((p) => p.status === 'done').length;
  const ungradable = predictions.filter((p) => p.gate?.label === 'ungradable').length;
  const referable = predictions.filter((p) => p.dr?.referable).length;
  const typePos = predictions.filter((p) => typePositiveCount(p.type) > 0).length;
  return (
    <div className="summary-grid">
      <MetricCard title="Processed" value={busy ? 'Running' : String(done)} tone="blue" />
      <MetricCard title="Ungradable" value={String(ungradable)} tone="amber" />
      <MetricCard title="DR ≥ 2" value={String(referable)} tone="green" />
      <MetricCard title="Type positive" value={String(typePos)} tone="purple" />
    </div>
  );
}

function MetricCard({ title, value, tone }: { title: string; value: string; tone: string }) {
  return <div className={`metric-card ${tone}`}><span>{title}</span><strong>{value}</strong></div>;
}

function PredictionCard({ item, onOpenImage }: { item: FilePrediction; onOpenImage: (image: ImageModalState) => void }) {
  return (
    <article className="prediction-card">
      <div className="prediction-head">
        <div><h2>{item.side ? `${item.side} · ` : ''}{item.original_name}</h2><div className="prediction-meta-line"><StatusBadge status={item.status} />{item.width && item.height && <span>{item.width}×{item.height}px</span>}</div></div>
        {item.error && <p className="error-text">{item.error}</p>}
      </div>
      <div className="cards-row">
        <GateBox gate={item.gate} />
        <DRBox dr={item.dr} />
        <TypeBox type={item.type} gate={item.gate} />
      </div>
      <ImageStrip item={item} onOpenImage={onOpenImage} />
    </article>
  );
}

function GateBox({ gate }: { gate?: FilePrediction['gate'] }) {
  if (!gate) return <div className="mini-card">Gate unavailable</div>;
  return <div className={`mini-card ${gate.label === 'gradable' ? 'pass' : 'warn'}`}><span>Gate</span><strong>{gate.label}</strong><small>overall {pct(gate.overall.probability_gradable)} · DR {pct(gate.dr.probability_gradable)} · DME {pct(gate.dme.probability_gradable)}</small></div>;
}

function DRBox({ dr }: { dr?: FilePrediction['dr'] }) {
  if (!dr) return <div className="mini-card">DR unavailable</div>;
  if (dr.status === 'skipped_by_gate') return <div className="mini-card muted-card"><span>DR</span><strong>Skipped</strong><small>gate predicted ungradable</small></div>;
  return <div className={`mini-card ${dr.referable ? 'alert' : 'pass'}`}><span>DR</span><strong>{dr.predicted_class} · {dr.predicted_label}</strong><small>{dr.referable ? 'referable' : 'non-referable'}{dr.warning ? ` · ${dr.warning}` : ''}</small></div>;
}

function TypeBox({ type, gate }: { type?: FilePrediction['type']; gate?: FilePrediction['gate'] }) {
  if (!type) return <div className="mini-card">Type unavailable</div>;
  const entries = Object.entries(type);
  const dmeUngradable = gate?.label === 'ungradable' || gate?.dme.label === 'ungradable';
  const positives = entries.filter(([name, v]) => v.label === 'positive' && !(name === 'DME' && dmeUngradable));
  const headline = [dmeUngradable ? 'DME ungrad' : null, ...positives.map(([name]) => name)].filter(Boolean).join(' + ');
  return (
    <div className="mini-card type-card">
      <span>Type</span>
      <strong>{headline || 'No positive finding'}</strong>
      <div className="disease-pills">
        {entries.map(([name, value]) => {
          const showDmeUngrad = name === 'DME' && dmeUngradable;
          return (
            <div key={name} className={`disease-pill ${showDmeUngrad ? 'ungrad' : value.label}`}>
              <b>{name}</b>
              <em>{showDmeUngrad ? 'ungrad' : pct(value.probability, 0)}</em>
              <small>{showDmeUngrad ? 'gate predicted ungradable' : `thr ${pct(value.threshold, 0)}`}</small>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ImageStrip({ item, onOpenImage }: { item: FilePrediction; onOpenImage: (image: ImageModalState) => void }) {
  const positiveTypeRows = TYPE_HEADS
    .map((head) => {
      const value = item.type?.[head as keyof TypeResult];
      if (!value || value.label !== 'positive') return null;
      const artifactKey = head.toLowerCase();
      return {
        key: `type-${artifactKey}`,
        title: `Type · ${head}`,
        meta: `${pct(value.probability, 0)} ≥ thr ${pct(value.threshold, 0)} · ${head}-specific saliency`,
        input: item.artifacts.type_preprocessed,
        cam: item.artifacts[`type_cam_${artifactKey}`],
        outline: item.artifacts[`type_cam_${artifactKey}_outline`],
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  const typeRows = positiveTypeRows.length
    ? positiveTypeRows
    : [{ key: 'type-none', title: 'Type model', meta: 'No disease head exceeded its threshold', input: item.artifacts.type_preprocessed, cam: undefined, outline: undefined }];

  const rows = [
    { key: 'gate', title: 'Gate model', meta: 'crop input + gradability saliency', input: item.artifacts.gate_preprocessed, cam: item.artifacts.gate_cam, outline: item.artifacts.gate_cam_outline },
    { key: 'dr', title: 'DR model', meta: item.dr?.status === 'skipped_by_gate' ? 'skipped by gate' : 'CLAHE input + DR saliency', input: item.artifacts.dr_preprocessed, cam: item.artifacts.dr_cam, outline: item.artifacts.dr_cam_outline },
    ...typeRows,
  ].filter((row) => row.input || row.cam || row.outline);
  return (
    <div className="model-image-review">
      {item.original_url && (
        <div className="original-review">
          <ImageFigure url={item.original_url} label="Original upload" context={item.original_name} width={item.width} height={item.height} onOpenImage={onOpenImage} />
        </div>
      )}
      <div className="model-rows">
        {rows.map((row) => (
          <section className={`model-row ${row.key.startsWith('type-') ? 'type-cam-row' : ''}`} key={row.key}>
            <div className="model-row-label">
              <strong>{row.title}</strong>
              <span>{row.meta}</span>
            </div>
            <div className="model-row-images">
              {row.input && <ImageFigure url={row.input.url} label="Model input" context={row.title} width={row.input.width} height={row.input.height} onOpenImage={onOpenImage} />}
              {row.cam && <ImageFigure url={row.cam.url} label="Overlay CAM" context={row.title} width={row.cam.width} height={row.cam.height} onOpenImage={onOpenImage} />}
              {row.outline && <ImageFigure url={row.outline.url} label="High CAM outline" context={row.title} width={row.outline.width} height={row.outline.height} onOpenImage={onOpenImage} />}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function ImageFigure({
  url,
  label,
  context,
  width,
  height,
  onOpenImage,
}: {
  url?: string | null;
  label: string;
  context?: string;
  width?: number | null;
  height?: number | null;
  onOpenImage: (image: ImageModalState) => void;
}) {
  const src = assetUrl(url);
  const dimensions = width && height ? `${width}×${height}px` : undefined;
  if (!src) return null;
  return (
    <figure>
      <button className="image-open-button" type="button" onClick={() => onOpenImage({ url: src, label, context })} title="Open image">
        <img src={src} alt={`${context ? `${context} ` : ''}${label}`} />
      </button>
      <figcaption><span>{label}</span>{dimensions && <small>{dimensions}</small>}</figcaption>
    </figure>
  );
}

function ImageModal({ image, onClose }: { image: ImageModalState; onClose: () => void }) {
  return (
    <div className="image-modal-backdrop" role="presentation" onClick={onClose}>
      <div className="image-modal" role="dialog" aria-modal="true" aria-label={image.label} onClick={(event) => event.stopPropagation()}>
        <div className="image-modal-head">
          <div>
            <strong>{image.label}</strong>
            {image.context && <span>{image.context}</span>}
          </div>
          <button className="icon-button" type="button" onClick={onClose} title="Close image"><XCircle size={18} /></button>
        </div>
        <img src={image.url} alt={`${image.context || ''} ${image.label}`} />
      </div>
    </div>
  );
}

function HistoryPanel({
  history,
  serverStatus,
  ready,
  selectedIds,
  onToggle,
  onRestore,
  onClearSelected,
  onClearAll,
}: {
  history: HistoryEntry[];
  serverStatus: ServerStatus;
  ready: boolean;
  selectedIds: Set<string>;
  onToggle: (id: string) => void;
  onRestore: (entry: HistoryEntry) => void;
  onClearSelected: () => void;
  onClearAll: () => void;
}) {
  return (
    <div className="history-panel">
      <div className="panel-title history-title">
        <span><Clock3 size={17} /> History</span>
        {history.length > 0 && (
          <div className="history-actions">
            <button type="button" className="ghost-button" disabled={selectedIds.size === 0} onClick={onClearSelected}><Trash2 size={14} /> Clear selected</button>
            <button type="button" className="ghost-button danger" onClick={onClearAll}><Trash2 size={14} /> Clear all</button>
          </div>
        )}
      </div>
      {serverStatus !== 'online' ? (
        <p className="muted">History will load after the server is online.</p>
      ) : !ready ? (
        <p className="muted">Loading verified history from server...</p>
      ) : history.length === 0 ? (
        <p className="muted">No verified prediction history on this server.</p>
      ) : (
        <div className="history-list">
          {history.map((entry) => (
            <div key={entry.id} className="history-item-wrap">
              <label className="history-check" title="Select for clearing">
                <input type="checkbox" checked={selectedIds.has(entry.id)} onChange={() => onToggle(entry.id)} />
              </label>
              <button type="button" className="history-item" onClick={() => onRestore(entry)}>
                <strong>{new Date(entry.createdAt).toLocaleString()}</strong>
                <span>{entry.fileCount} image{entry.fileCount > 1 ? 's' : ''} · {entry.mode}{entry.jobId ? ` · ${entry.jobId}` : ''}</span>
                <small>Ungradable {entry.summary.ungradable} · DR≥2 {entry.summary.referable} · Type+ {entry.summary.typePositive} · Failed {entry.summary.failed}</small>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EmptyState() {
  return <div className="empty"><UploadCloud size={42} /><p>Upload fundus images, then run prediction to review gate, DR, type, preprocessing, and CAM overlays.</p></div>;
}

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
