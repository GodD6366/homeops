/**
 * 通用 IPv4 / CIDR 规则解析与匹配（NetDash 设备排除、AI 用量 IP 分组过滤共用）。
 * 仅处理 IPv4；IPv6 等其他地址由调用方按精确匹配处理。
 */

function isValidIpv4(value: string): boolean {
  const octets = value.split('.');
  return octets.length === 4 && octets.every((octet) => {
    if (!/^\d{1,3}$/.test(octet)) return false;
    const number = Number(octet);
    return number >= 0 && number <= 255;
  });
}

/** 归一化单地址或 CIDR；非法返回 null。 */
export function normalizeIpRule(value: string): string | null {
  const trimmed = value.trim();
  const [address, prefix] = trimmed.split('/');
  if (!isValidIpv4(address)) return null;
  if (prefix === undefined) return address;
  if (!/^\d{1,2}$/.test(prefix)) return null;
  const prefixLength = Number(prefix);
  return prefixLength >= 0 && prefixLength <= 32 ? `${address}/${prefixLength}` : null;
}

function ipv4ToNumber(value: string): number {
  return value.split('.').reduce((result, octet) => (result * 256) + Number(octet), 0) >>> 0;
}

/** 判断 IPv4 地址是否命中规则列表（单地址精确匹配，CIDR 按网段匹配）。 */
export function isIpExcluded(ipAddress: string, rules: string[]): boolean {
  const address = ipAddress.trim();
  if (!isValidIpv4(address)) return false;
  const addressNumber = ipv4ToNumber(address);
  return rules.some((rule) => {
    const normalized = normalizeIpRule(rule);
    if (!normalized) return false;
    const [network, prefix] = normalized.split('/');
    if (prefix === undefined) return network === address;
    const prefixLength = Number(prefix);
    const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
    return (addressNumber & mask) === (ipv4ToNumber(network) & mask);
  });
}
