import { Redis } from 'ioredis';
import { config } from './config.js';

let redis: Redis | undefined;
let redisSub: Redis | undefined;

export function getRedis(): Redis {
  if (!redis) {
    redis = new Redis(config.redisUrl, {
      lazyConnect: false,
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 100, 2000),
    });
    redis.on('error', (err) => console.error('[Redis error]', err.message));
  }
  return redis;
}

export function getRedisSub(): Redis {
  if (!redisSub) {
    redisSub = new Redis(config.redisUrl, {
      lazyConnect: false,
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 100, 2000),
    });
    redisSub.on('error', (err) => console.error('[RedisSub error]', err.message));
  }
  return redisSub;
}
