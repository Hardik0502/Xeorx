import axios from 'axios';

// Compute dynamic base API URL: supports custom URL, Vercel VITE_API_URL, or local fallback /api
export function getApiBaseUrl() {
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('yx_api_url');
    if (custom && custom.trim()) {
      const raw = custom.trim().replace(/\/+$/, '');
      return raw.endsWith('/api') ? raw : `${raw}/api`;
    }
  }
  const envApiUrl = import.meta.env.VITE_API_URL;
  if (envApiUrl && envApiUrl.trim()) {
    const raw = envApiUrl.trim().replace(/\/+$/, '');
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

// Dynamically ensure the latest baseURL is used on every request
api.interceptors.request.use((config) => {
  config.baseURL = getApiBaseUrl();
  const token = localStorage.getItem('yx_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  // If sending FormData, delete Content-Type so browser sets boundary automatically
  if (config.data instanceof FormData) {
    delete config.headers['Content-Type'];
  }
  return config;
});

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
  syncOrders: (data) => api.post('/orders/sync', data),
  trackOrder: (trackingToken) => api.get(`/orders/track/${trackingToken}`),
  acceptOrder: (id, payload) => api.post(`/orders/${id}/accept`, typeof payload === 'object' ? payload : { printerId: payload }),
  rejectOrder: (id, rejectionReason) => api.post(`/orders/${id}/reject`, { rejectionReason }),
  reacceptOrder: (id, payload) => api.post(`/orders/${id}/reaccept`, typeof payload === 'object' ? payload : { printerId: payload }),
  resumePrinting: (id, printerId) => api.post(`/orders/${id}/resume-printing`, { printerId }),
  markReady: (id) => api.post(`/orders/${id}/mark-ready`),
  markCompleted: (id, data = {}) => api.post(`/orders/${id}/mark-completed`, data),
  deleteOperationalHistory: (data) => api.post('/orders/delete-operational-history', data),
  exportOrdersCsvUrl: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return `${getApiBaseUrl()}/orders/export-csv?${query}`;
  },
};

// Document Upload APIs (Direct + Chunked Resumable without artificial limits)
export const uploadApi = {
  uploadDirect: (file, onProgress) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/upload', formData, {
      onUploadProgress: (progressEvent) => {
        if (onProgress && progressEvent.total) {
          const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percent);
        }
      },
    });
  },

  uploadMultiple: (files, onProgress) => {
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }
    return api.post('/upload/multiple', formData, {
      onUploadProgress: (progressEvent) => {
        if (onProgress && progressEvent.total) {
          const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percent);
        }
      },
    });
  },

  // Resumable Chunked Upload for ultra-large files
  uploadChunked: async (file, onProgress, chunkSize = 5 * 1024 * 1024) => {
    const totalChunks = Math.ceil(file.size / chunkSize);
    const uploadId = 'up_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const chunk = file.slice(start, end);

      const formData = new FormData();
      formData.append('chunk', chunk, `${file.name}.part${chunkIndex}`);
      formData.append('uploadId', uploadId);
      formData.append('chunkIndex', chunkIndex);
      formData.append('totalChunks', totalChunks);

      await api.post('/upload/chunk', formData);

      if (onProgress) {
        const percent = Math.round(((chunkIndex + 1) * 100) / totalChunks);
        onProgress(percent);
      }
    }

    // Complete and assemble chunks on server
    const completeRes = await api.post('/upload/chunk-complete', {
      uploadId,
      fileName: file.name,
      totalChunks,
      mimeType: file.type,
    });

    return completeRes;
  },
};

// Printer Fleet APIs
export const printerApi = {
  getPrinters: () => api.get('/printers'),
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
    const query = new URLSearchParams(params).toString();
    return `${getApiBaseUrl()}/earnings/export-csv?${query}`;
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
