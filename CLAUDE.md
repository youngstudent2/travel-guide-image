# Claude Code · 旅行攻略

在仓库根目录打开 Claude Code。它会发现项目的 [.mcp.json](.mcp.json)，通过 stdio 启动 `travel-guide-workflow`。按客户端提示启用项目服务后，让 `list_trips` 列出现有行程，即可确认连接。高德 Web 服务 Key 由本地服务从 `.env` 读取，用户无需在对话中提供密钥。

接到规划或修改请求，按 [WORKFLOW.md](WORKFLOW.md) 的五个阶段执行。项目工具如下。

| 任务 | 调用 |
| --- | --- |
| 查地点和周边 | `search_places` 逐一核对地名、分店与 WGS84 坐标。`nearby_shops` 从住宿或景区附近选店，评分缺失就写“暂无评分” |
| 排日程 | `get_weather` 核对预报日期。`plan_route` 按实际走法查 `walk`、`drive` 或 `transit`（公交传 `city`）。将建议方式和核实的耗时写入每个到达站的 `point.transport` |
| 创建或修改 | `list_trips` 查 ID。`get_trip` 读取既有行程。`save_trip` 传入符合 [trip.schema.json](schemas/trip.schema.json) 的完整 `trip` 对象 |

行程一律在对话中编排和修改。换站后重查相邻段，更新推荐交通，保留其余站点和日期。只读地图按 `day.mode` 显示步行路线（默认 `walk`，沿 OSRM 路网）或直线箭头（`line`）。保存后给出分日摘要和 `previewUrl`，已打开地图的用户点“刷新行程”即可查看。需要启动地图时用 `npm run open`。

网页时间线、当日攻略长图和离线图册都会展示已填写的推荐交通。每次改稿后，在仓库根目录执行返回的 `albumCommand`（`npm run album -- trips/<id>/trip.json`），确认生成 `output/<id>/index.html` 后交付。
