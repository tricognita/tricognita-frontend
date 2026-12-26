/**
 * Minimal in-process Upstash-REST-compatible server for tests. Speaks just
 * enough of the protocol (a JSON command array in the request body, `{result}`
 * out) for GET / SET / DEL / INCR / HSET / SADD, with controllable latency and failures.
 * Real HTTP, real @upstash/redis client: nothing in lib/users.ts is mocked.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeUpstash {
  url: string;
  token: string;
  data: Map<string, string>;
  /** Delay added to every response, ms. */
  latencyMs: number;
  /** Fail the next N requests with HTTP 500. */
  failNext: number;
  /** Fail every request while true (simulates an outage). */
  down: boolean;
  /** Count of commands seen, by command name. */
  calls: Record<string, number>;
  close(): Promise<void>;
}

export async function startFakeUpstash(): Promise<FakeUpstash> {
  const data = new Map<string, string>();
  const state = { latencyMs: 0, failNext: 0, down: false, calls: {} as Record<string, number> };
  const token = "test-token";
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      if (state.latencyMs) await new Promise((r) => setTimeout(r, state.latencyMs));
      if (state.down || state.failNext > 0) {
        if (state.failNext > 0) state.failNext--;
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "simulated outage" }));
        return;
      }
      const run = (cmd: string[]): unknown => {
        const name = String(cmd[0]).toUpperCase();
        state.calls[name] = (state.calls[name] ?? 0) + 1;
        if (name === "GET") return data.get(cmd[1]) ?? null;
        if (name === "SET") { data.set(cmd[1], cmd[2]); return "OK"; }
        if (name === "DEL") return data.delete(cmd[1]) ? 1 : 0;
        if (name === "INCR") { const n = Number(data.get(cmd[1]) ?? 0) + 1; data.set(cmd[1], String(n)); return n; }
        if (name === "HSET" || name === "SADD") { data.set(cmd[1], JSON.stringify(cmd.slice(2))); return 1; }
        return null;
      };
      const parsed = JSON.parse(body) as string[] | string[][];
      // The client auto-pipelines: POST /pipeline with an array of commands.
      const out = Array.isArray(parsed[0])
        ? (parsed as string[][]).map((c) => ({ result: run(c) }))
        : { result: run(parsed as string[]) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const fake = {
    url: `http://127.0.0.1:${port}`,
    token,
    data,
    get latencyMs() { return state.latencyMs; }, set latencyMs(v) { state.latencyMs = v; },
    get failNext() { return state.failNext; }, set failNext(v) { state.failNext = v; },
    get down() { return state.down; }, set down(v) { state.down = v; },
    calls: state.calls,
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
  return fake as FakeUpstash;
}
