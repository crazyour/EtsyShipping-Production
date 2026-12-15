const fail = (status, message) => Object.assign(new Error(message), { status });
const str = (value) => String(value ?? "").trim();
const required = (value, label) => {
  const result = str(value);
  if (!result) throw fail(400, `真实打单前请填写${label}。`);
  return result;
};

export function takesendEndpoint(base, method) {
  const url = new URL(base);
  if (url.origin !== "http://k5.takesend.com:8180" || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw fail(400, "泰嘉正式 API 地址必须是已核准的 http://k5.takesend.com:8180 根地址。");
  return `${url.origin}/PostInterfaceService?method=${method}`;
}

export function prepareTakesendOrder(data, orderId, values, credentials) {
  const order = data.orders.find((row) => row.id === orderId && !row.archived);
  const preset = data.presets.find((row) => row.id === values.preset && row.enabled);
  const warehouse = data.warehouses.find((row) => row.name === values.warehouse && row.enabled) || {};
  const category = data.customsCategories.find((row) => row.id === values.customsCategoryId && row.enabled) || {};
  if (!order || order.status !== "待选物流") throw fail(400, "请先完成订单复核，且同一订单只能正式下单一次。");
  if (!preset || (preset.provider === "其他" ? preset.providerName : preset.provider) !== "泰嘉物流") throw fail(400, "请选择泰嘉物流的已启用产品。");
  const channel = str(preset.channel);
  const weight = str(values.weight) ? Number(values.weight) : NaN;
  const country = str(order.country).toUpperCase();
  const senderCountry = str(warehouse.country).toUpperCase();
  const items = order.items?.length ? order.items : [{ sku: order.sku, quantity: order.quantity, title: order.product }];
  const orderItems = items.map((item) => {
    const sku = data.skus.find((row) => row.code === item.sku && row.enabled) || {};
    const price = Number(sku.value || category.value), singleWeight = Number(sku.weight);
    const currency = str(sku.currency || category.currency);
    return {
      Sku: str(item.sku || sku.code), Cnname: str(category.name),
      Enname: str(sku.englishName || category.englishName || item.title),
      Price: Number.isFinite(price) ? price.toFixed(2) : "",
      SingleWeight: Number.isFinite(singleWeight) ? (singleWeight / 1000).toFixed(3) : "",
      Num: str(item.quantity), Money: currency, Unit: "PCS",
      CustomsCode: str(sku.hsCode || category.hsCode),
      Origin: str(sku.origin), Texture: str(sku.material || category.material),
      Application: str(sku.usage || category.usage),
    };
  });
  const completeValue = orderItems.every((item) => item.Price && Number.isFinite(Number(item.Num)));
  const body = {
    Verify: { Clientid: required(credentials.clientId, "泰嘉客户编码"), Token: required(credentials.authToken, "泰嘉 API 验证码") },
    OrderType: "1",
    OrderDatas: [{
      CustomerNumber: required(order.number, "业务单号"), ChannelCode: channel, CountryCode: country,
      TotalWeight: Number.isFinite(weight) ? (weight / 1000).toFixed(3) : "",
      TotalValue: completeValue ? orderItems.reduce((sum, item) => sum + Number(item.Price) * Number(item.Num), 0).toFixed(2) : "",
      Number: "1", Note: str(order.notes).slice(0, 200),
      Recipient: {
        Name: str(order.recipient), Addres1: str(order.address),
        Addres2: str(order.address2), Tel: str(order.phone),
        Province: str(order.state || order.district),
        City: str(order.city), Post: str(order.postal), Email: str(order.email),
      },
      Sender: {
        Name: str(warehouse.sender),
        Addres: str(warehouse.address),
        Tel: str(warehouse.phone),
        Post: str(warehouse.postal),
        City: str(warehouse.city), Country: senderCountry,
      },
      OrderItems: orderItems,
    }],
  };
  return { order, preset, warehouse, category, body };
}

export async function callTakesend(base, method, body, fetcher = fetch) {
  const unknown = method === "createOrder"
    ? "泰嘉请求结果未知，请在泰嘉后台核对业务单号，勿重复提交。"
    : "泰嘉面单接口暂不可用，请稍后重试。";
  let response;
  try {
    response = await fetcher(takesendEndpoint(base, method), {
      method: "POST", headers: { "Content-Type": "application/json;charset=UTF-8" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw fail(502, unknown);
  }
  let result;
  let raw;
  try {
    if (Number(response.headers.get("content-length") || 0) > 1_000_000) throw new Error();
    raw = await response.text();
    if (raw.length > 1_000_000) throw new Error();
  } catch { throw fail(502, unknown); }
  try { result = JSON.parse(raw); } catch { /* Keep the vendor's text response for diagnosis. */ }
  const token = str(body?.Verify?.Token);
  const clientId = str(body?.Verify?.Clientid);
  const redact = (value) => {
    let safe = String(value || "");
    if (token) safe = safe.replaceAll(token, "[密钥已隐藏]");
    if (clientId) safe = safe.replaceAll(clientId, "[客户编码已隐藏]");
    return safe;
  };
  const vendorDetail = () => {
    const row = Array.isArray(result?.returnDatas) ? result.returnDatas[0] : null;
    const detail = [row?.message, result?.message, result?.msg, result?.error]
      .find((value) => typeof value === "string" && value.trim()) || raw;
    return redact(detail).trim().slice(0, 500) || "未返回可读错误内容";
  };
  if (!response.ok) throw fail(502, `泰嘉接口 HTTP ${response.status}：${vendorDetail()}`);
  if (!result || typeof result !== "object")
    throw fail(502, `泰嘉接口返回非 JSON：${vendorDetail()}`);
  for (const row of [result, ...(Array.isArray(result.returnDatas) ? result.returnDatas : [])])
    if (row && typeof row === "object")
      for (const key of ["message", "msg", "error"])
        if (typeof row[key] === "string") row[key] = redact(row[key]);
  return result;
}

export function parseTakesendCreated(result, customerNumber) {
  const row = Array.isArray(result?.returnDatas) ? result.returnDatas.find((item) => str(item.customerNumber) === customerNumber) : null;
  const detail = str(row?.message || result?.message || result?.msg || result?.error).slice(0, 200);
  if (result?.statusCode === "error" || row?.statusCode === "error")
    throw fail(422, `泰嘉拒绝下单：${detail || "请核对渠道和地址资料"}`);
  if (result?.statusCode !== "success" || row?.statusCode !== "success" || !str(row.corpBillid))
    throw fail(502, `泰嘉返回结果无法确认${detail ? `：${detail}` : ""}，请在泰嘉后台核对业务单号，勿重复提交。`);
  return { corpBillid: str(row.corpBillid).slice(0, 100), tracking: str(row.trackNumber).slice(0, 100), customerNumber };
}
