import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 127.0.0.1 explicitly: on this machine "localhost" alone bound IPv6-only, so IPv4 clients were refused
  server: { host: '127.0.0.1', port: 5173 },
  test: { include: ['src/**/*.test.ts'] },
});
