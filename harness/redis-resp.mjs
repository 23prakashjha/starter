// A lightweight, zero-dependency in-memory Redis server implementing RESP2 protocol
// Supports all Redis operations needed by ioredis, the check harness, and multi-instance Switchboard.
import net from 'net';

const store = new Map();
const expiries = new Map();
const subscribers = new Map(); // channel -> Set<Socket>

function cleanKeyIfExpired(key) {
  const exp = expiries.get(key);
  if (exp && Date.now() > exp) {
    store.delete(key);
    expiries.delete(key);
  }
}

function parseRESP(buffer, offset = 0) {
  if (offset >= buffer.length) return null;
  const prefix = String.fromCharCode(buffer[offset]);
  const crlf = buffer.indexOf('\r\n', offset);
  if (crlf === -1) return null;

  if (prefix === '*') {
    // Array
    const count = parseInt(buffer.subarray(offset + 1, crlf).toString('utf8'), 10);
    if (count === -1) return { value: null, nextOffset: crlf + 2 };
    let cur = crlf + 2;
    const items = [];
    for (let i = 0; i < count; i++) {
      const item = parseRESP(buffer, cur);
      if (!item) return null;
      items.push(item.value);
      cur = item.nextOffset;
    }
    return { value: items, nextOffset: cur };
  } else if (prefix === '$') {
    // Bulk string
    const len = parseInt(buffer.subarray(offset + 1, crlf).toString('utf8'), 10);
    if (len === -1) return { value: null, nextOffset: crlf + 2 };
    const strStart = crlf + 2;
    const strEnd = strStart + len;
    if (buffer.length < strEnd + 2) return null;
    const val = buffer.subarray(strStart, strEnd).toString('utf8');
    return { value: val, nextOffset: strEnd + 2 };
  } else {
    // Inline command (e.g., PING\r\n or PING\n)
    const line = buffer.subarray(offset, crlf).toString('utf8').trim();
    const parts = line.split(/\s+/).filter(Boolean);
    return { value: parts, nextOffset: crlf + 2 };
  }
}

function formatBulk(str) {
  if (str === null || str === undefined) return '$-1\r\n';
  const buf = Buffer.from(String(str), 'utf8');
  return `$${buf.length}\r\n${buf.toString('utf8')}\r\n`;
}

function formatArray(arr) {
  let res = `*${arr.length}\r\n`;
  for (const item of arr) {
    if (typeof item === 'string') res += formatBulk(item);
    else if (typeof item === 'number') res += `:${item}\r\n`;
    else res += formatBulk(String(item));
  }
  return res;
}

export function startRedisServer(port = 6379) {
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    const myChannels = new Set();

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        const parsed = parseRESP(buf);
        if (!parsed) break;
        buf = buf.subarray(parsed.nextOffset);
        const args = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
        if (!args.length || !args[0]) continue;

        const cmd = String(args[0]).toUpperCase();
        if (cmd === 'PING') {
          sock.write('+PONG\r\n');
        } else if (cmd === 'COMMAND' || cmd === 'INFO' || cmd === 'CLIENT') {
          if (cmd === 'INFO') sock.write('$11\r\nredis_mode:standalone\r\n\r\n');
          else if (cmd === 'COMMAND') sock.write('*0\r\n');
          else sock.write('+OK\r\n');
        } else if (cmd === 'ECHO') {
          sock.write(formatBulk(args[1] || ''));
        } else if (cmd === 'GET') {
          const key = args[1];
          cleanKeyIfExpired(key);
          const val = store.get(key);
          sock.write(val !== undefined ? formatBulk(val) : '$-1\r\n');
        } else if (cmd === 'SET') {
          const key = args[1];
          const val = args[2];
          let ex = null;
          let nx = false;
          let xx = false;
          for (let i = 3; i < args.length; i++) {
            const opt = String(args[i]).toUpperCase();
            if (opt === 'EX' && args[i + 1]) {
              ex = parseInt(args[i + 1], 10) * 1000;
              i++;
            } else if (opt === 'PX' && args[i + 1]) {
              ex = parseInt(args[i + 1], 10);
              i++;
            } else if (opt === 'NX') {
              nx = true;
            } else if (opt === 'XX') {
              xx = true;
            }
          }
          cleanKeyIfExpired(key);
          const exists = store.has(key);
          if (nx && exists) {
            sock.write('$-1\r\n');
          } else if (xx && !exists) {
            sock.write('$-1\r\n');
          } else {
            store.set(key, val);
            if (ex) expiries.set(key, Date.now() + ex);
            else expiries.delete(key);
            sock.write('+OK\r\n');
          }
        } else if (cmd === 'SETNX') {
          const key = args[1];
          const val = args[2];
          cleanKeyIfExpired(key);
          if (store.has(key)) {
            sock.write(':0\r\n');
          } else {
            store.set(key, val);
            sock.write(':1\r\n');
          }
        } else if (cmd === 'DEL') {
          let count = 0;
          for (let i = 1; i < args.length; i++) {
            if (store.delete(args[i])) count++;
            expiries.delete(args[i]);
          }
          sock.write(`:${count}\r\n`);
        } else if (cmd === 'INCR') {
          const key = args[1];
          cleanKeyIfExpired(key);
          let val = parseInt(store.get(key) || '0', 10);
          val++;
          store.set(key, String(val));
          sock.write(`:${val}\r\n`);
        } else if (cmd === 'FLUSHALL' || cmd === 'FLUSHDB') {
          store.clear();
          expiries.clear();
          sock.write('+OK\r\n');
        } else if (cmd === 'SUBSCRIBE') {
          for (let i = 1; i < args.length; i++) {
            const chan = args[i];
            myChannels.add(chan);
            if (!subscribers.has(chan)) subscribers.set(chan, new Set());
            subscribers.get(chan).add(sock);
            sock.write(formatArray(['subscribe', chan, myChannels.size]));
          }
        } else if (cmd === 'UNSUBSCRIBE') {
          for (let i = 1; i < args.length; i++) {
            const chan = args[i];
            myChannels.delete(chan);
            if (subscribers.has(chan)) subscribers.get(chan).delete(sock);
            sock.write(formatArray(['unsubscribe', chan, myChannels.size]));
          }
        } else if (cmd === 'PUBLISH') {
          const chan = args[1];
          const msg = args[2];
          const subs = subscribers.get(chan);
          let sent = 0;
          if (subs) {
            const payload = formatArray(['message', chan, msg]);
            for (const s of subs) {
              try {
                s.write(payload);
                sent++;
              } catch {}
            }
          }
          sock.write(`:${sent}\r\n`);
        } else if (cmd === 'QUIT') {
          sock.write('+OK\r\n');
          sock.end();
        } else {
          sock.write('+OK\r\n');
        }
      }
    });

    sock.on('close', () => {
      for (const chan of myChannels) {
        if (subscribers.has(chan)) subscribers.get(chan).delete(sock);
      }
    });
    sock.on('error', () => {});
  });

  return new Promise((resolve, reject) => {
    server.listen(port, () => {
      resolve(server);
    });
    server.on('error', reject);
  });
}

if (process.argv[1]?.endsWith('redis-resp.js') || process.argv[1]?.endsWith('redis-resp.mjs')) {
  startRedisServer(6379).then(() => {
    console.log('[redis] listening on 6379');
  });
}
