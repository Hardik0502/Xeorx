import { io } from 'socket.io-client';

let socket = null;

export function getSocketUrl() {
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('yx_api_url');
    if (custom && custom.trim()) {
      return custom.trim().replace(/\/api\/?$/, '');
    }
  }
  const socketEnv = import.meta.env.VITE_SOCKET_URL;
  if (socketEnv && socketEnv.trim()) return socketEnv.trim();
  const apiEnv = import.meta.env.VITE_API_URL;
  if (apiEnv && apiEnv.trim()) return apiEnv.trim().replace(/\/api\/?$/, '');
  return '/';
}

class FallbackSocket {
  constructor() {
    this.connected = false;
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
      socket = new FallbackSocket();
      return socket;
    }

    socket = io(socketEndpoint, {
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionAttempts: 10,
    });

    socket.on('connect', () => {
      console.log('⚡ Connected to Yash Xerox Socket Server');
    });

    socket.on('disconnect', (reason) => {
      console.log('🔌 Disconnected from Socket Server:', reason);
    });
  }

  return socket;
}

export function joinOrderTracking(trackingToken) {
  const s = getSocket();
  if (s.connected) {
    s.emit('join:order', { trackingToken });
  } else {
    s.once('connect', () => {
      s.emit('join:order', { trackingToken });
    });
  }
}

export function joinOwnerMonitoring() {
  const s = getSocket();
  if (s.connected) {
    s.emit('join:owner');
  } else {
    s.once('connect', () => {
      s.emit('join:owner');
    });
  }
}
