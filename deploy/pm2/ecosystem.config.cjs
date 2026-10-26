// PM2 alternative to Docker. From the repo root, after `pnpm install && pnpm build`:
//   pm2 start deploy/pm2/ecosystem.config.cjs && pm2 save
//
// One instance (fork mode) comfortably serves several hundred concurrent guests. If you run
// more than one, set REDIS_URL *and* enable sticky sessions in Nginx (Socket.IO long-polling
// needs every request from a client to reach the same process).
const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'askbox-api',
      cwd: path.join(__dirname, '..', '..', 'apps', 'api'),
      script: 'dist/index.js',
      node_args: '--env-file=../../.env',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '512M',
      kill_timeout: 10000,
      env: {
        NODE_ENV: 'production',
        MIGRATIONS_DIR: './drizzle',
      },
      // Logs carry no IPs or question text (see README → Anonymity guarantees).
      time: true,
    },
  ],
};
