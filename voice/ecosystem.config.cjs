// PM2 keeps the voice server running, beside Resonant (`resonant`), and restarts it if it stops.
//   pm2 start voice/ecosystem.config.cjs && pm2 save
// install.ps1 makes voice/.venv; on Linux the Python is .venv/bin/python.
const path = require("node:path");
const win = process.platform === "win32";

module.exports = {
  apps: [
    {
      name: "resonant-voice",
      script: "serve.py",
      cwd: __dirname,
      interpreter: path.join(__dirname, ".venv", win ? "Scripts\\python.exe" : "bin/python"),
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 10,
      min_uptime: "60s",
      // Loading the models onto the card takes a minute or so.
      kill_timeout: 15000,
      time: true,
      env: { PYTHONUNBUFFERED: "1" },
    },
  ],
};
