# 行旅图册 · Travel Guide Workflow

把目的地、住处和想去的地方告诉 AI。行前要换餐厅、调顺序或缩短步行时间，也在同一场对话里说。

- **对话即编辑。** Codex、Claude Code、Qoder、Cursor 或 Antigravity 负责查证、排期与修改，把每站的到达方式写进 `point.transport`，将完整行程保存到 `trips/<id>/trip.json`。[查看杭州西湖示例](trips/hangzhou-westlake/trip.json)
- **网页专注看图与出图。** 在只读地图点“刷新行程”即可读到 AI 的修改。选一天，切换“步行路线”或“直线箭头”，按需导出 3400 px 宽的高清地图或攻略长图。[打开本地地图](http://127.0.0.1:4178/)
- **出发时带走。** 每站的推荐交通随站名显示在网页时间线、当日攻略长图和离线分日图册中。图册由同一份 JSON 生成，适合手机翻阅或打印。

## 为什么在高德官方 MCP 之上加这一层？

1. **同一个地点能落在正确的底图上。** 服务层负责高德 GCJ-02 与 WGS84 的双向转换。行程只存 WGS84。地图按站名布置标注，处理标签重叠，沿路线绘制方向箭头。
2. **高德 Web 服务 Key 留在本机配置。** 用户在本机终端将 Key 配到 `.env`，本地服务负责向高德鉴权。模型调用的工具及其回包、浏览器预览和地点分享链接均无需携带高德 Key。请勿将个人 Key 或 `.env` 提交到仓库。
3. **查询结果可以直接带上路。** 把已核实的分店和入口按天保存后，浏览器即可画路线、导出 3400 px 宽 PNG。同一文件还能生成含站间示意图和行程手记的离线图册，无需再把地址逐条抄进制图工具。

## 三步开始

### 1. 克隆仓库，安装依赖

在仓库页面的 **Code** 菜单复制克隆地址，替换下面的 `<仓库克隆地址>`。支持 Node.js 20.19+（20.x）、22.12+ 和 24+，完整版本约束见 [package.json](package.json)。

```sh
git clone <仓库克隆地址> travel-guide-workflow
cd travel-guide-workflow
npm install
```

### 2. 配置高德 Web 服务 Key

在高德开放平台创建应用，添加 Key 时将服务平台选为 **Web 服务**，请勿选 **Web 端（JS API）**。在自己的终端执行下面两条命令，按提示输入 Key。[高德官方申请指南](https://lbs.amap.com/api/webservice/guide/create-project/get-key)

```sh
npm run setup
npm run doctor
```

`setup` 写入仓库根目录的 `.env`（变量名 `AMAP_MAPS_API_KEY`），验证已输入的 Key，并输出适合本机路径的客户端配置。首次使用也可回车跳过 Key，先试开放地图。首次运行时，诊断可能提示服务尚未启动或缺少构建产物。运行 `npm run open` 即可按需构建并启动地图。若提示端口被其他服务占用，可在 `.env` 调整 `PORT`。[环境变量示例](.env.example)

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

重新加载客户端后，先试一句“调用 `list_trips`，找到杭州西湖示例并告诉我第一天从哪里出发”。要看对应成品，可在仓库根目录运行以下两条命令。

```sh
npm run album -- trips/hangzhou-westlake/trip.json
npm run open -- --trip hangzhou-westlake
```

在地图上选中当天，点“显示全程”，等底图和路线加载完成，点“保存高清地图图片”或“保存当日攻略长图”。手机图册位于 `output/hangzhou-westlake/index.html`，可直接复制到设备打开。[打开本机杭州西湖示例地图](http://127.0.0.1:4178/?trip=hangzhou-westlake)

要规划自己的行程，在对话里加上“请先读仓库的 WORKFLOW.md”。例如，“周末两天住杭州湖滨，带长辈，每次步行最多 20 分钟，午饭后回酒店休息。请核对每段路，保存行程并生成图册。” [五个可复制的旅行提示模板](prompts/starter-prompts.md)

## 常用命令

以下命令在仓库根目录运行，`<id>` 替换为实际行程 ID。

| 命令 | 用途 |
| --- | --- |
| `npm run setup` | 配置高德 Key，输出各客户端接入示例 |
| `npm run doctor` | 检查 Node、配置、高德连接、行程文件、前端构建和端口状态 |
| `npm run open` | 打开本地地图，复用已运行的服务，必要时构建、启动 |
| `npm run album -- trips/<id>/trip.json` | 生成 `output/<id>/index.html`。单独运行 `npm run album` 可生成全部图册与目录 |
| `npm run dev` | 启动带本地 API 的 Vite 开发服务 |
| `npm run build` | 构建前端到 `dist/` |
| `npm run start` | 用本地 HTTP 服务提供已构建的前端、API 和图册 |
| `npm run test` | 运行 Node 测试 |
| `npm run test:e2e` | 运行 Playwright 端到端测试 |

## MCP 工具

| 工具 | 参数与结果 |
| --- | --- |
| `search_places` | 按 `query` 查地点，可加 `city` 和 `provider`（`auto`、`amap`、`osm`）。从 `source`、`places` 核对来源、分店、地址和 WGS84 坐标。 |
| `nearby_shops` | 以 `lon`、`lat` 为中心，可传 `category`、`keyword`、`radius`（米）和 `sort`。返回 `source`、`radius`、`places`、`amapUrl`、`mapUrl`。评分可能为 `null`。 |
| `plan_route` | 传按访问顺序排列的 `points`，可加 `mode`、`city`。返回 `source`、`mode`、`distance`（米）、`duration`（秒）和分段 `legs`。 |
| `get_weather` | 传城市名或行政区划代码字符串 `city`，返回 `source`、`city` 和 `forecasts`。 |
| `list_trips` | 传空对象，返回 `trips`，最近修改的行程在前。 |
| `get_trip` | 传 `tripId`，返回含完整行程的 `trip`。 |
| `save_trip` | 传完整 `trip`，创建或覆盖同 ID 行程。返回 `trip`、`filePath`、`previewUrl`、`albumCommand`。 |

## 无高德 Key、海外旅行与自定义底图

| 功能 | 可用来源与限制 |
| --- | --- |
| 地点搜索 | 默认 `auto` 在有 Key 时先查高德。无 Key、高德无结果、服务不可用或额度用尽时转到 OpenStreetMap 的 Nominatim。海外可主动指定 `provider: "osm"`。显式指定 `amap` 时只查高德。 |
| 周边推荐 | 无 Key、高德无结果、服务不可用或额度用尽时使用 Photon 检索 OSM 地点。开放地图结果的 `rating` 为 `null`，可按距离选店。 |
| 互动地图路线展示 | `day.mode` 决定当天的初始视图。“步行路线”（默认 `walk`）沿 OSRM 步行路网绘制真实街道折线，无需高德 Key。路网不可用时可重试或切换“直线箭头”（`line`），按访问顺序连点并计算直线距离。 |
| AI 规划时的交通推荐 | AI 用 MCP `plan_route` 逐段查高德步行（`walk`）、驾车／打车（`drive`）或公交／地铁（`transit`，传 `city`）耗时，将建议写入到达站的 `transport`。无 Key、高德服务不可用或额度用尽时，步行可回退到 OSRM。驾车和公交需要有效 Key 及当地覆盖，查不到就标待核。 |
| 天气 | 需要有效高德 Key，以返回的预报日期为准。高德 Key 无效或平台类型错误时会报错，请重新检查 Web 服务 Key。 |

开放地图的搜索、步行路网和在线瓦片均需联网。行前生成的 HTML 图册可在断网时阅读。图册示意图标注站间直线距离。当天打车到哪一站、坐哪条地铁和预计多久到，都看该站的推荐交通。切换地图视图只改变画法。

在地图左上角路线按钮右侧点“切换底图”，可选 **默认底图**、**OpenStreetMap 标准**、**OpenStreetMap 灰阶**、**Carto Voyager**、**Carto Positron**。要更换默认瓦片，在 `.env` 设置 `TILE_URL` 和 `TILE_ATTRIBUTION`，刷新页面并选“默认底图”。Carto 预设需要在 `TILE_URL` 配置带公开瓦片 `key` 参数的 Carto HTTPS 地址。缺少时界面提示并显示 OpenStreetMap。瓦片地址会发给浏览器，高德 Web 服务 Key 只填在专用变量中。

## 数据格式与二次开发

从[行程 Schema](schemas/trip.schema.json) 和[完整示例](trips/hangzhou-westlake/trip.json)看文件结构。从 [WORKFLOW.md](WORKFLOW.md) 看 AI 如何核验和交付，从 [DESIGN.md](DESIGN.md) 看地图、海报和图册的设计规范。项目采用 [MIT License](LICENSE)。
