import test from "node:test";
import assert from "node:assert/strict";
import { parseEcbRates } from "../api/exchange-rates.js";
import { orderProfit, profitInputs, yuan } from "../dist/order-profit.js";
import { sharedFixture, exampleOrder } from "./shared-fixture.mjs";

const order = { id: "O", amount: 108, orderTotal: 118, tax: 10, currency: "USD" };
const shipment = (freight, currency = "CNY") => ({
  orderId: "O", live: { provider: "takesend" }, fee: 88, carrierSync: {
    bill: { freight, currency, total: "123.00" },
  },
});

test("欧洲央行欧元基准换算人民币，拒绝缺失人民币的响应", () => {
  const data = parseEcbRates(`<Cube time='2026-12-16'><Cube currency='USD' rate='1.20'/>
    <Cube currency="CNY" rate="7.80"/><Cube currency="JPY" rate="150"/></Cube>`);
  assert.equal(data.date, "2026-12-16");
  assert.deepEqual(data.rates, { EUR: "7.80000000", USD: "6.50000000", CNY: "1.00000000", JPY: "0.05200000" });
  assert.throws(() => parseEcbRates("<Cube time='2026-12-16'/>"), /不完整/);
});

test("按税前收款核算，汇率可锁定，多包裹按原币运费换算并排除已取消、演练和其他订单", () => {
  const shipments = [shipment("28.395"), shipment("5", "GBP"),
    { ...shipment("99"), status: "已取消" }, { ...shipment("11"), orderId: "OTHER" }, { ...shipment("22"), live: null }];
  const result = orderProfit({ ...order, profitInputs: profitInputs({
    rates: { USD: "7.05" }, cost: "200", freight: "88",
  }) }, shipments, { USD: "9", GBP: "8.70" });
  assert.equal(yuan(result.income), "¥761.40");
  assert.equal(yuan(result.shipping), "¥71.90");
  assert.equal(yuan(result.profit), "¥489.50");
  assert.equal(yuan(orderProfit({ ...order, currency: "CNY", profitInputs: { received: "99", cost: "100", freight: "0" } }, []).profit), "−¥1.00");
});

test("缺汇率、成本或真实运费时不算利润，零成本与零运费有效，手填运费由完整账单替代", () => {
  const incomplete = { orderId: "O", live: { provider: "takesend" }, fee: 100 };
  assert.deepEqual(orderProfit(order, [incomplete]).missing, ["汇率", "运费", "成本"]);
  const saved = { ...order, profitInputs: profitInputs({ received: "1.00", rates: { USD: "7" }, cost: "0", freight: "2" }) };
  assert.equal(orderProfit(saved, [shipment("3.00"), incomplete]).profit, 500n);
  assert.equal(orderProfit(saved, [shipment("0.00")]).profit, 700n);
  assert.equal(orderProfit(saved, [shipment("22", "JPY")]).profit, null);
  assert.equal(orderProfit({ ...order, profitInputs: { cost: "0" } }, [incomplete], { USD: "7" }).profit, null);
  assert.equal(yuan(100000001n), "¥1,000,000.01");
});

test("成本和汇率跨工作区保存，输入校验失败不覆盖，支持清空", async () => {
  const f = sharedFixture();
  const mutate = async (action, args) => f.service.mutate({ action, args, operationId: crypto.randomUUID(),
    revision: (await f.service.read()).data.revision }, "admin");
  const { result: id } = await mutate("saveOrder", [exampleOrder]);
  const saved = await mutate("saveOrderProfit", [id, { cost: "15.50", received: "32", rates: { USD: "7.23" } }]);
  assert.equal(saved.data.orders[0].status, "待复核");
  assert.equal(saved.data.orders[0].amount, 12);
  for (const values of [{ cost: "-1" }, { cost: "1.005" }, { rates: { USD: "0" } }, { freight: "a" }, { rates: { USD: "NaN" } }])
    await assert.rejects(mutate("saveOrderProfit", [id, values]), /金额|汇率/);
  assert.equal((await f.service.read()).data.orders[0].profitInputs.cost, "15.50");
  await mutate("saveOrderProfit", [id, { cost: "", rates: {} }]);
  assert.deepEqual((await f.service.read()).data.orders[0].profitInputs, { rates: {} });
});
