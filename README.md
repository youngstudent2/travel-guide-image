# 行旅图册 · Travel Guide Workflow

告诉 AI 你想去哪，它用高德实查路线、评分和天气，自动拆成按时段聚焦的杂志卡片，直接输出适合发微信、存手机相册的高清每日攻略长图与离线图册 — 无需手动打开网页拼图。

**[查看 GitHub Pages 产品介绍页](https://youngstudent2.github.io/travel-guide-image/)** · **[在线查看柳州第 1 天长图](docs/showcase/liuzhou-day1.jpg)** · **[第 2 天长图](docs/showcase/liuzhou-day2.jpg)**

<table>
  <tr>
    <td width="33%"><a href="docs/showcase/liuzhou-day1.jpg"><img src="docs/showcase/liuzhou-card1.jpg" alt="柳州第 1 天卡片一：青云早市与螺蛳粉" /></a></td>
    <td width="33%"><a href="docs/showcase/liuzhou-day1.jpg"><img src="docs/showcase/liuzhou-card2.jpg" alt="柳州第 1 天卡片二：步行过江登马鞍山" /></a></td>
    <td width="33%"><a href="docs/showcase/liuzhou-day1.jpg"><img src="docs/showcase/liuzhou-card3.jpg" alt="柳州第 1 天卡片三：窑埠古镇晚餐与夜市" /></a></td>
  </tr>
</table>

每天 2–3 张卡，每卡聚焦相近的 2–5 站。上午逛哪条街、午饭后从哪里接着走、下雨改去哪，都写在当天的卡片里。AI 从 Wikimedia Commons 选取与本段相符、许可清楚的地标或菜品实拍。完整行程保存在 `trips/<id>/trip.json`，以后换店或改期可以继续编辑。

## 你能让 AI 帮你做什么

| 场景 | 实际能力 |
| --- | --- |
| **想去哪就随时调整** | 临时加景点、换餐厅、改成雨天备选或调整出发时间，直接发消息给 AI；它自动重查高德耗时、按顺路逻辑重排站点并重新出图，不走回头路。 |
| **找高德评分高的好店** | 调用 `nearby_shops(sort: "rating")` 与 `search_places` 实查门店评分、人均预算和准确门牌，自动避开低分或偏远分店，并把真实评分印进长图。 |
| **挖途经点附近打卡店** | 围绕任意途经景点、酒店或饭店按 300–1500 米半径扫描周边高分咖啡、小吃、糖水铺与打卡机位，顺脚串联不累腿。 |
| **一键直出每日长图** | 自动按早/午/晚分卡，用直连实线、到站单箭头与交通分色（步行/打车/公交）排版，无头输出 1360 px 高清每日长图、分段单卡与离线 HTML 图册。 |

| 渲染成品 | 默认位置 | 怎么用 |
| --- | --- | --- |
| 每日攻略长图 | `output/<id>/第1天-*.jpg`、`output/<id>/第2天-*.jpg` 等 | 每天一张，按天发微信或存入相册 |
| 分段单卡高清图 | `output/<id>/cards/*.jpg` | 只把早市路线或晚餐安排发给同行者 |
| 离线手机图册 | `output/<id>/index.html` | 复制这个 HTML 即可在手机上离线翻阅，按天切换或打印 |

AI 调用 `save_trip` 后立即用 `render_guide` 出图。终端运行 `npm run render -- trips/<id>/trip.json` 得到同一组成品。渲染在本机后台完成，无需启动 Web 服务。

## 三步开始

### 1. 克隆仓库，安装依赖

支持 Node.js 20.19+（20.x）、22.12+ 和 24+，完整版本约束见 [package.json](package.json)。

```sh
git clone https://github.com/youngstudent2/travel-guide-image.git
cd travel-guide-image
npm install
```

### 2. 配置高德 Web 服务 Key

在高德开放平台创建应用，添加 Key 时将服务平台选为 **Web 服务**。在自己的终端执行下面两条命令，按提示输入 Key。[跟着控制台截图申请并配置 Key](https://youngstudent2.github.io/travel-guide-image/amap-key/) · [高德官方申请指南](https://lbs.amap.com/api/webservice/guide/create-project/get-key)

```sh
npm run setup
npm run doctor
```

`setup` 写入仓库根目录的 `.env`（变量名 `AMAP_MAPS_API_KEY`），验证已输入的 Key，并输出适合本机路径的客户端配置。首次使用也可回车跳过 Key，先试开放地图。诊断中的端口与前端构建检查用于可选地图预览。生成 JPG／PNG 需要本机可启动 Chrome、Edge 或 Playwright Chromium。若缺少这三者，可在安装依赖后运行 `npx playwright install chromium`。[环境变量示例](.env.example)

### 3. 接入一个 AI 客户端，开始对话

在客户端打开克隆下来的仓库。服务名为 `travel-guide-workflow`，使用 **stdio**。下表中的配置都让客户端在本机启动 `node`。相对脚本路径要求工作目录为仓库根目录。其他工作目录请使用 `setup` 输出的脚本绝对路径。

| 客户端 | 配置位置 | 接入示例 |
| --- | --- | --- |
| Claude Code | 仓库根目录 [.mcp.json](.mcp.json) | 从根目录启动 Claude Code，按提示启用项目 MCP。仓库已配置 `node server/mcp.js`。[官方说明](https://code.claude.com/docs/en/mcp) |
| Codex CLI | 用户目录 `~/.codex/config.toml` | 粘贴 `setup` 输出的 TOML 段，段名为 `[mcp_servers.travel-guide-workflow]`，含 `command` 和 `args`。 |
| Cursor | 项目 `.cursor/mcp.json` | 配好 Key 后运行 `npm run setup -- --client cursor --write-cursor`，将服务写入项目配置。[官方说明](https://cursor.com/docs/mcp) |
| Qoder | Qoder CLI 使用项目 `.mcp.json`。Qoder IDE 在 Settings → MCP → My Servers 添加 | CLI 使用仓库现有配置。IDE 粘贴 `setup` 输出的通用 stdio JSON。[CLI 说明](https://docs.qoder.com/cli/mcp-servers) · [IDE 说明](https://docs.qoder.com/user-guide/chat/model-context-protocol) |
| Antigravity | IDE 的 MCP Servers → Manage MCP Servers → View raw config | 在打开的 `mcp_config.json` 的 `mcpServers` 中合入同一服务项。[官方说明](https://antigravity.google/docs/mcp/) |
| 其他 stdio MCP 客户端 | 客户端的本地 MCP 服务器设置 | 选择 stdio，命令填 `node`，参数填指向 `server/mcp.js` 的单个绝对路径。JSON 配置可参照 [.mcp.json](.mcp.json)。 |

重新加载客户端后，可以直接说：“找到杭州西湖示例，用 `render_guide` 生成每日攻略长图，给我每天的图片和离线图册。” 也可在仓库根目录渲染同一示例。

```sh
npm run render -- trips/hangzhou-westlake/trip.json
```

到 `output/hangzhou-westlake/` 取每日 JPG、`cards/` 下的单卡和 `index.html`。规划新行程时，可以说：“按 WORKFLOW.md 规划我住湖滨的两天。带长辈，每次步行最多 20 分钟，午饭后回酒店。请查证路线，按早晚分卡，直接给我每日攻略长图。” [五个可复制的请求](prompts/starter-prompts.md)

## 常用命令

在仓库根目录运行，将 `<id>` 换成实际行程 ID。

| 命令 | 用途 |
| --- | --- |
| **`npm run render -- trips/<id>/trip.json`** | **生成每日攻略长图、分段高清图和离线 HTML 图册**。默认 JPG、2 倍尺寸（宽 1360 px）。 |
| `npm run open -- --trip <id>` | 可选的本地交互地图预览。需要时构建、启动并打开地图。 |
| `npm run setup` | 配置高德 Key，输出客户端接入示例 |
| `npm run doctor` | 检查环境、高德连接、行程文件和地图预览状态 |
| `npm run mcp` | 启动 stdio MCP 服务 |
| `npm run album -- trips/<id>/trip.json` | 单独生成简版 HTML。会写入同一 `output/<id>/index.html`，勿作为直接渲染后的附加步骤。 |
| `npm run dev` | 启动带本地 API 的 Vite 开发服务 |
| `npm run build` | 构建前端到 `dist/` |
| `npm run start` | 用本地 HTTP 服务提供已构建的前端、API 和图册 |
| `npm run test` | 运行 Node 测试 |
| `npm run test:e2e` | 运行 Playwright 端到端测试 |

渲染 CLI 接受单个行程文件，或以 `--all` 代替文件名处理全部行程。`--out <目录>` 指定成品目录（批量时再按 ID 分目录）。`--scale <正数>` 控制倍率，`--format jpg` 或 `--format png` 控制图片格式，`--html-only` 仅生成同版式的离线 HTML。单卡文件名如 `cards/第1天-01-上午早市.jpg`，编号按当天卡片顺序生成。

## MCP 工具

stdio 服务返回文本形式的 JSON。表中列出成功结果的字段。[工具定义](server/mcp.js)

| 工具 | 参数 | 结果 |
| --- | --- | --- |
| `search_places` | `query`，可选 `city`、`provider`（`auto`、`amap`、`osm`） | `source`、`places`，用于匹配分店、地址及 WGS84 坐标。 |
| `nearby_shops` | `lon`、`lat`，可选 `category`、`keyword`、`radius`（300–5000 米，默认 1500）、`sort`（`default`、`rating`、`distance`） | `source`、`radius`、`places`、`amapUrl`、`mapUrl`。地点含距离和可用评分，缺分为 `null`。 |
| `plan_route` | 按站序传 `points`（2–80 个含 `lon`、`lat` 的点）。可选 `mode`（默认 `walk`，打车用 `drive`，公交用 `transit` 并传 `city`，`line` 为直线示意，兼容旧值 `road`） | `source`、`mode`、`distance`（米）、`duration`（秒）、`legs`。直线示意返回零秒，安排到达时间时用实际交通方式的结果。 |
| `get_weather` | `city`，城市名或行政区划代码字符串 | `source`、`city`、`forecasts`。按返回日期写天气与雨备。 |
| `search_photos` | `query`，可选 `limit`（1–8，默认 4） | `source`、`photos`。候选含 `title`、`url`、`thumbUrl`、`width`、`height`、`credit`、`pageUrl`。Commons 检索无需 Key。 |
| `list_trips` | 空对象 `{}` | `trips`，按最近修改优先排列。 |
| `get_trip` | `tripId` | `trip`，完整行程。 |
| `save_trip` | 完整的 `trip` 对象，同 ID 会覆盖 | `trip`、`filePath`、`previewUrl`、`albumCommand`、`renderCommand`。 |
| **`render_guide`** | 已保存的 `tripId`，可选 `scale`（1–3，默认 2）、`format`（`jpg` 或 `png`，默认 `jpg`） | `tripId`、`dayImages`、`cardImages`、`htmlPath`。两个图片数组和 HTML 路径就是本次交付清单。 |

## 无高德 Key、海外旅行与自定义底图

| 功能 | 可用来源与限制 |
| --- | --- |
| 地点搜索 | 默认 `auto` 在有 Key 时先查高德。无 Key、高德无结果、服务不可用或额度用尽时转到 OpenStreetMap 的 Nominatim。海外可主动指定 `provider: "osm"`。显式指定 `amap` 时只查高德。 |
| 周边推荐 | 无 Key、高德无结果、服务不可用或额度用尽时使用 Photon 检索 OSM 地点。开放地图结果的 `rating` 为 `null`，可按距离选店。 |
| 互动地图路线展示 | `day.mode` 决定当天的初始视图。“步行路线”（默认 `walk`）沿 OSRM 步行路网绘制真实街道折线，无需高德 Key。路网不可用时可重试或切换“直线箭头”（`line`），按访问顺序连点并计算直线距离。 |
| AI 规划时的交通推荐 | AI 用 MCP `plan_route` 逐段查高德步行（`walk`）、驾车／打车（`drive`）或公交／地铁（`transit`，传 `city`）耗时，将建议写入到达站的 `transport`。无 Key、高德服务不可用或额度用尽时，步行可回退到 OSRM。驾车和公交需要有效 Key 及当地覆盖，查不到就标待核。 |
| 天气 | 需要有效高德 Key，以返回的预报日期为准。高德 Key 无效或平台类型错误时会报错，请重新检查 Web 服务 Key。 |

行程坐标统一为 WGS84，高德坐标由服务层转换。检索、获取 OSM 瓦片和下载 Wikimedia Commons 照片需要联网。使用本地 HTTP 代理时，支持环境代理的 Node.js 可在启动终端命令或 MCP 客户端前设置 `NODE_USE_ENV_PROXY=1`，并让进程继承已有的 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY`。PowerShell 可用 `$env:NODE_USE_ENV_PROXY = "1"`。可用瓦片与图片会嵌入图册，渲染后可离线阅读。瓦片缺失时会露出示意网格，无法载入的照片会略过。

在地图左上角路线按钮右侧点“切换底图”，可选 **默认底图**、**OpenStreetMap 标准**、**OpenStreetMap 灰阶**、**Carto Voyager**、**Carto Positron**。要更换默认瓦片，在 `.env` 设置 `TILE_URL` 和 `TILE_ATTRIBUTION`，刷新页面并选“默认底图”。Carto 预设需要在 `TILE_URL` 配置带公开瓦片 `key` 参数的 Carto HTTPS 地址。缺少时界面提示并显示 OpenStreetMap。瓦片地址会发给浏览器，高德 Web 服务 Key 只填在专用变量中。

## 数据格式与二次开发

每日时段卡保存在 `day.cards[]`。每卡写 `period`、`intro`、`mapSummary`、`mapCaption`、`notes[]`，可配最多两张 `photos[]`。将各站放在卡片的 `points[]` 内，长地名另填 `point.shortName`，已核分店评分写入 `point.rating`，从上一站的走法写入到达站的 `point.transport`。既有的平面站点行程也可直接渲染。[行程 Schema](schemas/trip.schema.json) · [杭州示例](trips/hangzhou-westlake/trip.json) · [AI 工作流](WORKFLOW.md) · [设计规范](DESIGN.md) · [MIT License](LICENSE)
