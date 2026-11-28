# Claude Code · 旅行攻略

在仓库根目录打开 Claude Code。它会发现项目的 [.mcp.json](.mcp.json)，通过 stdio 启动 `travel-guide-workflow`。按客户端提示启用项目服务后，让 `list_trips` 列出现有行程，即可确认连接。高德 Web 服务 Key 由本地服务从 `.env` 读取，用户无需在对话中提供密钥。

接到规划或修改请求，按 [WORKFLOW.md](WORKFLOW.md) 的五个阶段执行。项目工具如下。

| 任务 | 调用 |
| --- | --- |
| 查地点和周边 | `search_places` 逐一核对地名、分店与 WGS84 坐标。`nearby_shops` 从住宿或景区附近选店，评分缺失就写“暂无评分” |
| 排日程 | `get_weather` 核对预报日期。`plan_route` 按访问顺序核对每段路程和用时 |
| 创建或修改 | `list_trips` 查 ID。`get_trip` 读取既有行程。`save_trip` 传入符合 [trip.schema.json](schemas/trip.schema.json) 的完整 `trip` 对象 |

保存后向用户提供分日摘要和返回的 `previewUrl`。需要启动本地地图时用 `npm run open`。在仓库根目录执行保存结果里的 `albumCommand`（`npm run album -- trips/<id>/trip.json`），确认生成 `output/<id>/index.html` 后交付。改站后先重查相邻路段，再保存并重建图册。
