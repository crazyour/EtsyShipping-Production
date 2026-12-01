import assert from "node:assert/strict";
import { createWorkspaceService, READ_SCRIPT, SAVE_SCRIPT, FILE_SCRIPT } from "../lib/shared-workspace.mjs";

// Deterministic Redis contract double: EVAL executes without yielding, just like atomic Redis Lua.
// This does not replace an integration check against the deployment's Upstash service.
export function sharedFixture() {
  const values = new Map(), expires = new Set();
  let offline = false;
  async function run([command, ...args]) {
    if (offline) throw Object.assign(new Error("测试云端暂不可用"), { status: 503 });
    if (command === "GET") return values.get(args[0]) ?? null;
    assert.equal(command, "EVAL");
    const [script, count] = args, keys = args.slice(2, 2 + count), argv = args.slice(2 + count);
    if (script === READ_SCRIPT) {
      if ((values.get(keys[1]) || "0") === argv[0]) return "";
      return values.get(keys[0]) || null;
    }
    if (script === FILE_SCRIPT) {
      const old = values.get(keys[0]);
      if (old && JSON.parse(old).sha256 !== argv[1]) return "conflict";
      if (!old) { values.set(keys[0], argv[0]); expires.add(keys[0]); }
      return "saved";
    }
    assert.equal(script, SAVE_SCRIPT);
    if (values.has(keys[2])) {
      const op = JSON.parse(values.get(keys[2]));
      return op.fingerprint !== argv[2] ? ["operation-conflict"] : ["saved", values.get(keys[0]), op.result];
    }
    if ((values.get(keys[1]) || "0") !== argv[0]) return ["conflict"];
    const kept = Number(argv[4]);
    if (keys.slice(3, 3 + kept).some((key) => !values.has(key))) return ["missing-file"];
    values.set(keys[0], argv[1]); values.set(keys[1], String(Number(argv[0]) + 1));
    for (const key of keys.slice(3, 3 + kept)) expires.delete(key);
    for (const key of keys.slice(3 + kept)) { values.delete(key); expires.delete(key); }
    values.set(keys[2], JSON.stringify({ fingerprint: argv[2], result: argv[3] }));
    return ["saved", argv[1], argv[3]];
  }
  const service = createWorkspaceService(run);
  return { service, values, expires, run, outage(value = true) { offline = value; } };
}

export async function routeWorkspace(context, fixture = sharedFixture()) {
  await context.route("**/api/workspace**", async (route) => {
    const request = route.request(), url = new URL(request.url());
    try {
      const result = request.method() === "GET"
        ? url.searchParams.has("file") ? await fixture.service.getFile(url.searchParams.get("file")) : await fixture.service.read(url.searchParams.get("since") ?? undefined)
        : url.searchParams.has("file") ? await fixture.service.putFile(request.postDataJSON()) : await fixture.service.mutate(request.postDataJSON(), "admin");
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(result) });
    } catch (e) { await route.fulfill({ status: e.status || 500, contentType: "application/json", body: JSON.stringify({ error: e.message }) }); }
  });
  return fixture;
}
export const exampleOrder = { store: "Test Shop", recipient: "Example Buyer", country: "US", city: "Seattle", postal: "98101",
  address: "100 Example Street", product: "Bookmark", quantity: 1, amount: 12, currency: "USD", stockStatus: "有货", sourceType: "pdf" };
