import { app } from "./app.js";
import { tx, seed, close } from "./db.js";
import { advance } from "./commerce.js";
await seed();
const timer = setInterval(() => {
  tx(advance).catch(() => console.error("Order simulator failed"));
}, 2000);
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, host, () =>
  console.log("Twiggy ready at http://" + host + ":" + port),
);
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    clearInterval(timer);
    server.close(() => void close());
    server.closeAllConnections();
  });
