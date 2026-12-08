import axios from 'axios';
import { upload as uploadToVercelBlob } from '@vercel/blob/client';

// Automatically capture ?backend=https://... from QR code URLs so mobile phones connect seamlessly
export function syncBackendFromUrl() {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams(window.location.search);
    const paramUrl = params.get('backend') || params.get('api');
    if (paramUrl) {
      const cleaned = paramUrl.trim().replace(/\/+$/, '');
      if (cleaned === 'reset' || cleaned === 'clear') {
        localStorage.removeItem('yx_api_url');
      } else if (
        /^https:\/\/[a-z0-9.-]+/i.test(cleaned) ||
        /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)/i.test(cleaned)
      ) {
        localStorage.setItem('yx_api_url', cleaned);
      }
    }
  } catch (e) {}
}

syncBackendFromUrl();

// Dynamic API Base URL Resolution:
// Always resolves to VITE_API_URL in production so customers on mobile phones
// automatically connect to the persistent cloud backend without localStorage config.
export function getApiBaseUrl() {
  syncBackendFromUrl();
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('yx_api_url');
    if (custom && custom.trim()) {
      const raw = custom.trim().replace(/\/+$/, '');
      try {
        const parsed = new URL(raw);
        // Never allow same-origin subpaths like https://xerox-lovat.vercel.app/yashxerox-dashboard to hijack /api
        if (parsed.hostname === window.location.hostname) {
          localStorage.removeItem('yx_api_url');
          return '/api';
        }
      } catch (e) {
        if (raw.startsWith('/')) {
          localStorage.removeItem('yx_api_url');
          return '/api';
        }
      }
      return raw.endsWith('/api') ? raw : `${raw}/api`;
    }
  }
  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl && envUrl.trim()) {
    const raw = envUrl.trim().replace(/\/+$/, '');
    return raw.endsWith('/api') ? raw : `${raw}/api`;
  }
  return '/api';
}

export function setCustomApiUrl(url) {
  if (typeof window !== 'undefined') {
    if (url && url.trim()) {
      localStorage.setItem('yx_api_url', url.trim());
    } else {
      localStorage.removeItem('yx_api_url');
    }
  }
}

export function getCustomApiUrl() {
  if (typeof window !== 'undefined') {
    return localStorage.getItem('yx_api_url') || import.meta.env.VITE_API_URL || '';
  }
  return import.meta.env.VITE_API_URL || '';
}

const api = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use((config) => {
  config.baseURL = getApiBaseUrl();
  const token = localStorage.getItem('yx_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  if (config.data instanceof FormData) {
    delete config.headers['Content-Type'];
  }
  return config;
});

async function withRetry(fn, maxAttempts = 3, baseDelayMs = 800) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      const status = err.response?.status;
      // Do not retry validation / 4xx errors
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        throw err;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, baseDelayMs * attempt));
      }
    }
  }
  throw lastErr;
}

// Authentication APIs
export const authApi = {
  login: (credentials) => api.post('/auth/login', credentials),
  logout: () => api.post('/auth/logout'),
  getMe: () => api.get('/auth/me'),
  changePassword: (data) => api.post('/auth/change-password', data),
};

// Customer & Order APIs
export const orderApi = {
  getOrders: (params = {}) => api.get('/orders', { params }),
  createOrder: (orderData) => api.post('/orders', orderData),
  trackOrder: (trackingToken) => api.get(`/orders/track/${trackingToken}`),
  acceptOrder: (id, payload) =>
    api.post(`/orders/${id}/accept`, typeof payload === 'object' ? payload : { printerId: payload }),
  rejectOrder: (id, rejectionReason) => api.post(`/orders/${id}/reject`, { rejectionReason }),
  reacceptOrder: (id, payload) =>
    api.post(`/orders/${id}/reaccept`, typeof payload === 'object' ? payload : { printerId: payload }),
  resumePrinting: (id, printerId) => api.post(`/orders/${id}/resume-printing`, { printerId }),
  markReady: (id) => api.post(`/orders/${id}/mark-ready`),
  markCompleted: (id, data = {}) => api.post(`/orders/${id}/mark-completed`, data),
  deleteOperationalHistory: (data) => api.post('/orders/delete-operational-history', data),
  getFailedJobs: () => api.get('/orders/print-jobs/failed'),
  retryPrintJob: (jobId, printerId = null) =>
    api.post(`/orders/print-jobs/${jobId}/retry`, { printerId }),
  cancelPrintJob: (jobId) => api.post(`/orders/print-jobs/${jobId}/cancel`),
  downloadDocumentUrl: (docId) => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('yx_token') || '' : '';
    const q = token ? `?token=${encodeURIComponent(token)}` : '';
    return `${getApiBaseUrl()}/orders/documents/${docId}/download${q}`;
  },
  exportOrdersCsvUrl: (params = {}) => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('yx_token') || '' : '';
    const sp = new URLSearchParams(params);
    if (token) sp.set('token', token);
    return `${getApiBaseUrl()}/orders/export-csv?${sp.toString()}`;
  },
};

