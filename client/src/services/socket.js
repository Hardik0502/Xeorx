import { io } from 'socket.io-client';
import { syncBackendFromUrl } from './api';

let socket = null;

export function getSocketUrl() {
  syncBackendFromUrl();
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('yx_api_url');
    if (custom && custom.trim()) {
      return custom.trim().replace(/\/api\/?$/, '');
    }
  }
  const socketEnv = import.meta.env.VITE_SOCKET_URL;
  if (socketEnv && socketEnv.trim()) return socketEnv.trim().replace(/\/+$/, '');
  const apiEnv = import.meta.env.VITE_API_URL;
  if (apiEnv && apiEnv.trim()) return apiEnv.trim().replace(/\/api\/?$/, '');
  return '/';
}

class UnconfiguredSocket {
  constructor() {
    this.connected = false;
    this.isFallback = true;
    this.listeners = {};
  }
  on(event, fn) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(fn);
    return this;
  }
  off(event, fn) {
    if (!this.listeners[event]) return this;
    this.listeners[event] = this.listeners[event].filter((f) => f !== fn);
    return this;
  }
  emit() {
    return this;
  }
  once() {
    return this;
  }
}

export function getSocket() {
  if (!socket) {
    const socketEndpoint = getSocketUrl();
    const isVercelWithoutExternalSocket =
      typeof window !== 'undefined' &&
      window.location.hostname.endsWith('vercel.app') &&
      (!socketEndpoint || socketEndpoint === '/' || socketEndpoint === window.location.origin);

    if (isVercelWithoutExternalSocket) {
      console.warn(
        'Socket.IO disabled on Vercel host because VITE_SOCKET_URL / VITE_API_URL is not configured.'
      );
      socket = new UnconfiguredSocket();
      return socket;
    }

    socket = io(socketEndpoint, {
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      reconnectionAttempts: Infinity,
      withCredentials: true,
    });

    socket.on('connect', () => {
      console.log('Connected to Yash Xerox Socket Server');
    });

    socket.on('disconnect', (reason) => {
      console.log('Disconnected from Socket Server:', reason);
    });
  }

  return socket;
}

const joinedRooms = {
  owner: false,
  trackingTokens: new Set(),
};

let reconnectHooked = false;
function ensureReconnectRoomSync(s) {
  if (reconnectHooked || s.isFallback) return;
  reconnectHooked = true;
  s.on('connect', () => {
    if (joinedRooms.owner) {
      s.emit('join:owner');
    }
    for (const tk of joinedRooms.trackingTokens) {
      s.emit('join:order', { trackingToken: tk });
    }
  });
}

export function joinOrderTracking(trackingToken) {
  if (!trackingToken) return;
  joinedRooms.trackingTokens.add(trackingToken);
  const s = getSocket();
  ensureReconnectRoomSync(s);
  if (s.connected) {
    s.emit('join:order', { trackingToken });
  }
}

export function joinOwnerMonitoring() {
  joinedRooms.owner = true;
  const s = getSocket();
  ensureReconnectRoomSync(s);
  if (s.connected) {
    s.emit('join:owner');
  }
}
