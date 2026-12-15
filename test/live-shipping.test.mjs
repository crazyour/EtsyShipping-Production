import test from "node:test";
import assert from "node:assert/strict";
import { sharedFixture, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace } from "../dist/workspace-sharing.js";
import { workspacePrefix } from "../lib/shared-workspace.mjs";
import { createLogisticsConfigService } from "../lib/logistics-config.mjs";
import { createLiveShippingService } from "../lib/live-shipping.mjs";
import { prepareTakesendOrder, parseTakesendCreated } from "../lib/takesend-k5.mjs";

function fixture(fetcher) {
  const base = sharedFixture();
  const run = async ([command, ...args] = []) => {
    if (command === "SET") {
      if (args[2] === "NX" && base.values.has(args[0])) return null;
      base.values.set(args[0], args[1]);
      return "OK";
    }
    if (command === "DEL") { base.values.delete(args[0]); return 1; }
    return base.run([command, ...args]);
  };
  const data = emptyWorkspace();
  data.orders.push({ ...exampleOrder, id: "ORD-LIVE", number: "ZY-LIVE-1", status: "待选物流",
    craftCategory: "未分类", sku: "BM-01", phone: "15551234567", state: "WA" });
  data.warehouses[1] = { ...data.warehouses[1], sender: "Sender", address: "1 Shipping Road",
    phone: "123456789", postal: "200000" };
  data.presets.push({ id: "P-LIVE", name: "美国专线", provider: "其他", providerName: "泰嘉物流",
    channel: "USEX6", enabled: true });
  data.customsCategories.push({ id: "C-LIVE", name: "书签", englishName: "Brass bookmark",
    hsCode: "830629", material: "Brass", usage: "Decoration", value: 12, currency: "USD", enabled: true });
  base.values.set(`${workspacePrefix()}:data`, JSON.stringify(data));
  const shipmentValues = { preset: "P-LIVE", warehouse: "上海仓", weight: 100, customsCategoryId: "C-LIVE" };
  return { ...base, run, data, shipmentValues, service: createLiveShippingService(run, fetcher) };
}

test("泰嘉请求包含已有收发件、渠道和申报资料，不拦截仓库国家或地址格式", () => {
  const f = fixture();
  const body = prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body;
  assert.equal(body.OrderDatas[0].ChannelCode, "USEX6");
  assert.equal(body.OrderDatas[0].Recipient.Tel, "15551234567");
  assert.equal(body.OrderDatas[0].Sender.Country, "CN");
  assert.equal(body.OrderDatas[0].OrderItems[0].Price, "12.00");
  assert.equal(body.OrderDatas[0].TotalWeight, "0.100");
  f.data.warehouses[1].country = "中国";
  assert.equal(prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body.OrderDatas[0].Sender.Country, "中国");
  f.data.warehouses[1].address = "演练地址";
  assert.equal(prepareTakesendOrder(f.data, "ORD-LIVE", f.shipmentValues, { clientId: "CID", authToken: "TOKEN" }).body.OrderDatas[0].Sender.Addres, "演练地址");
});

test("只有泰嘉明确成功并返回公司单号才确认正式下单", () => {
  assert.deepEqual(parseTakesendCreated({ statusCode: "success", returnDatas: [{ statusCode: "success", customerNumber: "A", corpBillid: "CORP1", trackNumber: "TR1" }] }, "A"),
    { corpBillid: "CORP1", tracking: "TR1", customerNumber: "A" });
  assert.throws(() => parseTakesendCreated({ statusCode: "success", returnDatas: [] }, "A"), /无法确认/);
});

