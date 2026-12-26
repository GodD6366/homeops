import type { NextRequest } from 'next/server';
import { isIP } from 'node:net';

function normalizeHostname(value: string): string {
  const host = value.trim().split(',')[0] ?? '';
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return host.replace(/^\[|\]$/g, '').split(':')[0]?.toLowerCase() ?? '';
  }
}

export function isLanIpHostname(value: string): boolean {
  const hostname = normalizeHostname(value);
  const version = isIP(hostname);
  if (version === 4) {
    const octets = hostname.split('.').map(Number);
    return octets[0] === 10
      || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 192 && octets[1] === 168)
      || octets[0] === 127;
  }
  if (version === 6) {
    return hostname === '::1'
      || hostname.startsWith('fc')
      || hostname.startsWith('fd')
      || hostname.startsWith('fe8')
      || hostname.startsWith('fe9')
      || hostname.startsWith('fea')
      || hostname.startsWith('feb');
  }
  return false;
}

export function isLanIpRequest(request: NextRequest): boolean {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? request.nextUrl.hostname;
  return isLanIpHostname(host);
}
