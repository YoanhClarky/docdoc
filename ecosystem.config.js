module.exports = {
  apps: [
    /**
     * PROD
     *
     * Une seule instance, volontairement : le limiteur de débit et le suivi des échecs de connexion
     * (server/lib/rate-limit.ts) gardent leur état en mémoire, donc plusieurs processus auraient chacun
     * leurs compteurs et les limites réelles seraient multipliées. Avant d'augmenter `instances`, passez
     * ce stockage sur PostgreSQL ou Redis.
     *
     * Les secrets (DATABASE_URL, AUTH_SECRET, MAIL_PASSWORD...) ne sont PAS ici : ils sont dans le
     * fichier .env du serveur, que Next.js lit au démarrage (voir docs/DEPLOYMENT.md).
     */
    {
      name: 'docdoc',
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3032',

      instances: 1,
      exec_mode: 'fork',
      watch: false,
      autorestart: true,
      max_memory_restart: '1G',
      min_uptime: '10s',
      max_restarts: 10,
      restart_delay: 4000,

      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: './logs/prod-error.log',
      out_file: './logs/prod-out.log',
      log_file: './logs/prod-combined.log',
      merge_logs: true,
      time: true,

      env: {
        NODE_ENV: 'production',
        PORT: 3032,
      },
    },
  ],
};
