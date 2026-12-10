import { Express, Request, Response } from "express";
import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";

type RouteModule = Record<
  string,
  (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<globalThis.Response>
>;

function walkRoutes(dir: string, baseDir: string, out: Array<{ expressPath: string; filePath: string }> = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRoutes(full, baseDir, out);
    } else if (entry.name === "route.ts") {
      const rel = path.relative(baseDir, dir).replace(/\\/g, "/");
      const expressPath =
        "/" +
        rel
          .split("/")
          .map((seg) => (seg.startsWith("[") && seg.endsWith("]") ? `:${seg.slice(1, -1)}` : seg))
          .join("/");
      out.push({ expressPath, filePath: full });
    }
  }
  return out;
}

export function mountNextApiRoutes(app: Express, apiRootDir: string) {
  const routes = walkRoutes(apiRootDir, apiRootDir);
  // Sort static routes before dynamic :param routes
  routes.sort((a, b) => {
    const aDyn = a.expressPath.includes(":") ? 1 : 0;
    const bDyn = b.expressPath.includes(":") ? 1 : 0;
    return aDyn - bDyn || a.expressPath.localeCompare(b.expressPath);
  });

  for (const r of routes) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(r.filePath) as RouteModule;
    const mountPath = `/api${r.expressPath}`;

    for (const method of ["HEAD", "GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      const handler = mod[method];
      if (!handler) continue;

      app[method.toLowerCase() as "head" | "get" | "post" | "put" | "patch" | "delete"](
        mountPath,
        async (req: Request, res: Response) => {
          try {
            const origin = `${req.protocol}://${req.get("host") || "localhost:4000"}`;
            const url = new URL(req.originalUrl, origin);
            const headers = new Headers();
            for (const [k, v] of Object.entries(req.headers)) {
              if (typeof v === "string") headers.set(k, v);
              else if (Array.isArray(v)) headers.set(k, v.join(", "));
            }

            const hasBody = method !== "GET" && method !== "HEAD" && method !== "DELETE";
            const rawBody = hasBody && req.body && Buffer.isBuffer(req.body) ? req.body : undefined;
            const nextReq = new NextRequest(url, {
              method,
              headers,
              body: rawBody ? new Uint8Array(rawBody) : undefined,
            });

            const nextRes = await handler(nextReq, {
              params: Promise.resolve(req.params as Record<string, string>),
            });

            res.status(nextRes.status);
            nextRes.headers.forEach((value, key) => {
              if (key.toLowerCase() === "set-cookie") {
                res.append("Set-Cookie", value);
              } else {
                res.setHeader(key, value);
              }
            });

            const buf = Buffer.from(await nextRes.arrayBuffer());
            res.send(buf);
          } catch (err) {
            res.status(500).json({ error: (err as Error).message });
          }
        }
      );
    }
  }
  console.log(`Mounted ${routes.length} /api/v1/* routes.`);
}
