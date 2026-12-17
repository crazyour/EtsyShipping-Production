// 4PX 全球直发服务 https://open.4px.com/v2/doc/detail?ids=53,57,96
import { fourpxBill } from "./carrier-sync.mjs";
import { createHash } from "node:crypto";
import { fail, required, str, postJson, officialLabel } from "./carrier-common.mjs";

export function fourpxUrl(credentials, method, version, body, timestamp = Date.now()) {
  const params = { app_key: credentials.appKey, format: "json", method, timestamp: String(timestamp), v: version };
  // Sign the exact UTF-8 body sent below. OAuth and language are excluded by the gateway.
  const prefix = Object.keys(params).sort().map((key) => key + params[key]).join("");
  const sign = createHash("md5").update(prefix + body + credentials.appSecret).digest("hex");
  const query = new URLSearchParams({ ...params, sign, language: "cn" });
  if (credentials.accessToken) query.set("access_token", credentials.accessToken);
  return credentials.apiBaseUrl + "?" + query;
}

function address(person, country) {
  return { first_name: person.recipient || person.sender, company: person.company, phone: person.phone,
    email: person.email, post_code: person.postal, country, state: person.state, city: person.city,
    district: [person.district, person.address2].filter(Boolean).join(" ") || undefined, street: person.address };
}

function createPayload(parcel, values) {
  const { warehouse, order, category, preset, customerNumber, country, origin, weight, total, currency, tax } = parcel;
  for (const [key, label] of [["sender", "发件人"], ["phone", "发件人电话"], ["city", "发件城市"], ["address", "发件地址"]])
    required(warehouse[key], label);
  const product = required(preset.productCode || preset.channel, "递四方产品代码");
  if (!["U", "P", "F"].includes(values.dutyType) || !["2", "3", "5"].includes(values.deliveryType) ||
      !["Y", "N"].includes(values.battery) || !["U", "Y", "N"].includes(values.domesticReturn) ||
      !["U", "Y", "N"].includes(values.overseasReturn)) throw fail(400, "请确认递四方税费、到仓方式、电池及退件选项。");
  const batteryType = values.battery === "Y" ? required(values.batteryType, "递四方电池类型代码") : undefined;
  const brand = str(values.brand) || "none";
  const declarations = parcel.declarations.map((item) => ({
    declare_product_name_cn: item.cn, declare_product_name_en: item.en, uses: item.usage, material: item.material,
    unit_net_weight: item.grams, declare_product_code_qty: item.qty, unit_declare_product: "PCS",
    origin_country: item.origin, country_export: origin, country_import: country,
    hscode_export: item.hs, hscode_import: item.hs, declare_unit_price_export: item.price, currency_export: currency,
    declare_unit_price_import: item.price, currency_import: currency, brand_export: brand, brand_import: brand,
    merchant_pid: category.euMPid || undefined, non_std_manufacturer_pid: category.euNsPid || undefined,
    std_manufacturer_pid: category.euSPid || undefined,
  }));
  return {
    ref_no: customerNumber, business_type: "BDS", duty_type: values.dutyType, cargo_type: "5",
    ...(/^IM\d{10}$/i.test(tax) ? { ioss_no: tax } : { vat_no: tax || undefined }),
    mid: category.manufacturerId || undefined, sales_platform: "Etsy", parcel_qty: 1,
    logistics_service_info: { logistics_product_code: product },
    return_info: { is_return_on_domestic: values.domesticReturn, is_return_on_oversea: values.overseasReturn },
    parcel_list: [{ weight, parcel_value: total, currency, include_battery: values.battery, battery_type: batteryType,
      declare_product_info: declarations }],
    is_insure: "N", sender: address(warehouse, origin), recipient_info: address(order, country),
    deliver_type_info: { deliver_type: values.deliveryType, warehouse_code: str(values.fourpxWarehouse) || undefined },
    deliver_to_recipient_info: { deliver_type: "HOME_DELIVERY" },
  };
}

