// /admin/upload — batched R2 writes through the binding. The bucket is a real
// in-memory Map store with the binding's put/get shape; the bodies include
// binary bytes to prove the base64 line format is lossless.
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/routes.js";
import { parseUploadBatch } from "../src/admin-upload.js";
import type { Env } from "../src/types.js";

class MemBucket {
  store = new Map<string, Uint8Array>();
  async put(key: string, body: Uint8Array) { this.store.set(key, body); }
  async get(key: string) { return this.store.has(key) ? { body: this.store.get(key) } : null; }
}

function makeEnv(bucket = new MemBucket()): Env {
  return { ADMIN_TOKEN: "s3cret", ARTIFACTS: bucket } as unknown as Env;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const line = (key: string, content: string) => JSON.stringify({ key, b64: b64(content) });

const post = (env: Env, body: string, qs = "?token=s3cret") =>
  dispatch(new Request(`https://local/admin/upload${qs}`, { method: "POST", body }), env, new URL(`https://local/admin/upload${qs}`));

describe("admin upload (batched R2 writes)", () => {
  it("401 without the admin token", async () => {
    const res = await post(makeEnv(), line("builds/b/x.json", "{}"), "");
    expect(res.status).toBe(401);
  });

  it("accepts the token in the Authorization header", async () => {
    const bucket = new MemBucket();
    const res = await dispatch(
      new Request("https://local/admin/upload", { method: "POST", headers: { authorization: "Bearer s3cret" }, body: line("builds/b/x.json", "{}") }),
      makeEnv(bucket),
      new URL("https://local/admin/upload"),
    );
    expect(res.status).toBe(200);
    expect(bucket.store.size).toBe(1);
  });

  it("401 on a wrong header token; the header outranks a stale ?token=", async () => {
    const wrong = await dispatch(
      new Request("https://local/admin/upload", { method: "POST", headers: { authorization: "Bearer nope" }, body: line("builds/b/x.json", "{}") }),
      makeEnv(),
      new URL("https://local/admin/upload"),
    );
    expect(wrong.status).toBe(401);

    const bucket = new MemBucket();
    const mixed = await dispatch(
      new Request("https://local/admin/upload?token=stale", { method: "POST", headers: { authorization: "Bearer s3cret" }, body: line("builds/b/x.json", "{}") }),
      makeEnv(bucket),
      new URL("https://local/admin/upload?token=stale"),
    );
    expect(mixed.status).toBe(200);
    expect(bucket.store.size).toBe(1);
  });

  it("is POST-only: GET finds no route and writes nothing", async () => {
    const bucket = new MemBucket();
    const res = await dispatch(new Request("https://local/admin/upload?token=s3cret"), makeEnv(bucket), new URL("https://local/admin/upload?token=s3cret"));
    expect(res.status).toBe(404);
    expect(bucket.store.size).toBe(0);
  });

  it("puts every object through the binding, binary-safe", async () => {
    const bucket = new MemBucket();
    const env = makeEnv(bucket);
    // non-ASCII text and control-range bytes: the line format must be lossless
    const html = "<html>\u00e9 \u4e2d\u6587</html>", chunk = '{"a":1}', raw = "\u0000\u0001 \u00ff\u00fe\u00ff\u00fe";
    const inputs = [["builds/b/site/vocab/index.html", html], ["builds/b/vim-2012/chunks/0001.json", chunk], ["builds/b/site/vocab/blob.bin", raw]] as const;
    const res = await post(env, inputs.map(([k, c]) => line(k, c)).join("\n"));
    expect(res.status).toBe(200);
    const body = await res.json() as { uploaded: number; bytes: number };
    expect(body.uploaded).toBe(3);
    expect(body.bytes).toBe(inputs.reduce((n, [, c]) => n + Buffer.byteLength(c), 0));
    for (const [k, c] of inputs) expect(Buffer.from(bucket.store.get(k)!).toString("utf8")).toBe(c);
  });

  it("refuses keys outside builds/ and path traversal", () => {
    expect(parseUploadBatch(line("other/x", "a"))).toMatch(/outside builds/);
    expect(parseUploadBatch(line("builds/../secrets", "a"))).toMatch(/outside builds/);
    expect(parseUploadBatch(line("builds//x", "a"))).toMatch(/outside builds/);
  });

  it("refuses malformed, empty and oversized batches", () => {
    expect(parseUploadBatch("not json")).toMatch(/malformed/);
    expect(parseUploadBatch("")).toMatch(/empty batch/);
    expect(parseUploadBatch(JSON.stringify({ key: "builds/b/x", content: "no b64" }))).toMatch(/missing b64/);
    const many = Array.from({ length: 2001 }, (_, i) => line(`builds/b/${i}`, "x")).join("\n");
    expect(parseUploadBatch(many)).toMatch(/more than 2000/);
  });

  it("writes nothing when the batch is rejected", async () => {
    const bucket = new MemBucket();
    const res = await post(makeEnv(bucket), [line("builds/b/ok.json", "{}"), line("etc/passwd", "x")].join("\n"));
    expect(res.status).toBe(400);
    expect(bucket.store.size).toBe(0);
  });
});