test("正式下单只发送一次，回写真实单号并保留幂等结果", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  try {
    let calls = 0;
    let carrierRaw;
    const f = fixture(async (url, options) => {
      calls++;
      assert.equal(url, "http://k5.takesend.com:8180/PostInterfaceService?method=createOrder");
      const request = JSON.parse(options.body);
      assert.equal(request.Verify.Clientid, "CID");
      carrierRaw = JSON.stringify({ statusCode: "success", returnDatas: [{ statusCode: "success",
        customerNumber: request.OrderDatas[0].CustomerNumber, corpBillid: "CORP1", trackNumber: "TR1" }] }, null, 2);
      return new Response(carrierRaw, { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    const first = await f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin");
    const second = await f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin");
    assert.equal(calls, 1);
    assert.equal(first.carrierResponse, carrierRaw);
    assert.equal(first.shipmentId, second.shipmentId);
    const saved = JSON.parse(f.values.get(`${workspacePrefix()}:data`));
    assert.equal(saved.shipments[0].tracking, "TR1");
    assert.equal(saved.shipments[0].live.corpBillid, "CORP1");
    assert.equal(saved.inventory.find((row) => row.sku === "BM-01").quantity, 99);
    assert.equal(saved.shipments[0].events[0].text, "已向泰嘉正式提交订单");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("缺少 SKU、报关品类和仓库资料时仍请求泰嘉并记录其成功响应", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 10).toString("base64");
  try {
    let calls = 0;
    const f = fixture(async (_url, options) => {
      calls++;
      const request = JSON.parse(options.body);
      assert.equal(request.OrderDatas[0].OrderItems[0].Sku, "");
      assert.equal(request.OrderDatas[0].OrderItems[0].Price, "");
      assert.equal(request.OrderDatas[0].Sender.Name, "");
      assert.equal(request.OrderDatas[0].TotalWeight, "");
      return new Response(JSON.stringify({ statusCode: "success", returnDatas: [{ statusCode: "success",
        customerNumber: request.OrderDatas[0].CustomerNumber, corpBillid: "CORP-NO-SKU", trackNumber: "" }] }), { status: 200 });
    });
    f.data.orders[0].items = [{ title: "未建档商品", sku: "", quantity: 1 }];
    f.data.orders[0].sku = "";
    f.data.customsCategories = [];
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    const result = await f.service.create({ orderId: "ORD-LIVE", values: { preset: "P-LIVE", warehouse: "", weight: "", customsCategoryId: "", fee: "-5" } }, "admin");
    assert.equal(calls, 1);
    assert.equal(result.corpBillid, "CORP-NO-SKU");
    const saved = JSON.parse(f.values.get(`${workspacePrefix()}:data`));
    assert.equal(saved.orders[0].stockStatus, "缺货");
    assert.equal(saved.shipments[0].customsDeclaration, undefined);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉超时后锁定该订单，防止用户重试造成双单", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  const oldLive = process.env.TAKESEND_LIVE_ENABLED;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
  process.env.TAKESEND_LIVE_ENABLED = "1";
  try {
    let calls = 0;
    const f = fixture(async () => { calls++; throw new Error("timeout"); });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), /结果未知/);
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), /勿重复提交/);
    assert.equal(calls, 1);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
    if (oldLive === undefined) delete process.env.TAKESEND_LIVE_ENABLED;
    else process.env.TAKESEND_LIVE_ENABLED = oldLive;
  }
});

test("泰嘉接口 HTTP 错误保留完整原始返回且请求不会重复发送", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  try {
    let calls = 0;
    const carrierRaw = '{\n  "message": "产品渠道未开通；Token=TOKEN"\n}';
    const f = fixture(async () => {
      calls++;
      return new Response(carrierRaw, { status: 400 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), (error) => {
      assert.match(error.message, /泰嘉接口 HTTP 400/);
      assert.equal(error.carrierResponse, carrierRaw);
      return true;
    });
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), /勿重复提交/);
    assert.equal(calls, 1);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉业务错误保留完整原始返回", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
  try {
    const carrierRaw = '{\n "statusCode":"error", "message":"渠道错误 <原文>"\n}';
    const f = fixture(async () => new Response(carrierRaw, { status: 200 }));
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    await assert.rejects(f.service.create({ orderId: "ORD-LIVE", values: f.shipmentValues }, "admin"), (error) => {
      assert.equal(error.carrierResponse, carrierRaw);
      return true;
    });
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("官方面单经服务端下载，且只能取泰嘉可信域名的 PDF", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  try {
    const requests = [];
    const f = fixture(async (url, options) => {
      requests.push(String(url));
      if (String(url).includes("method=printOrderLabel")) {
        assert.equal(JSON.parse(options.body).CorpBillidDatas[0].CorpBillid, "CORP1");
        return new Response(JSON.stringify({ statusCode: "success", url: "http://k5.takesend.com:8180/labels/CORP1.pdf" }), { status: 200 });
      }
      return new Response("%PDF-1.4\nfixture", { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
      live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    const label = await f.service.label("SHP-LIVE");
    assert.equal(label.type, "application/pdf");
    assert.deepEqual(requests, [
      "http://k5.takesend.com:8180/PostInterfaceService?method=printOrderLabel",
      "http://k5.takesend.com:8180/labels/CORP1.pdf",
    ]);
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});

test("泰嘉追踪号稍后生成时可安全刷新并回写", async () => {
  const old = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 10).toString("base64");
  try {
    const f = fixture(async (url, options) => {
      assert.match(String(url), /method=searchOrderTracknumber$/);
      assert.equal(JSON.parse(options.body).CorpBillidDatas[0].CorpBillid, "CORP1");
      return new Response(JSON.stringify({ statusCode: "success", returnDatas: [{
        statusCode: "success", corpBillid: "CORP1", trackNumber: "TRACK-LATER",
      }] }), { status: 200 });
    });
    await createLogisticsConfigService(f.run).save("takesend", { clientId: "CID", authToken: "TOKEN", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    f.data.shipments.push({ id: "SHP-LIVE", orderId: "ORD-LIVE", events: [], weight: 100, fee: 0,
      warehouse: "上海仓", tracking: "", live: { provider: "takesend", corpBillid: "CORP1" } });
    f.values.set(`${workspacePrefix()}:data`, JSON.stringify(f.data));
    const result = await f.service.refreshTracking("SHP-LIVE", "admin");
    assert.equal(result.tracking, "TRACK-LATER");
    assert.equal(JSON.parse(f.values.get(`${workspacePrefix()}:data`)).shipments[0].tracking, "TRACK-LATER");
  } finally {
    if (old === undefined) delete process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY;
    else process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = old;
  }
});