// Document Upload APIs (Supports S3 Presigned Put/Multipart + Resumable Streaming Chunks + Processing Status)
export const uploadApi = {
  /**
   * Unified resilient upload pipeline:
   * 1. Initializes session via /upload/init
   * 2. Uploads bytes directly to S3/R2 (or via resumable chunked/direct backend endpoints) with retries & progress
   * 3. Triggers backend document verification & exact page counting
   */
  uploadSmart: async (file, { onProgress, onStage } = {}) => {
    const chunkSize = 10 * 1024 * 1024; // 10 MB parallel chunks for multi-GB uploads on Shop Backend
    const initRes = await api.post('/upload/init', {
      fileName: file.name,
      fileSizeBytes: file.size,
      mimeType: file.type || 'application/octet-stream',
      chunkSize,
    });

    if (!initRes.data?.success) {
      throw new Error(initRes.data?.message || 'Failed to initialize upload session.');
    }

    const {
      mode,
      documentId,
      storageKey,
      presignedUrl,
      partUrls,
      partSize,
      uploadId,
      totalChunks,
      chunkSize: serverChunkSize,
    } = initRes.data;
    const activeChunkSize = serverChunkSize || chunkSize;

    const runParallelPool = async (items, workerFn, concurrency = 4) => {
      let cursor = 0;
      const workerCount = Math.min(concurrency, items.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          await workerFn(items[idx], idx);
        }
      });
      await Promise.all(workers);
    };

    try {
      if (mode === 'vercel_blob') {
        if (onStage) onStage('uploading');
        const blobResult = await withRetry(() =>
          uploadToVercelBlob(storageKey || file.name, file, {
            access: 'public',
            handleUploadUrl: `${getApiBaseUrl()}/upload/blob-token`,
            clientPayload: JSON.stringify({ documentId, fileName: file.name, mimeType: file.type }),
            multipart: file.size > 4 * 1024 * 1024,
            onUploadProgress: (ev) => {
              if (onProgress && typeof ev?.percentage === 'number') {
                onProgress(Math.min(99, Math.round(ev.percentage)));
              }
            },
          })
        );
        if (onStage) onStage('processing');
        return await api.post('/upload/complete', {
          documentId,
          blobUrl: blobResult.url,
          storageKey: blobResult.pathname || storageKey,
        });
      }

      if (mode === 's3_put') {
        if (onStage) onStage('uploading');
        await withRetry(() =>
          axios.put(presignedUrl, file, {
            headers: { 'Content-Type': file.type || 'application/octet-stream' },
            onUploadProgress: (ev) => {
              if (onProgress && ev.total) {
                onProgress(Math.min(99, Math.round((ev.loaded * 100) / ev.total)));
              }
            },
          })
        );
        if (onStage) onStage('processing');
        return await api.post('/upload/complete', { documentId });
      }

      if (mode === 's3_multipart') {
        if (onStage) onStage('uploading');
        const uploadedBytesByPart = {};
        const completedParts = [];
        await runParallelPool(
          partUrls,
          async (part) => {
            const start = (part.partNumber - 1) * partSize;
            const end = Math.min(file.size, start + partSize);
            const blob = file.slice(start, end);

            const putRes = await withRetry(() =>
              axios.put(part.url, blob, {
                headers: { 'Content-Type': 'application/octet-stream' },
                onUploadProgress: (ev) => {
                  uploadedBytesByPart[part.partNumber] = ev.loaded;
                  if (onProgress) {
                    const loadedSum = Object.values(uploadedBytesByPart).reduce((a, b) => a + b, 0);
                    onProgress(Math.min(99, Math.round((loadedSum * 100) / file.size)));
                  }
                },
              })
            );
            uploadedBytesByPart[part.partNumber] = blob.size;
            completedParts.push({
              PartNumber: part.partNumber,
              ETag: putRes.headers.etag || putRes.headers.ETag,
            });
          },
          4
        );
        if (onStage) onStage('processing');
        return await api.post('/upload/complete', { documentId, parts: completedParts });
      }

      if (mode === 'backend_chunked') {
        if (onStage) onStage('uploading');
        let alreadyUploaded = new Set();
        try {
          const statusRes = await api.get(`/upload/chunk-status/${uploadId}`);
          if (statusRes.data?.uploadedChunks) {
            alreadyUploaded = new Set(statusRes.data.uploadedChunks);
          }
        } catch (e) {}

        const chunkIndices = Array.from({ length: totalChunks }, (_, i) => i);
        let finishedChunks = alreadyUploaded.size;

        await runParallelPool(
          chunkIndices,
          async (chunkIndex) => {
            if (!alreadyUploaded.has(chunkIndex)) {
              const start = chunkIndex * activeChunkSize;
              const end = Math.min(file.size, start + activeChunkSize);
              const chunk = file.slice(start, end);

              const formData = new FormData();
              formData.append('chunk', chunk, `${file.name}.part${chunkIndex}`);
              formData.append('uploadId', uploadId);
              formData.append('chunkIndex', chunkIndex);
              formData.append('totalChunks', totalChunks);

              await withRetry(() => api.post('/upload/chunk', formData, { timeout: 120000 }));
              finishedChunks += 1;
            }
            if (onProgress) {
              onProgress(Math.min(99, Math.round((finishedChunks * 100) / totalChunks)));
            }
          },
          4
        );

        if (onStage) onStage('processing');
        return await api.post(
          '/upload/chunk-complete',
          {
            uploadId,
            documentId,
            fileName: file.name,
            totalChunks,
            expectedSizeBytes: file.size,
            mimeType: file.type || 'application/octet-stream',
          },
          { timeout: 120000 }
        );
      }

      // Default: backend_direct
      if (onStage) onStage('uploading');
      const formData = new FormData();
      formData.append('documentId', documentId);
      formData.append('file', file);

      return await withRetry(() =>
        api.post('/upload', formData, {
          timeout: 120000,
          onUploadProgress: (ev) => {
            if (onProgress && ev.total) {
              const pct = Math.round((ev.loaded * 100) / ev.total);
              onProgress(Math.min(99, pct));
              if (pct >= 100 && onStage) {
                onStage('processing');
              }
            }
          },
        })
      );
    } catch (err) {
      if (err.response?.status && err.response.status >= 400 && err.response.status < 500) {
        api.post('/upload/abort', { documentId, uploadId }).catch(() => {});
      }
      throw err;
    }
  },
};

