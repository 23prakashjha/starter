'use strict';

// Starts the simulators and data stores with plain Node, no Docker. Ctrl+C stops them.
//
//   node harness/run-mocks.js

const path = require('path');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const app = process.env.APP_URL || 'http://localhost:4000';
const children = [];

function isPortOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port, timeout: 500 });
    sock.on('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.on('error', () => resolve(false));
    sock.on('timeout', () => {
      sock.destroy();
      resolve(false);
    });
  });
}

async function start() {
  // 1. Check & start Redis if not running
  const redisUp = await isPortOpen(6379);
  if (!redisUp) {
    const redisScript = path.join(root, 'harness', 'redis-resp.mjs');
    const child = spawn(process.execPath, [redisScript], { cwd: root, env: process.env });
    children.push(child);
    child.stdout.on('data', (d) => process.stdout.write('[redis]  ' + d));
    child.stderr.on('data', (d) => process.stderr.write('[redis]  ' + d));
  } else {
    console.log('[redis]  already running on :6379');
  }

  // 2. Check & start MongoDB if not running
  const mongoUp = await isPortOpen(27017);
  if (!mongoUp) {
    const dbDir = path.join(root, 'data', 'db');
    fs.mkdirSync(dbDir, { recursive: true });

    let mongodBin = 'mongod';
    const winMongo = 'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe';
    if (fs.existsSync(winMongo)) {
      mongodBin = winMongo;
    }

    try {
      const child = spawn(mongodBin, ['--dbpath', dbDir, '--port', '27017'], { cwd: root, env: process.env });
      children.push(child);
      child.stdout.on('data', (d) => {
        const line = d.toString();
        if (line.includes('Waiting for connections') || line.includes('"msg":"Waiting for connections"')) {
          console.log('[mongo]  listening on 27017');
        }
      });
      child.stderr.on('data', (d) => process.stderr.write('[mongo]  ' + d));
    } catch (e) {
      console.warn('[mongo]  could not launch mongod binary automatically:', e.message);
    }
  } else {
    console.log('[mongo]  already running on :27017');
  }

  // 3. Simulators: Pigeon, IdP, Paybox
  const mocks = [
    { name: 'pigeon', dir: 'pigeon', env: { PORT: '4010', PIGEON_TARGET_URL: app + '/webhooks/pigeon' } },
    { name: 'idp   ', dir: 'idp', env: { PORT: '4020' } },
    { name: 'paybox', dir: 'paybox', env: { PORT: '4030', PAYBOX_TARGET_URL: app + '/webhooks/paybox' } },
  ];

  for (const m of mocks) {
    const child = spawn(process.execPath, ['server.js'], { cwd: path.join(root, m.dir), env: Object.assign({}, process.env, m.env) });
    const tag = (line) => line && console.log('[' + m.name + '] ' + line);
    child.stdout.on('data', (d) => d.toString().split('\n').forEach(tag));
    child.stderr.on('data', (d) => d.toString().split('\n').forEach(tag));
    child.on('exit', (code) => console.log('[' + m.name + '] exited with code ' + code + (code ? '  (is the port already in use? try: npm run down)' : '')));
    children.push(child);
  }
}

start().catch(console.error);

const stop = () => {
  children.forEach((c) => {
    try {
      c.kill();
    } catch {}
  });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
