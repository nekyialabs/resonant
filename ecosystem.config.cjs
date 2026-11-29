// PM2 keeps Resonant running and restarts it if it crashes.
//   npm run build && pm2 start ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [
    {
      name: "resonant",
      script: "dist/server/index.js",
      cwd: __dirname,
      // Windows: run the script with node directly instead of through a shell.
      interpreter: "node",
      autorestart: true,
      restart_delay: 3000,
      max_restarts: 20,
      min_uptime: "10s",
      kill_timeout: 5000,
      time: true,
      env: { NODE_ENV: "production" },
    },
  ],
};