// Printer Fleet & Agent PC APIs
export const printerApi = {
  getPrinters: () => api.get('/printers'),
  getAgents: () => api.get('/printers/agents'),
  revokeAgent: (agentId) => api.post(`/printers/agents/${agentId}/revoke`),
  getSystemPrinters: (params = {}) => api.get('/printers/system-printers', { params }),
  testNetworkPrinter: (data) => api.post('/printers/test-network', data),
  addPrinter: (data) => api.post('/printers', data),
  updatePrinter: (id, data) => api.put(`/printers/${id}`, data),
  toggleStatus: (id) => api.put(`/printers/${id}/toggle-status`),
  deletePrinter: (id) => api.delete(`/printers/${id}`),
  testPrint: (id) => api.post(`/printers/${id}/test-print`),
  generatePairing: () => api.post('/printers/pairing/generate'),
};

// Services & Settings APIs
export const serviceApi = {
  getServices: () => api.get('/services'),
  updateService: (id, data) => api.put(`/services/${id}`, data),
  createService: (data) => api.post('/services', data),
  deleteService: (id) => api.delete(`/services/${id}`),
  getSettings: () => api.get('/settings'),
  updateSettings: (data) => api.put('/settings', data),
  bulkUpdateServicesAndSettings: (data) => api.put('/bulk-update', data),
};

// Earnings APIs
export const earningsApi = {
  getEarnings: (params) => api.get('/earnings', { params }),
  exportCsvUrl: (params = {}) => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('yx_token') || '' : '';
    const sp = new URLSearchParams(params);
    if (token) sp.set('token', token);
    return `${getApiBaseUrl()}/earnings/export-csv?${sp.toString()}`;
  },
};

// Analytics APIs
export const analyticsApi = {
  getAnalytics: (params) => api.get('/analytics', { params }),
};

// QR Code APIs
export const qrApi = {
  getQRSettings: () => api.get('/qr'),
  updateQRSettings: (data) => api.put('/qr', data),
};

export default api;
