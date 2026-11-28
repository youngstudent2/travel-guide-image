# Travel Guide Workflow

用户要求规划或修改旅行攻略时，逐步执行 [WORKFLOW.md](WORKFLOW.md)，使用 `travel-guide-workflow` MCP。先从需求和实查地点确定能走通的路线，再保存、预览、生成图册。未接入 MCP 时，使用工作流中的本地 HTTP 接口与图册脚本。

| 仓库入口 | 用途 |
| --- | --- |
| `trips/<id>/trip.json` | 可重新打开和编辑的完整行程，每站坐标统一为 WGS84 |
| [schemas/trip.schema.json](schemas/trip.schema.json) | 行程、日程、站点的必填字段、枚举和长度限制 |
| [server/mcp.js](server/mcp.js) | stdio 工具的参数及结果 |
| [scripts/build-album.js](scripts/build-album.js) | 从行程文件生成离线 HTML 图册 |

- **查证**用 `search_places` 匹配每个正式站点，`nearby_shops` 查周边，`get_weather` 查近期天气，`plan_route` 验证逐段耗时。缺失的评分、地址、坐标严禁编造。
- **读写**用 `list_trips` 找行程，`get_trip` 读原稿，`save_trip` 保存完整对象。同 ID 会覆盖。修改既有攻略时保留其余天数及站点。
- 所有编排与修改都在 AI 对话中完成。按实际交通方式用 `plan_route` 查 `walk`、`drive` 或 `transit`（公交传 `city`），将建议写入到达站的 `point.transport`。换站后重查相邻段并更新建议。
- `day.mode` 只选 `walk`（默认，OSRM 步行路线）或 `line`（直线箭头）。保存后请用户在只读地图点“刷新行程”。时间线、当日攻略长图及离线分日图册均展示每站已填写的推荐交通。
- **交付**用 `npm run album -- trips/<id>/trip.json` 生成图册，地图地址取自保存结果的 `previewUrl`。`npm run open` 用于启动预览，`npm run doctor` 用于检查环境与行程文件。
- **凭据**由用户在本机 `.env` 配置。不要读取或回显个人 Key，不要把 `.env` 或个人 Key 提交到版本库。
