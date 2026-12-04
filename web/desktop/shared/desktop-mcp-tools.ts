import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { CANVAS_AGENT_TOOLS } from "../../src/app/(user)/canvas/agent/canvas-agent-tools";

const canvasActions = new Set([
    "get_canvas_summary", "get_selected_nodes", "query_canvas_nodes", "get_node",
    "get_upstream_nodes", "get_downstream_nodes", "get_connected_nodes", "get_generation_config",
    "get_generation_task", "get_media_task_status", "create_primary_script_node", "create_text_node",
    "import_image_data", "update_text_node", "update_node", "delete_node", "delete_nodes",
    "create_connection", "delete_connection", "create_group", "arrange_nodes", "merge_images",
    "generate_image", "edit_image", "generate_video", "generate_audio",
]);
export const DESKTOP_GENERATION_TOOLS = new Set(["generate_image", "edit_image", "generate_video", "generate_audio"]);
const projectId = { type: "string", minLength: 1, description: "目标画布 ID，必须与当前打开的画布一致；先调用 list_canvases 和 open_canvas。" };
const descriptions: Record<string, string> = {
    get_generation_config: "读取桌面当前模型及生成参数，不返回密钥。",
    import_image_data: "导入 PNG/JPEG/WebP/GIF/AVIF 图片的 base64 内容到当前画布，最多 10 MB，保存到桌面本地。",
    merge_images: "将 2 至 25 个图片节点在本机合并，不调用模型；省略 imageNodeIds 时使用当前选中图片。",
};

export const DESKTOP_MCP_TOOLS: Tool[] = [
    { name: "list_canvases", description: "列出桌面本地画布和当前打开的画布 ID。", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: "open_canvas", description: "打开指定桌面画布，等待画布加载完成。", inputSchema: { type: "object", properties: { projectId }, required: ["projectId"], additionalProperties: false } },
    { name: "create_canvas", description: "创建并打开本地画布。", inputSchema: { type: "object", properties: { title: { type: "string", minLength: 1, maxLength: 500 } }, required: ["title"], additionalProperties: false } },
    { name: "read_node_image", description: "读取图片或已完成草稿节点的本地图片，作为 MCP 图片返回；最多 10 MB。", inputSchema: { type: "object", properties: { projectId, nodeId: { type: "string", minLength: 1 } }, required: ["projectId", "nodeId"], additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
    ...CANVAS_AGENT_TOOLS.filter(({ function: tool }) => canvasActions.has(tool.name)).map(({ function: tool }): Tool => {
        const generation = DESKTOP_GENERATION_TOOLS.has(tool.name);
        const properties = { ...tool.parameters.properties };
        delete properties.styleId;
        delete properties.voicePresetId;
        if (tool.name === "query_canvas_nodes") properties.type = { type: "string", enum: ["image", "panorama", "text", "config", "video", "audio", "draft", "group"] };
        return {
            name: tool.name,
            description: generation
                ? `创建${tool.name === "generate_video" ? "视频" : tool.name === "generate_audio" ? "音频" : "图片"}节点和来源连线。submit=false 只配置节点；submit=true 使用桌面当前模型发起生成，可能产生费用。生成异步进行，通过 get_media_task_status 查询，勿重复提交。`
                : descriptions[tool.name] || tool.description,
            inputSchema: { type: "object", properties: { ...properties, projectId, ...(generation ? { submit: { type: "boolean" } } : {}) }, required: [...tool.parameters.required || [], "projectId", ...(generation ? ["submit"] : [])], additionalProperties: false },
            annotations: { readOnlyHint: tool.name.startsWith("get_") || tool.name === "query_canvas_nodes", destructiveHint: tool.name.startsWith("delete_"), openWorldHint: generation },
        };
    }),
];
