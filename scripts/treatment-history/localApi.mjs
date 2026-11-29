// Test-only: serves the real api/admin.js through a local Vite server.
export async function startLocalApp({ adminHandler, port = 5199, intercept }) {
  const { createServer } = await import("vite");
  const plugin = {
    name: "local-test-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, "http://localhost");
        if (intercept?.(url, res)) return;
        if (url.pathname !== "/api/admin") return next();
        let raw = "";
        for await (const chunk of req) raw += chunk;
        req.query = Object.fromEntries(url.searchParams);
        req.body = raw;
        req.headers.host = "localhost"; // the tenant map lists hosts without a port
        res.status = (code) => ((res.statusCode = code), res);
        res.json = (data) => {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(data));
        };
        await adminHandler(req, res);
      });
    },
  };
  const vite = await createServer({
    server: { host: "127.0.0.1", port, strictPort: true },
    plugins: [plugin],
  });
  await vite.listen();
}
