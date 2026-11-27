# Application scaffold

The application is split by responsibility:

- `server/` contains the Express API, authentication, persistence, webhooks,
  outbox worker, and WebSocket services. Its source is JavaScript under
  `server/src/`.
- `web/` contains the React/Vite frontend. Its source is JavaScript/JSX under
  `web/src/`.

Install dependencies from the project root and run each development server in
a separate terminal:

```sh
npm run scaffold:install
npm run scaffold:server
npm run scaffold:web
```

- `server/src/config.js` reads every setting from the environment, with the
  harness defaults, so it runs without a `.env` file.
- `server/src/db.js` and `server/src/redis.js` connect on first use.
- `web/vite.config.js` proxies `/api`, `/auth`, `/healthz` and `/ws` to the
  server, so the browser talks to one origin.
