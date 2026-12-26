module.exports = {
  apps: [
    {
      name: 'homeops-dev',
      cwd: __dirname,
      script: './node_modules/next/dist/bin/next',
      args: 'dev -p 9999',
      interpreter: 'node',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '1024M',
      // PM2 只负责本地开发常驻；生产运行完全由 Dokploy 管理。
      kill_timeout: 20000,
      listen_timeout: 15000,
      env: {
        NODE_ENV: 'development',
        APP_BACKGROUND_JOBS_ENABLED: 'false',
        PORT: '9999',
      },
    },
  ],
};
