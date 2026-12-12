import fs from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const DEV_BASE = "/c++traderonline/";
const CERT_PATH = process.env.VITE_SSL_CERT ?? "C:/xampp/apache/conf/ssl.crt/server.crt";
const KEY_PATH = process.env.VITE_SSL_KEY ?? "C:/xampp/apache/conf/ssl.key/server.key";

function rootRedirectPlugin(): Plugin {
  return {
    name: "root-redirect-to-base",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/" || req.url === "/index.html") {
          res.writeHead(302, { Location: DEV_BASE });
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig(({ command }) => {
  const isDevServe = command === "serve" && !process.env.VITEST;
  const hasCerts = isDevServe && fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH);

  return {
    plugins: [react(), ...(isDevServe ? [rootRedirectPlugin()] : [])],
    base: isDevServe ? DEV_BASE : "./",
    server: {
      host: "0.0.0.0", // reachable from other devices on your network
      allowedHosts: ["secupgrade.com", "www.secupgrade.com", "localhost", "127.0.0.1"],
      ...(hasCerts
        ? {
            https: {
              cert: fs.readFileSync(CERT_PATH),
              key: fs.readFileSync(KEY_PATH),
            },
          }
        : {}),
      // xfwd passes on the visitor's address, which sign-up and login limits rely on.
      proxy: {
        "/api": { target: "http://127.0.0.1:3737", xfwd: true },
        "/c++traderonline/api": {
          target: "http://127.0.0.1:3737",
          xfwd: true,
          rewrite: (path) => path.replace(/^\/c\+\+traderonline/, ""),
        },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
    },
  };
});
