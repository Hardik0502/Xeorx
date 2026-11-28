import { io } from 'socket.io-client';

let socket = null;

export function getSocket() {
  if (!socket) {
    const socketEndpoint = import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL || '/';
    socket = io(socketEndpoint, {
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionAttempts: 20,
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
