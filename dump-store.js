const Store = require('electron-store');
const store = new Store({ encryptionKey: 'oa-dashboard-v1-enc-key', name: 'oa-data' });
const all = store.store;
// Print keys and structure without sensitive values
function redact(obj, depth = 0) {
  if (depth > 6) return '...';
  if (Array.isArray(obj)) return obj.map(i => redact(i, depth + 1));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const sensitive = /password|hash|salt|key/i.test(k);
      out[k] = sensitive ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return obj;
}
console.log(JSON.stringify(redact(all), null, 2));
