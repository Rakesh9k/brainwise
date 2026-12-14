/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { URL } from 'node:url';
import net from 'node:net';

export interface SsrfValidationResult {
  isSafe: boolean;
  reason?: string;
  sanitizedUrl?: string;
}

const FORBIDDEN_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.internal',
  'instance-data',
  '169.254.169.254',
  '169.254.169.254.nip.io',
  '0.0.0.0',
]);

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

/**
 * Checks if an IPv4 address is within private / reserved CIDR ranges:
 * - 10.0.0.0/8
 * - 172.16.0.0/12
 * - 192.168.0.0/16
 * - 127.0.0.0/8 (loopback)
 * - 169.254.0.0/16 (link-local & AWS/GCP metadata)
 * - 0.0.0.0/8
 */
function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(isNaN)) return false;

  const [b0, b1] = parts;

  // 127.0.0.0/8
  if (b0 === 127) return true;
  // 10.0.0.0/8
  if (b0 === 10) return true;
  // 172.16.0.0/12
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;
  // 192.168.0.0/16
  if (b0 === 192 && b1 === 168) return true;
  // 169.254.0.0/16 (Link-local & cloud metadata)
  if (b0 === 169 && b1 === 254) return true;
  // 0.0.0.0/8
  if (b0 === 0) return true;

  return false;
}

/**
 * Validates whether an external URL is safe to retrieve, preventing SSRF attacks.
 */
export function validateSafeExternalUrl(urlStr: string): SsrfValidationResult {
  if (!urlStr || typeof urlStr !== 'string') {
    return { isSafe: false, reason: 'URL must be a non-empty string.' };
  }

  const trimmed = urlStr.trim();
  const normalized = trimmed.includes('://') ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { isSafe: false, reason: 'Malformed URL format.' };
  }

  // 1. Protocol validation
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return {
      isSafe: false,
      reason: `Disallowed protocol '${parsed.protocol}'. Only HTTP and HTTPS are permitted.`,
    };
  }

  // 2. Port validation
  const port = parsed.port ? parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) {
    return {
      isSafe: false,
      reason: `Disallowed network port ${port}. Only standard web ports (80, 443, 8080, 8443) are allowed.`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  // 3. Exact forbidden hostname matching
  if (FORBIDDEN_HOSTNAMES.has(hostname)) {
    return {
      isSafe: false,
      reason: `Access to internal host '${hostname}' is prohibited.`,
    };
  }

  // 4. Localhost suffix matching (e.g. app.localhost)
  if (
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return {
      isSafe: false,
      reason: `Access to local network domain '${hostname}' is prohibited.`,
    };
  }

  // 5. IP Address validation (strip IPv6 URL brackets if present)
  const bareHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const ipType = net.isIP(bareHost);
  if (ipType === 4) {
    if (isPrivateOrReservedIpv4(bareHost)) {
      return {
        isSafe: false,
        reason: `Access to private/reserved IPv4 address '${bareHost}' is blocked.`,
      };
    }
  } else if (ipType === 6) {
    const lowerIp = bareHost.toLowerCase();
    // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (lowerIp.startsWith('::ffff:')) {
      const mapped = lowerIp.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4 && isPrivateOrReservedIpv4(mapped)) {
        return {
          isSafe: false,
          reason: `Access to private/reserved IPv4-mapped IPv6 address '${bareHost}' is blocked.`,
        };
      }
      // Hex form e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          if (isPrivateOrReservedIpv4(ipv4)) {
            return {
              isSafe: false,
              reason: `Access to private/reserved IPv4-mapped IPv6 address '${bareHost}' is blocked.`,
            };
          }
        }
      }
    }
    // IPv6 checks (unspecified ::, loopback ::1, unique local fc00::/7, link-local fe80::/10)
    if (
      lowerIp === '::' ||
      lowerIp === '::1' ||
      lowerIp === '0:0:0:0:0:0:0:1' ||
      lowerIp.startsWith('fc') ||
      lowerIp.startsWith('fd') ||
      lowerIp.startsWith('fe80')
    ) {
      return {
        isSafe: false,
        reason: `Access to private/reserved IPv6 address '${bareHost}' is blocked.`,
      };
    }
  }

  return {
    isSafe: true,
    sanitizedUrl: parsed.toString(),
  };
}
