import express, { Request, Response } from 'express';
import { chromium, Browser } from 'playwright';
import net from 'node:net';
import dns from 'node:dns/promises';

const app = express();
app.use(express.json({ limit: '64kb' }));

const PORT = Number(process.env.PORT || 8080);
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_BYTES_CAP = 512 * 1024;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.slice(7));
    }
  }
  return false;
}

async function validateExternalUrl(rawUrl: string): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http and https protocols are permitted.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: 'Internal or localhost hostnames are blocked.' };
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      return { ok: false, reason: 'Private IP addresses are blocked.' };
    }
    return { ok: true, url: parsed.toString() };
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) {
      return { ok: false, reason: 'Hostname could not be resolved.' };
    }
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        return { ok: false, reason: 'Resolved IP belongs to a private or reserved network.' };
      }
    }
  } catch {
    return { ok: false, reason: 'DNS resolution failed.' };
  }

  return { ok: true, url: parsed.toString() };
}

let browserPromise: Promise<Browser> | null = null;
async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
  }
  return browserPromise;
}

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'brainwise-competitor-crawler' });
});

app.post('/extract', async (req: Request, res: Response) => {
  const expectedSecret = (process.env.INTERNAL_WORKER_SECRET || process.env.BRAINWISE_WORKER_SECRET || '').trim();
  if (expectedSecret) {
    const provided = String(req.headers['x-brainwise-worker-secret'] || '');
    if (provided !== expectedSecret) {
      res.status(401).json({ error: 'Unauthorized: invalid worker secret.' });
      return;
    }
  }

  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!rawUrl) {
    res.status(400).json({ error: 'Missing required field: url' });
    return;
  }

  const ssrf = await validateExternalUrl(rawUrl);
  if (!ssrf.ok) {
    res.status(403).json({ error: 'reason' in ssrf ? ssrf.reason : 'URL blocked by SSRF policy.' });
    return;
  }

  const requestedMaxBytes = Number(req.body?.maxBytes);
  const maxBytes = Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0
    ? Math.min(requestedMaxBytes, MAX_BYTES_CAP)
    : MAX_BYTES_CAP;

  const requestedTimeout = Number(req.body?.timeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.min(requestedTimeout, DEFAULT_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS;

  let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({
      userAgent: 'BrainWiseBot/1.0 (+https://brainwise.app)',
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    // Block heavy binary assets to keep crawl fast and within 15s SLA
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') {
        return route.abort();
      }
      return route.continue();
    });

    await page.goto(ssrf.url, { waitUntil: 'networkidle', timeout: timeoutMs });
    const title = await page.title().catch(() => '');
    const rawText = await page.evaluate(() => document.body?.innerText || '');

    const buf = Buffer.from(rawText, 'utf8');
    const truncated = buf.length > maxBytes ? buf.subarray(0, maxBytes).toString('utf8') : rawText;

    res.json({
      ok: true,
      url: ssrf.url,
      title,
      text: truncated.trim(),
    });
  } catch (err: any) {
    res.status(502).json({
      ok: false,
      error: err?.message || 'Playwright extraction failed.',
    });
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
  }
});

app.listen(PORT, () => {
  console.log(`[brainwise-competitor-crawler] listening on port ${PORT}`);
});
