# EtsyShipping · PDF 订单工作台

订单来源改为半自动 PDF 导入：上传 PDF → Python 读取文字和商品图 → 直接调用 OpenAI Responses API → 程序校验 → 人工核对保存。无需 Etsy 应用、OAuth 授权或 AI Gateway。

## 日常使用

1. 用站点管理员账号登录，进入「上传 PDF」。选择或拖入文件后自动提取。每批最多 10 份，每份最多 3 MB / 30 页。
2. 逐笔点击「核对并保存」。检查收货地址、每条商品的 SKU、数量、销售单价、商品图片及订单总额。可修改字段、增加或删除商品、重新选择图片，并展开原文核对。如系统中已有相同平台订单号，弹窗提供「继续创建」和「取消」；取消时不记录本次上传，只有用户主动选择继续后才允许保存重复订单。
3. 勾选已核对后保存。订单进入「我的订单」，以卡片显示；点击打开完整地址、商品/申报资料、物流和备注详情。
   PDF 订单的业务单号使用 `ETSY-原订单号`（例如 `ETSY-4250519172`），保留前导零；修改原订单号时同步更新，不重复添加已有的 ETSY 前缀。历史 PDF 订单在读取时自动更新，下一次保存工作区时持久化，不改变原订单号、订单 ID、状态及关联记录。未提取到订单号时保留备用业务编号，补填后自动采用上述格式。
   礼品留言是固定的可选字段：PDF 有留言时自动带入，没有时可留空或手动填写；详情始终显示，并随订单保存、同步、打印和 CSV 导出，保留原文及换行。
   每件商品的规格与定制内容分别保存：规格（`variation`）记录尺寸、颜色、材质等属性；定制内容（`customization`）记录刻字、姓名等个性化要求，与礼品留言独立。新 PDF 提取、核对编辑、订单详情、发货摘要、仓库任务详情及订单打印均分开显示，支持原文换行；缺失时可留空。历史订单已有的混合文字保留在原规格字段，不自动猜测或删除，可编辑拆分；拣货单展示前两张图片及各自对应的关键信息。
4. SKU 为可手动填写的可选字段，订单编辑与详情复核均可直接输入，不需要先建立商品资料或从下拉菜单选择。PDF 有 SKU 时自动填入，能唯一匹配已启用的商品资料时使用对应内部 SKU，否则保留 PDF 原 SKU，之后可手动修改；没有 SKU 可留空，单笔和批量复核均不强制填写。确认复核后继续选择物流、仓库、打印和人工回填。仅所有商品均有有效重量资料时自动合计重量；否则在制单时填写包裹重量。
5. 删除不需要的订单：在「我的订单」卡片或详情中，或「待选择物流」的待处理列表/订单摘要中点击「删除订单」，核对订单号后确认。会永久移除云端共享订单、关联物流/仓库/回填记录及不再共用的附件；其他订单共用的 PDF 和图片保留。删除后可重新导入。
6. 仓库拣货单显示前两张已关联的商品图片，两组商品纵向排列；每张图片右侧显示对应的商品名称、数量、SKU、规格/尺寸和定制内容，不显示订单号、地址或礼品留言。屏幕预览使用紧凑的 200px 图片，A4 打印保持 72mm 图片。图片保持完整比例，加载完成后才允许打印，没有商品图片时不生成空白打印单。
   新导入优先保留 PDF 内 JPEG/PNG 原始图片，不再统一缩到 320 像素；只有超过图片总大小限制时才压缩并提示。PDF 中已关联到商品的图片只在上传阶段调用一次 OpenAI Images edit API，修复结果保存后在订单、物流和打印页面共用，不在预览或打印时重复调用。手动上传的商品图始终使用原图。历史 PDF 商品图会执行一次性迁移，成功或失败都会记录，不自动重试。

PDF 文字会发送给 OpenAI；商品图片在 Python 中导出，模型仅接收图片编号、页码和坐标，不接收图片像素。没有可读文字的扫描页会明确报错，当前不包含 OCR。PDF 原文属于数据，不能改变提取指令。

