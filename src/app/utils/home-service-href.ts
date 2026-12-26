/** 站内链接从根目录开始，排除协议相对地址和浏览器会当作分隔符的反斜杠。 */
export function isInternalHref(value: string): boolean {
  return /^\/(?!\/)[^\\\s\x00-\x1f]*$/.test(value.trim());
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidServiceHref(value: string): boolean {
  return isInternalHref(value) || isHttpUrl(value);
}
