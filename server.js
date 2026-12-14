// ============================================================================
// YOKOHAMA MES PORTAL - STANDALONE FULL-STACK NODE.JS HTTP & API SERVER
// Serves static frontend assets and executes serverless API routes locally
// Compatible with Google Cloud Run, Google AI Studio, Docker, and Local Dev
// Authors: Hadssha Bell S & Reuben Geoffrey
// ============================================================================

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 8080;
const PUBLIC_DIR = path.resolve(__dirname);
const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB cap

const CSP_HEADER = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdn.sheetjs.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com; font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com; img-src 'self' data: blob:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests";

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP_HEADER,
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'accelerometer=(), autoplay=(), browsing-topics=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), serial=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-XSS-Protection': '0'
};

const BLOCKED_FIRST_SEGMENTS = new Set(['api', 'tests', 'docs', 'node_modules', 'src-tauri', 'project-documentation']);
const BLOCKED_BASENAMES = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'vercel.json',
  'sample-import.json',
  'template_import_2.json',
  'machines-master.json',
  'machines_data.json',
  'default_chart_assets.json',
  'playwright.config.mjs',
  'update_app_js.py',
  'tailwind.config.js',
  'tailwind-input.css',
  'supabase.min.js'
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=UTF-8'
};

// Map API endpoints to handlers
const API_ROUTES = {
  '/api/auth': require('./api/auth'),
  '/api/incidents': require('./api/incidents'),
  '/api/kpi': require('./api/kpi'),
  '/api/master-data': require('./api/master-data'),
  '/api/health': require('./api/health')
};

function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(k, v);
  }
}

function isBlockedStaticPath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (e) {
    return true;
  }
  const normalized = decoded.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return false;
  if (segments.some(seg => seg.startsWith('.') || seg === '..')) return true;
  if (BLOCKED_FIRST_SEGMENTS.has(segments[0].toLowerCase())) return true;
  const base = segments[segments.length - 1].toLowerCase();
  if (BLOCKED_BASENAMES.has(base) || base.startsWith('.env')) return true;
  return false;
}

// Helper: attach Vercel/Express-like helper methods to Node req/res
function enhanceReqRes(req, res, parsedUrl) {
  req.query = Object.fromEntries(new URLSearchParams(parsedUrl.query || ''));

  res.status = function(code) {
    this.statusCode = code;
    return this;
  };

  res.json = function(data) {
    this.setHeader('Content-Type', 'application/json');
    this.end(JSON.stringify(data));
    return this;
  };
}

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(res);

  const parsedUrl = url.parse(req.url);
  const pathname = parsedUrl.pathname || '/';

  // 1. Check if requesting an API endpoint
  if (pathname.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    const routeHandler = API_ROUTES[pathname];
    if (routeHandler) {
      enhanceReqRes(req, res, parsedUrl);

      // Parse JSON body with 5 MB cap
      const chunks = [];
      let totalBytes = 0;
      let tooLarge = false;

      req.on('data', chunk => {
        if (tooLarge) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_BODY_BYTES) {
          tooLarge = true;
          if (!res.writableEnded) {
            res.status(413).json({ error: 'Request payload exceeds 5 MB limit' });
          }
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', async () => {
        if (tooLarge || res.writableEnded) return;
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        const isFormContentType =
          ct.startsWith('text/plain') ||
          ct.startsWith('application/x-www-form-urlencoded') ||
          ct.startsWith('multipart/form-data');
        if (rawBody && !isFormContentType && (!ct || ct.includes('application/json'))) {
          try {
            req.body = JSON.parse(rawBody);
          } catch (e) {
            req.body = {};
          }
        } else {
          req.body = {};
        }

        try {
          await routeHandler(req, res);
        } catch (err) {
          console.error(`[API Error] ${pathname}:`, err);
          if (!res.writableEnded) {
            res.status(500).json({ error: 'Internal API Server Error' });
          }
        }
      });
      return;
    } else {
      enhanceReqRes(req, res, parsedUrl);
      return res.status(404).json({ error: `API route ${pathname} not found` });
    }
  }

  // 2. Serve static files (with blocklist and containment check)
  if (isBlockedStaticPath(pathname)) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
    res.end('404 Not Found');
    return;
  }

  let safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
  if (safePath === '/' || safePath === '\\') {
    safePath = '/index.html';
  }

  const filePath = path.resolve(PUBLIC_DIR, safePath.replace(/^[\/\\]+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
    res.end('404 Not Found');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache'
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
});

server.listen(PORT, () => {
  console.log('========================================================================');
  console.log(`Plant IT Downtime Management Portal running at http://localhost:${PORT}`);
  console.log(`API endpoints active: /api/auth, /api/incidents, /api/kpi, /api/master-data, /api/health`);
  console.log('========================================================================');
});
