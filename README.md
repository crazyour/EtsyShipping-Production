# EtsyShipping · PDF 订单工作台

订单来源改为半自动 PDF 导入：上传 PDF → Python 读取文字和商品图 → 直接调用 OpenAI Responses API → 程序校验 → 人工核对保存。无需 Etsy 应用、OAuth 授权或 AI Gateway。

## 日常使用

1. 用站点管理员账号登录，进入「上传 PDF」。选择或拖入文件后自动提取。每批最多 10 份，每份最多 3 MB / 30 页。
2. 逐笔点击「核对并保存」。检查收货地址、每条商品的 SKU、数量、销售单价、商品图片及订单总额。可修改字段、增加或删除商品、重新选择图片，并展开原文核对。
3. 勾选已核对后保存。订单进入「我的订单」，以卡片显示；点击打开完整地址、商品/申报资料、物流和备注详情。
4. 在详情里为每条商品绑定内部 SKU，确认复核后继续选择物流、仓库、打印和人工回填。

PDF 文字会发送给 OpenAI；商品图片在 Python 中导出，模型仅接收图片编号、页码和坐标，不接收图片像素。没有可读文字的扫描页会明确报错，当前不包含 OCR。PDF 原文属于数据，不能改变提取指令。

## 数据与原有业务边界

- 订单与业务资料保存在当前浏览器的 localStorage；原 PDF 与商品图片保存在 IndexedDB。**本次没有新增云端订单数据库或跨设备同步。** 同一浏览器的工作区由本站使用者共享；清除站点数据会丢失资料。
- JSON 备份含订单与原文、图片引用，**不包含 PDF/图片二进制**。请另行保留原 PDF；订单详情可下载浏览器保存的原文件。
- 原有订单不自动删除。导入订单标记为真实 PDF 来源，演练样例仍保留原标记。
- 同一店铺 + 平台订单号不能重复保存。全部订单已保存的相同 PDF 再次上传，会跳过模型调用；只保存部分订单时可以重新提取剩余内容。
- 礼品页和订单明细页交给模型合并，数量/金额校验发现冲突时提示人工确认；不假定一页就是一单。
- 现有物流制单、追踪和仓库交运仍是演练流程，产生 `DEMO` 单号，不会自动购买面单或寄递。保留 Etsy 人工回填记录功能；没有 Etsy API 调用，也不能把演练单号填写到真实订单。
- 原生产服务器的账号和只读数据接口继续保留；PDF 导入在站点管理员工作区使用。

## 模型与校验

默认 `gpt-6-luna`，备用 `gpt-6.2-sol`，通过环境变量可更换。全量文字和位置元数据发送到固定地址 `https://api.openai.com/v1/responses`，开启严格 JSON Schema，设置 `store: false`。

校验覆盖订单重复、商品正整数数量、SKU/订单号/邮编原文匹配、商品合计、折扣、税费/运费和总额，以及图片编号和来源页匹配。确认为提取冲突时最多重试一次备用模型；备用失败则保留首次结果和提示。原文件本身缺字段不反复调用模型。

校验通过不代表地址和图片必然正确，保存仍需人工核对。拒绝回答、响应不完整、损坏/加密 PDF、超限文件、缺少密钥、额度不足均显示明确错误，不生成假的订单结果。超限不静默截断文字。

## 环境配置

在 Vercel 项目设置中保存服务端环境变量，再重新部署。不要把密钥写入网页、Git 或聊天。

| 变量 | 用途 |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI API 密钥，PDF 提取必需 |
| `OPENAI_ORDER_MODEL` | 可选，默认 `gpt-6-luna` |
| `OPENAI_ORDER_FALLBACK_MODEL` | 可选，默认 `gpt-6.2-sol`；设为空字符串可关闭备用模型 |
| `SITE_ADMIN_USERNAME` | 站点管理员用户名，默认 `admin` |
| `SITE_ADMIN_PASSWORD` | 站点管理员密码，沿用已有配置 |
| `SITE_SESSION_SECRET` | 随机 32 字节的 Base64 密钥，用于管理员会话校验 |
| `UPSTASH_REDIS_REST_URL` | 现有 Upstash REST 根地址，用于会话和登录限流 |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash 读写令牌 |
| `SITE_PUBLIC_ORIGIN` | 正式网站 HTTPS 源地址，不带末尾斜杠 |
| `ETSY_SERVER_URL` | 可选，原物流生产服务器根地址，与 Etsy 平台 API 无关 |

已有 `ETSY_CONFIG_ENCRYPTION_KEY` 可作为 `SITE_SESSION_SECRET` 的兼容来源，不需要立即更换。Etsy 平台 API 凭据、授权和同步代码已经移除；历史 Redis 中的旧配置数据不会被代码主动删除。

管理员权限由服务端 15 分钟 HttpOnly 会话验证。Python 提取接口和 Node 状态接口验证同一会话；退出、到期、更换密码会失效。浏览器演练身份和原服务器普通账号不能调用付费提取。Redis 不可用时停止处理，不降级为无鉴权。登录保留跨实例限流。

## 本地运行

需要 Node.js 22.16+（支持 `process.loadEnvFile`，推荐当前 LTS）、Python 3.12+。

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

将上述环境变量填写到 Git 忽略的 `.env.local`，再运行：

```sh
PYTHON_BIN=.venv/bin/python npm start
```

打开 http://127.0.0.1:4188 。本地未配置管理员时仍可使用原演练入口查看业务页面，但不会调用 GPT。本地 Node 服务以 stdin 调用 Python；Vercel 则直接运行 `api/pdf_extract.py` Python Function。

## Vercel 部署

保留现有项目、`dist` 静态输出和 `/api/bridge`；新增 `/api/pdf_extract`。Python 依赖位于根目录 `requirements.txt`，函数执行上限 240 秒。当前文件上限 3 MB，可直接以 PDF 请求体上传，无需把二进制塞进 JSON。

构建执行 JavaScript 语法与单元检查。Python 测试需在有解析依赖的环境中单独运行。部署后用有效管理员账号上传一份测试订单，确认模型权限、账户余额及实际提取结果。

## 验证

```sh
npm run build
npm run test:python
```

浏览器回归：

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/browser-flow.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/pdf-browser.mjs
```

Python 用合成 PDF 测试真实文字/图片提取，用模拟 OpenAI 响应验证 JSON、校验和备用模型；浏览器测试模拟 API 响应，不消耗模型额度。真实模型准确率与费用需要在配置密钥后另行测量。
