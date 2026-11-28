# Travel Guide Workflow

规划或修改旅行攻略时，遵循 [WORKFLOW.md](WORKFLOW.md)。交付每日攻略长图、分段单卡高清图和离线图册。默认流程用本地 stdio MCP `travel-guide-workflow` 完成，无需启动 Web 服务。

- 用 `list_trips` 查 ID，改稿先用 `get_trip` 读完整原稿，保留其余日期、站点和标识。
- 用 `search_places` 匹配每个正式站点及 WGS84 坐标，用 `nearby_shops` 核对附近分店与可用评分，用 `get_weather` 核对预报覆盖的日期。缺分时 `point.rating` 填 `null`。
- 用 `plan_route` 逐段查步行、打车或公交（`walk`、`drive`、`transit`，公交传 `city`），将方式与耗时写入到达站的 `point.transport`。换站后重查相邻段。
- 每天按时段编写 2–3 张 `day.cards[]`，每卡 2–5 个相近站点，下一卡从上一卡终点接起。给长地名填 `point.shortName`。用 `search_photos` 选 1–2 张贴合本卡的 Commons 横幅实景照，核对署名与许可，无合适图片可省略。每卡写导语、路线摘要、节奏图注与实用手记。[字段与限制](schemas/trip.schema.json)
- 用 `save_trip` 保存完整对象到 `trips/<id>/trip.json`，随即调用 `render_guide` 并按返回路径交付。终端等价命令是 `npm run render -- trips/<id>/trip.json`。默认成品是 `output/<id>/第1天-*.jpg` 等每日 JPG、`output/<id>/cards/*.jpg` 和 `output/<id>/index.html`。[工具定义](server/mcp.js) · [渲染脚本](scripts/render-guide.js)
- 仅在用户想交互预览时使用 `npm run open -- --trip <id>`。个人高德 Key 由用户在本机配置，勿读取、回显或提交。