export function fourpx(credentials, fetcher) {
  async function call(method, payload, version = "1.1.0") {
    const body = JSON.stringify(payload);
    const api = method === "tr.order.tracking.get" ? method : "ds.xms." + method;
    const url = fourpxUrl(credentials, api, version, body);
    const { result, rejected } = await postJson("fourpx", url, body, credentials, fetcher);
    if (String(result.result) !== "1" || (Array.isArray(result.errors) ? result.errors.length : result.errors)) throw rejected();
    return result.data;
  }
  const requestNo = (shipment) => shipment.live.fourpxTracking || shipment.live.customerNumber;
  return {
    async channels() {
      const rows = await call("logistics_product.getlist", { transport_mode: "1" }, "1.0.0");
      if (!Array.isArray(rows)) throw fail(422, "递四方未返回物流产品列表。");
      return rows.map((row) => ({ code: str(row.logistics_product_code), name: str(row.logistics_product_name_cn || row.logistics_product_name_en) }));
    },
    async create(parcel, values) {
      const row = await call("order.create", createPayload(parcel, values));
      if (!str(row?.ds_consignment_no) || (row.ref_no && row.ref_no !== parcel.customerNumber))
        throw fail(422, "递四方未返回匹配的委托单号，请先核对后台，勿重复提交。");
      const fourpxTracking = str(row["4px_tracking_no"]);
      return { provider: "fourpx", corpBillid: str(row.ds_consignment_no), customerNumber: parcel.customerNumber,
        fourpxTracking, tracking: str(row.logistics_channel_no) || fourpxTracking,
        lastMile: str(row.logistics_channel_no), carrier: str(row.logistics_channel_name) };
    },
    async routing(shipment) {
      const rows = await call("order.get", { request_no: requestNo(shipment) });
      const row = Array.isArray(rows) && rows.find((r) => r.consignment_info?.ds_consignment_no === shipment.live.corpBillid);
      const info = row?.consignment_info;
      if (!info || (info.ref_no && info.ref_no !== shipment.live.customerNumber)) throw fail(422, "递四方未返回匹配的委托单。");
      const lastMile = str(info.logistics_channel_no), fourpxTracking = str(info["4px_tracking_no"]);
      return { tracking: lastMile || shipment.tracking || fourpxTracking, lastMile, fourpxTracking,
        carrier: str(info.logistics_channel_name), chargeGrams: Number(row.parcel_confirm_info?.confirm_parcel_charge_weight) };
    },
    async trace(shipment) {
      const deliveryOrderNo = shipment.live.fourpxTracking || shipment.tracking;
      const data = await call("tr.order.tracking.get", { deliveryOrderNo }, "1.0.0");
      if (data?.deliveryOrderNo !== deliveryOrderNo) throw fail(422, "递四方轨迹单号不匹配。");
      return { carrier: str(data.serverName), lastMile: str(data.serverNum),
        scans: (data.trackingList || []).map((item) => ({
          time: [item.occurDatetime, item.timeZone].filter(Boolean).join(" "),
          location: item.occurLocation || item.city, text: item.trackingContent,
        })) };
    },
    async bill(shipment) {
      const raw = await call("order.getFreight", { request_no: requestNo(shipment) }, "1.0.0");
      if (!raw) return null;
      const row = typeof raw === "string" ? JSON.parse(raw) : raw;
      const ref = str(row.ref_no), code = str(row["4px_tracking_no"]);
      if ((ref && ref !== shipment.live.customerNumber) ||
          (code && shipment.live.fourpxTracking && code !== shipment.live.fourpxTracking) ||
          (!ref && !(code && code === shipment.live.fourpxTracking)))
        throw fail(422, "递四方费用单号不匹配。");
      if (str(row.total_fee) === "") return null;
      return fourpxBill(row);
    },
    async label(shipment) {
      const data = await call("label.get", { request_no: requestNo(shipment), response_label_format: "PDF" });
      return officialLabel("fourpx", data?.label_url_info?.logistics_label, fetcher);
    },
    async cancel(shipment) {
      await call("order.cancel", { request_no: requestNo(shipment), cancel_reason: "客户取消发货" }, "1.0.0");
    },
  };
}
