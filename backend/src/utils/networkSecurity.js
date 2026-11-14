const dns = require('node:dns');
const net = require('node:net');

const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.tencentyun.com',
  'metadata.aliyun.com',
  'instance-data',
]);

function normalizeHost(hostname) {
  let host = String(hostname || '')
    .trim()
    .toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIndex = host.indexOf('%');
  if (zoneIndex !== -1) {
    host = host.slice(0, zoneIndex);
  }
  return host.replace(/\.+$/, '');
}

function extractEmbeddedIpv4(ipv6) {
  const mappedDotted = ipv6.match(/^(?:::ffff:|::)([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$/i);
  if (mappedDotted && net.isIPv4(mappedDotted[1])) {
    return mappedDotted[1];
  }
  // WHATWG URL normalizes ::ffff:169.254.169.254 into ::ffff:a9fe:a9fe
  const mappedHex = ipv6.match(
    /^(?:::ffff:|0{0,4}:0{0,4}:0{0,4}:0{0,4}:0{0,4}:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i
  );
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    if (Number.isInteger(hi) && Number.isInteger(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return null;
}

function isBlockedMetadataIp(ipOrHost) {
  const normalized = normalizeHost(ipOrHost);
  if (!normalized) return false;

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const [a, b, c, d] = parts;
    // 0.0.0.0/8 (unspecified), 169.254.0.0/16 (link-local / AWS+GCP+Azure IMDS), 100.100.100.200 (Alibaba IMDS)
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b === 100 && c === 100 && d === 200) return true;
    return false;
  }

  if (net.isIPv6(normalized)) {
    const embeddedV4 = extractEmbeddedIpv4(normalized);
    if (embeddedV4 && isBlockedMetadataIp(embeddedV4)) {
      return true;
    }
    const expanded = normalized.toLowerCase();
    // Unspecified :: / link-local fe80::/10 / AWS IPv6 metadata fd00:ec2::254
    if (expanded === '::' || expanded === '0:0:0:0:0:0:0:0') return true;
    if (/^fe[89ab][0-9a-f]:/i.test(expanded) || /^fe[89ab][0-9a-f]$/i.test(expanded)) return true;
    if (expanded === 'fd00:ec2::254') return true;
    return false;
  }

  return false;
}

function isBlockedMetadataHost(hostname) {
  const normalized = normalizeHost(hostname);
  if (!normalized) return true;
  if (isBlockedMetadataIp(normalized)) return true;
  for (const blocked of METADATA_HOSTNAMES) {
    if (normalized === blocked || normalized.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

function assertSafeOutboundUrl(
  urlOrString,
  message = '请求目标地址不被允许（禁止访问云元数据或链路本地地址）'
) {
  const url = urlOrString instanceof URL ? urlOrString : new URL(urlOrString);
  if (isBlockedMetadataHost(url.hostname)) {
    const error = new Error(message);
    error.code = 'SSRF_BLOCKED_ADDRESS';
    error.statusCode = 400;
    throw error;
  }
  return url;
}

function createSafeDnsLookup(lookupImpl = dns.lookup) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'function' ? {} : options;
    const cb = typeof options === 'function' ? options : callback;
    return lookupImpl(hostname, opts, (err, address, family) => {
      if (err) return cb(err);
      const candidates = Array.isArray(address)
        ? address.map((entry) => entry?.address)
        : [address];
      if (candidates.some((addr) => isBlockedMetadataIp(addr))) {
        const blockedError = new Error('目标域名解析结果指向受保护的元数据或链路本地地址');
        blockedError.code = 'SSRF_BLOCKED_ADDRESS';
        return cb(blockedError);
      }
      return cb(null, address, family);
    });
  };
}

module.exports = {
  normalizeHost,
  isBlockedMetadataIp,
  isBlockedMetadataHost,
  assertSafeOutboundUrl,
  createSafeDnsLookup,
};