## 数据与原有业务边界

- 使用同一站点管理员账号登录，各设备共用服务端 Upstash 中的订单、业务资料、PDF 和图片。页面每 30 秒检查更新，也可手动刷新；打开编辑表单时暂停自动刷新。并发修改会提示重新核对，不会覆盖另一设备的更新。未配置管理员的本机演练仍使用 localStorage / IndexedDB。
- JSON 备份含订单与原文、图片引用，**不包含 PDF/图片二进制**。请另行保留原 PDF；订单详情可下载云端保存的原文件。
- 部署后，请在每个原来上传过订单的浏览器中登录一次。登录时自动迁入旧订单及其原文件，保留本地原数据；按店铺和平台订单号去重，默认演练订单不迁入。已迁入/删除的记录不会因刷新再次出现。迁移失败会明确提示重试；原本地附件已丢失时仍迁入订单信息并提示缺失。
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
| `OPENAI_IMAGE_ENHANCE_MODEL` | 商品图精修模型，默认 `gpt-image-2.6-sunburst` |
| `OPENAI_IMAGE_ENHANCE_QUALITY` | 商品图精修质量，默认 `medium` |
| `OPENAI_ORDER_MODEL` | 可选，默认 `gpt-6-luna` |
| `OPENAI_ORDER_FALLBACK_MODEL` | 可选，默认 `gpt-6.2-sol`；设为空字符串可关闭备用模型 |
| `SITE_ADMIN_USERNAME` | 站点管理员用户名，默认 `admin` |
| `SITE_ADMIN_PASSWORD` | 站点管理员密码，沿用已有配置 |
| `SITE_SESSION_SECRET` | 随机 32 字节的 Base64 密钥，用于管理员会话校验 |
| `UPSTASH_REDIS_REST_URL` | 现有 Upstash REST 根地址，用于会话、登录限流、共享订单及附件 |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash 读写令牌 |
| `WORKSPACE_NAMESPACE` | 可选，默认 `etsyshipping`；同一 Redis 被多个项目共用时设置不同值 |
| `SITE_PUBLIC_ORIGIN` | 正式网站 HTTPS 源地址，不带末尾斜杠 |
| `ETSY_SERVER_URL` | 可选，原物流生产服务器根地址，与 Etsy 平台 API 无关 |

已有 `ETSY_CONFIG_ENCRYPTION_KEY` 可作为 `SITE_SESSION_SECRET` 的兼容来源，不需要立即更换。Etsy 平台 API 凭据、授权和同步代码已经移除；历史 Redis 中的旧配置数据不会被代码主动删除。

管理员权限由服务端 7 天 HttpOnly 会话验证，浏览器 Cookie 与 Redis 会话采用相同有效期。从登录时起 7 天内，闲置、刷新或重新打开浏览器后可恢复登录；主动退出、到期、更换管理员账号或密码会失效。更新部署前已签发的 15 分钟会话需要重新登录一次，才会使用新的有效期。Python 提取接口和 Node 状态接口验证同一会话。浏览器演练身份和原服务器普通账号不能调用付费提取。Redis 不可用时停止处理，不降级为无鉴权。登录保留跨实例限流。

## 共享存储实现与限制

`/api/workspace` 的读写与文件接口均验证服务端管理员会话和同源请求标记，普通生产账号无法读取共享订单。所有业务修改在服务端重新校验，通过 Redis Lua 原子比较版本后保存。请求编号保留 24 小时，网络响应丢失时可重试同一操作；云端不可用时不会退回本地保存或显示保存成功。

生产、Preview、本地分别使用 `VERCEL_ENV`（本地默认 `development`）命名空间，禁止混用。迁移完成的记录标记及已删除平台订单标记保留在共享数据中，防止旧浏览器备份恢复已删除订单。用户主动重新导入仍然允许。

