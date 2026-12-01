// Vercel Serverless Fallback Guard
// Physical printer control, persistent Socket.IO, large document uploads, and LibreOffice/PDF processing
// MUST run on the persistent Yash Xerox backend server (configured via VITE_API_URL / VITE_SOCKET_URL).
// Never simulate printer discovery, fake uploads, or return placeholder document downloads here.

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-agent-token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname.replace(/^\/api/, '');

  if (pathname === '/health' || pathname === '') {
    return res.status(503).json({
      status: 'misconfigured',
      code: 'PERSISTENT_BACKEND_REQUIRED',
      service: 'Yash Xerox Frontend Host (Vercel)',
      message:
        'Persistent cloud backend is not connected. Set VITE_API_URL and VITE_SOCKET_URL in Vercel Environment Variables to your deployed backend URL.',
      time: new Date().toISOString(),
    });
  }

  return res.status(503).json({
    success: false,
    code: 'PERSISTENT_BACKEND_REQUIRED',
    route: pathname,
    message:
      'Persistent Yash Xerox backend server is not configured for this deployment. Real printing, file uploads, and live orders require VITE_API_URL pointing to your persistent backend.',
  });
}
