# Claude Code · 旅行攻略

从仓库根目录启动 Claude Code，按提示启用 [.mcp.json](.mcp.json) 中的 stdio 服务 `travel-guide-workflow`。用 `list_trips` 检查连接并找到行程 ID。高德 Web 服务 Key 由用户在本机配置。

按 [WORKFLOW.md](WORKFLOW.md) 在对话中完成查证、分卡和出图。用户应直接收到每日攻略长图、分段单卡高清图和离线图册。

| 环节 | 调用与写作要点 |
| --- | --- |
| 读取原稿 | 修改前用 `get_trip` 读取完整行程，保留其余日期和站点。 |
| 查地点与天气 | 用 `search_places` 核实各站分店、地址与 WGS84 坐标，用 `nearby_shops` 查周边与高德评分，缺分时 `point.rating` 填 `null`。用 `get_weather` 核对预报日期。 |
| 拆卡与验路 | 每天写 2–3 张 `day.cards[]`，每卡 2–5 个相近站点，重复相邻卡的交接站。用 `plan_route` 核实 `walk`、`drive` 或 `transit`（公交传 `city`），将建议写入到达站的 `point.transport`，长地名另填 `point.shortName`。换站重查相邻段。 |
| 配图与手记 | 用 `search_photos` 找本卡地标或当地菜品的 Commons 横幅实拍，核对署名和许可。每卡 1–2 张，无合适照片则省略。写好导语、路线摘要、时间图注与手记。[行程 Schema](schemas/trip.schema.json) |
| 保存与出图 | 用 `save_trip` 保存完整 `trip`，随后调用 `render_guide` 并传 `tripId`。终端也可运行 `npm run render -- trips/<id>/trip.json`，无需启动 Web 服务。 |

先给 `dayImages` 中每天的 JPG，再给 `cardImages` 中的单卡和 `htmlPath` 指向的离线 HTML。仅在需要本地交互地图时用 `npm run open -- --trip <id>`。