当前面向小型共享工作区：订单及设置的 JSON 快照上限 2 MB，达到上限明确报错，不会截断旧记录；业务量扩大前需改为按订单分页存储。单个附件上限 3 MB，以 Base64 存入现有 Redis；已被订单引用的附件持久保存，未保存订单的临时附件 24 小时过期。删除最后一笔引用订单时同时删除对应云端文件。数据库容量及流量消耗计入现有 Upstash 套餐。

首次迁移时，同名/同代码的业务资料保留云端已有版本，不自动覆盖。请检查迁入订单绑定的 SKU、仓库及申报资料。迁入后仍应另行保留原 PDF 与 JSON 备份。

### 历史规格与定制字段整理

维护脚本 `scripts/migrate-order-fields.mjs --preview` 只预览汇总计数；`--apply` 才更新已有记录。须在有合法生产存储凭据且 `VERCEL_ENV=production` 的受控环境运行，不加入日常构建或网页接口。脚本按明确的规格、Personalization / 刻字等标签拆分原文，补齐缺失的可选字段；遇到歧义或原文可能有未提取的规格时停止写入。已填写的定制内容优先保留。

保存使用 Redis 原子版本检查，在同一事务中保留完整旧工作区快照、写入新字段和审计记录。备份键记录在 `fieldMigrations[].backupKey`，留在原私有数据库，不输出订单内容或凭据到日志；附件保持原样。完成后重新读取并验证每件商品的字段及备份，可重复运行而不重复拆分。恢复时应先比对当前版本和后续编辑，避免整份回退覆盖新订单。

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

保留现有项目、`dist` 静态输出和 `/api/bridge`；使用 `/api/pdf_extract` 和 `/api/workspace`。共享工作区沿用已有 Upstash 配置，部署后生效，不需要新建数据库。Python 依赖位于根目录 `requirements.txt`，函数执行上限 240 秒。当前文件上限 3 MB，可直接以 PDF 请求体上传，无需把二进制塞进 JSON。

图片修复使用 `/api/image_enhance` Python Function（150 秒上限）和 OpenAI Images edit API，与 PDF 接口验证同一管理员会话和同源标记。没有本地超分辨率模型或展示时修复逻辑。默认使用 `gpt-image-2.6-sunburst` 的保守编辑和 `medium` 质量，低清图输出约 157 万像素并保留原宽高比。PDF 商品图每张最多调用一次 API；修复失败则保留原图并记录已尝试，不会因打开其他页面而再次计费。手动上传图不会发送到图片 API。原图始终单独保留，GPT 图片修复会产生 OpenAI API 费用。

构建执行 JavaScript 语法与单元检查。Python 测试需在有解析依赖的环境中单独运行。部署后用有效管理员账号上传一份测试订单，确认模型权限、账户余额及实际提取结果。
Python 函数使用 `.python-version` 指定的 3.12；顶层安装命令只安装 npm 依赖，Python 依赖由函数构建器安装，避免顶层自动安装再打包一份。两个 Python 函数均排除 `.venv/`，防止重复打包本地虚拟环境。

## 验证

```sh
npm run build
npm run test:python
```

使用虚拟环境时可运行 `.venv/bin/python -m unittest discover -s test -p 'test_*.py'`；浏览器测试同时设置 `PYTHON_BIN=.venv/bin/python`。

浏览器回归：

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/browser-flow.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/pdf-browser.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/order-delete-browser.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/shared-browser.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs TEST_URL=http://127.0.0.1:4188 node test/picking-browser.mjs
```

Python 用合成 PDF 测试真实文字/图片提取，用模拟 OpenAI 响应验证 JSON、校验和备用模型；浏览器测试模拟 GPT 响应、使用真实共享业务服务及 Redis 合约替身，不消耗模型额度；共享测试使用两个隔离浏览器验证迁移、文件读取、并发修改、轮询、断网恢复及删除。尚需部署后验证真实 Upstash 和 Vercel 的联通。真实模型准确率与费用需要在配置密钥后另行测量。
