import { nanoid } from "nanoid";

import type { CanvasAgentPhase, CanvasOrientationObjectInput, CanvasOrientationObjectType } from "../types";

export const CANVAS_AGENT_ACTION_NAMES = [
    "get_canvas_summary",
    "get_selected_nodes",
    "query_canvas_nodes",
    "get_node",
    "get_upstream_nodes",
    "get_downstream_nodes",
    "get_connected_nodes",
    "get_generation_config",
    "get_voice_presets",
    "create_voice_preset",
    "update_voice_preset",
    "delete_voice_preset",
    "create_style",
    "update_style",
    "get_generation_task",
    "read_skill_file",
    "set_agent_state",
    "create_primary_script_node",
    "create_text_node",
    "create_orientation_diagram",
    "import_image_data",
    "update_text_node",
    "update_node",
    "delete_node",
    "delete_nodes",
    "create_connection",
    "delete_connection",
    "create_group",
    "arrange_nodes",
    "merge_images",
    "generate_image",
    "edit_image",
    "generate_video",
    "generate_audio",
    "get_media_task_status",
] as const;

export type CanvasAgentActionName = (typeof CANVAS_AGENT_ACTION_NAMES)[number];

export type CanvasAgentAction = {
    id: string;
    name: CanvasAgentActionName;
    arguments: Record<string, unknown>;
};

export type CanvasAgentToolResult = {
    ok: boolean;
    code?: string;
    message?: string;
    [key: string]: unknown;
};

export type CanvasAgentToolDefinition = {
    type: "function";
    function: {
        name: CanvasAgentActionName;
        description: string;
        parameters: {
            type: "object";
            properties: Record<string, unknown>;
            required?: string[];
            additionalProperties: false;
        };
    };
};

export type ParsedCanvasAgentJson = {
    parsed: boolean;
    actions: CanvasAgentAction[];
    reply: string;
    error?: string;
};

const STRING = { type: "string" };
const STRING_ARRAY = { type: "array", items: { type: "string" }, maxItems: 50 };
const PHASES: CanvasAgentPhase[] = ["intake", "concept", "script", "breakdown", "references", "storyboard", "video", "audio", "review", "complete"];
const ORIENTATION_OBJECT_TYPES: CanvasOrientationObjectType[] = ["character", "camera", "object", "segment"];
const NODE_TYPES = ["image", "panorama", "text", "config", "video", "audio", "director", "draft", "group"];
const ACTION_NAME_SET = new Set<string>(CANVAS_AGENT_ACTION_NAMES);

function defineTool(name: CanvasAgentActionName, description: string, properties: Record<string, unknown> = {}, required?: string[]): CanvasAgentToolDefinition {
    return {
        type: "function",
        function: {
            name,
            description,
            parameters: {
                type: "object",
                properties,
                required,
                additionalProperties: false,
            },
        },
    };
}

export const CANVAS_AGENT_SKILL_FILE_TOOL = defineTool("read_skill_file", "按相对路径读取当前激活系统 Skill 的附属 Markdown 或文本文件。仅当 SKILL.md 明确引用附属文件时使用。skillId 必须照抄提示词【完整 Skill N】括号里标注的系统 Skill ID，不要按名称推断。", { skillId: STRING, path: STRING }, ["skillId", "path"]);

export const CANVAS_AGENT_TOOLS: CanvasAgentToolDefinition[] = [
    defineTool("get_canvas_summary", "读取当前画布摘要、节点、连线、模型配置和任务状态。"),
    defineTool("get_selected_nodes", "读取用户当前选中的真实画布节点。"),
    defineTool("query_canvas_nodes", "当默认上下文中没有目标节点 ID 时，按 ID、关键词或类型只读查询画布节点；找到 ID 后再用 get_node 读取详情。", {
        nodeId: STRING,
        keyword: STRING,
        type: { type: "string", enum: NODE_TYPES },
        page: { type: "integer", minimum: 1 },
        pageSize: { type: "integer", minimum: 1, maximum: 50 },
    }),
    defineTool("get_node", "按真实节点 ID 读取节点。", { nodeId: STRING }, ["nodeId"]),
    defineTool("get_upstream_nodes", "读取指定节点的所有直接上游节点。", { nodeId: STRING }, ["nodeId"]),
    defineTool("get_downstream_nodes", "读取指定节点的所有直接下游节点。", { nodeId: STRING }, ["nodeId"]),
    defineTool("get_connected_nodes", "读取指定节点直接连接的上下游节点。", { nodeId: STRING }, ["nodeId"]),
    defineTool("get_generation_config", "读取全局模型和渠道、当前画布 Agent 独立保存的图片/视频配置，以及账号风格列表。语音预设通过 get_voice_presets 管理；可在 generate_video 中通过 voicePresetId 应用作品中的角色声音设计。"),
    defineTool("get_voice_presets", "查看当前账号的全部语音预设作品及其角色代称、声音设计。"),
    defineTool("create_voice_preset", "在当前账号创建一部作品的语音预设；可同时创建角色代称和声音设计。", {
        name: { ...STRING, maxLength: 100 },
        description: { ...STRING, maxLength: 2000 },
        roles: { type: "array", maxItems: 50, items: { type: "object", properties: { alias: { ...STRING, maxLength: 80 }, voiceDesign: { ...STRING, maxLength: 2000 } }, required: ["alias", "voiceDesign"], additionalProperties: false } },
    }, ["name"]),
    defineTool("update_voice_preset", "编辑当前账号已有作品语音预设；先通过 get_voice_presets 获取真实 voicePresetId。roles 若提供则整体替换角色列表。", {
        voicePresetId: STRING,
        name: { ...STRING, maxLength: 100 },
        description: { ...STRING, maxLength: 2000 },
        roles: { type: "array", maxItems: 50, items: { type: "object", properties: { id: STRING, alias: { ...STRING, maxLength: 80 }, voiceDesign: { ...STRING, maxLength: 2000 } }, required: ["alias", "voiceDesign"], additionalProperties: false } },
    }, ["voicePresetId"]),
    defineTool("delete_voice_preset", "删除当前账号指定语音预设作品及其角色；先通过 get_voice_presets 获取真实 voicePresetId。", { voicePresetId: STRING }, ["voicePresetId"]),
    defineTool("create_style", "为当前登录账号新建可复用的图片/视频生成风格并保存到风格库。描述只在后续提交生成请求时拼入提示词，不会修改画布节点提示词。", {
        name: { ...STRING, maxLength: 80 },
        prompt: { ...STRING, maxLength: 4000 },
        appliesTo: { type: "string", enum: ["image", "video", "both"] },
    }, ["name", "prompt"]),
    defineTool("update_style", "编辑当前账号已有风格；先通过 get_generation_config 获取真实 styleId。未传的字段保持原值。", {
        styleId: STRING,
        name: { ...STRING, maxLength: 80 },
        prompt: { ...STRING, maxLength: 4000 },
        appliesTo: { type: "string", enum: ["image", "video", "both"] },
    }, ["styleId"]),
    defineTool("get_generation_task", "读取指定媒体节点的真实生成任务状态。", { nodeId: STRING }, ["nodeId"]),
    defineTool(
        "set_agent_state",
        "保存当前创作阶段、已确认方案和正式参考，供刷新后继续。",
        {
            phase: { type: "string", enum: PHASES },
            brief: STRING,
            targetDurationSeconds: { type: "number", minimum: 1 },
            approvedPlan: STRING,
            approvedNodeIds: STRING_ARRAY,
            referenceNodeIds: STRING_ARRAY,
        },
        ["phase"],
    ),
    defineTool(
        "create_primary_script_node",
        "仅用于新创作流程首次创建正式主剧本或总制作稿，固定使用主剧本节点尺寸。",
        { title: STRING, content: STRING, sourceNodeIds: STRING_ARRAY, projectTitle: STRING },
        ["title", "content", "projectTitle"],
    ),
    defineTool(
        "create_text_node",
        "创建镜头、角色、产品、场景、声音说明和其他普通文本节点；不得用于首次正式主剧本。",
        { title: STRING, content: STRING, sourceNodeIds: STRING_ARRAY },
        ["title", "content"],
    ),
    defineTool(
        "create_orientation_diagram",
        "根据场景创建可继续编辑的方位图草稿，不调用图像模型。对象坐标 x/y 使用 0–100 百分比，(0,0) 是左上角；角度 0° 指向画面上方并顺时针增加。人物可设置独立视线，摄影机可设置视野角度，所有对象可设置独立移动方向和距离；尺寸和移动距离使用画布百分比。对象类型仅支持 character、camera、object、segment；object 和 segment 是通用图形，不预设具体物品。若场景里有具体物品名称，应直接把名称填入 name。有来源节点时会自动连线，并自动打开编辑器。完成草稿后会生成 PNG，可作为图片或视频参考。",
        {
            title: STRING,
            sourceNodeIds: STRING_ARRAY,
            objects: {
                type: "array",
                minItems: 1,
                maxItems: 40,
                items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        type: { type: "string", enum: ["character", "camera", "object", "segment"] },
                        name: { type: "string", maxLength: 80 },
                        x: { type: "number", minimum: 0, maximum: 100 },
                        y: { type: "number", minimum: 0, maximum: 100 },
                        angleDegrees: { type: "number", minimum: -360, maximum: 360 },
                        gazeAngleDegrees: { type: "number", minimum: -360, maximum: 360 },
                        viewAngleDegrees: { type: "number", minimum: 10, maximum: 160 },
                        motionAngleDegrees: { type: "number", minimum: -360, maximum: 360 },
                        motionDistance: { type: "number", minimum: 0, maximum: 100 },
                        width: { type: "number", minimum: 2, maximum: 40, description: "object 的宽度或 segment 的长度，画布百分比" },
                        height: { type: "number", minimum: 2, maximum: 40, description: "object 的高度，画布百分比" },
                        color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    },
                    required: ["type", "name", "x", "y"],
                },
            },
        },
        ["title", "objects"],
    ),
    defineTool("import_image_data", "将 MCP Agent 从本机读取的图片内容导入当前画布，仅保存到浏览器本地，不上传云端。", { fileName: STRING, mimeType: STRING, dataBase64: STRING }, ["fileName", "mimeType", "dataBase64"]),
    defineTool("update_text_node", "更新现有文本节点的标题或正文。", { nodeId: STRING, title: STRING, content: STRING }, ["nodeId"]),
    defineTool("update_node", "只更新现有节点标题；不允许任意字段覆盖。", { nodeId: STRING, title: STRING }, ["nodeId", "title"]),
    defineTool("delete_node", "按用户要求使用画布现有删除链路直接删除节点及关联连线，无需再次确认。", { nodeId: STRING }, ["nodeId"]),
    defineTool("delete_nodes", "一次直接批量删除多个用户指定节点及关联连线，无需再次确认。", { nodeIds: { ...STRING_ARRAY, minItems: 2 } }, ["nodeIds"]),
    defineTool("create_connection", "在两个真实节点之间创建来源连线。", { fromNodeId: STRING, toNodeId: STRING }, ["fromNodeId", "toNodeId"]),
    defineTool("delete_connection", "删除指定真实连线。", { connectionId: STRING }, ["connectionId"]),
    defineTool("create_group", "把两个或更多节点放进本项目 group 节点。", { title: STRING, nodeIds: STRING_ARRAY }, ["nodeIds"]),
    defineTool("arrange_nodes", "整理指定节点；不传 nodeIds 时整理当前画布顶层节点。", { nodeIds: STRING_ARRAY }),
    defineTool("merge_images", "把 2 至 25 张已有图片节点在浏览器本地合并为一张图片，不调用 AI；图片按比例完整适配，使用紧凑边线。可省略 imageNodeIds 以使用当前选中图片；columns/rows 可同时省略以自动布局，或同时指定 1 至 5 的列数和行数。图片不足格数时留白。", {
        imageNodeIds: { ...STRING_ARRAY, minItems: 2, maxItems: 25 },
        columns: { type: "integer", minimum: 1, maximum: 5 },
        rows: { type: "integer", minimum: 1, maximum: 5 },
        title: STRING,
    }),
    defineTool(
        "generate_image",
        "创建图片节点和来源连线，并按 Agent 自动生成设置决定是否提交现有图片任务链路。可用 styleId 选择 get_generation_config 返回的图片适用风格。sourceNodeIds 只放真实直接来源，独立生成必须传空数组；其中图片按数组顺序编号为图片1、图片2。",
        {
            prompt: STRING,
            title: STRING,
            sourceNodeIds: STRING_ARRAY,
            size: STRING,
            count: { type: "integer", minimum: 1, maximum: 15 },
            styleId: STRING,
        },
        ["prompt", "sourceNodeIds"],
    ),
    defineTool(
        "edit_image",
        "创建图片编辑节点和来源连线，并按 Agent 自动生成设置决定是否提交现有图片编辑链路；可用 styleId 选择图片风格；必须提供至少一个真实图片来源节点，图片按 sourceNodeIds 顺序编号。",
        { prompt: STRING, title: STRING, sourceNodeIds: STRING_ARRAY, size: STRING, count: { type: "integer", minimum: 1, maximum: 15 }, styleId: STRING },
        ["prompt", "sourceNodeIds"],
    ),
    defineTool(
        "generate_video",
        "创建视频节点和来源连线，并按 Agent 自动生成设置决定是否提交现有视频任务链路；可用 styleId 选择 get_generation_config 返回的视频适用风格。sourceNodeIds 只放真实直接来源，独立生成必须传空数组；其中图片、视频、音频分别按各自顺序编号。",
        {
            prompt: { type: "string", description: "完整视频提示词，可包含多个内部镜头。有已确认定稿且用户未要求修改时，直接完整填入定稿，不得摘要、删减或另写一版；保留镜头顺序、时间区间、对白/旁白全文和资产引用说明。各镜头时长之和须等于本次视频总时长；不能将各镜统一改成默认 videoSeconds，也不因有分镜就强制拆成多个生成任务。" },
            model: { type: "string", description: "当前视频模型名称，仅用于标注；实际使用前端配置的模型，不覆盖配置。" },
            title: STRING,
            sourceNodeIds: STRING_ARRAY,
            size: STRING,
            seconds: { type: "integer", minimum: -1, maximum: 30, description: "本次视频任务的总时长（秒），不是每个内部镜头的时长。按 videoDuration 的合法范围或离散值填写已确认时长；仅省略时使用当前 videoSeconds 默认值，不得把默认值当成上限。-1 仅用于支持智能时长的模型。" },
            generateAudio: { type: "boolean" },
            styleId: STRING,
            voicePresetId: STRING,
        },
        ["prompt", "sourceNodeIds"],
    ),
    defineTool(
        "generate_audio",
        "创建音频节点和来源连线，并按 Agent 自动生成设置决定是否提交现有音频任务链路。prompt 是实际朗读文本，instructions 是音色/演绎说明；sourceNodeIds 只放真实直接来源，独立生成必须传空数组。",
        { prompt: STRING, title: STRING, sourceNodeIds: STRING_ARRAY, voice: STRING, instructions: STRING },
        ["prompt", "sourceNodeIds"],
    ),
    defineTool("get_media_task_status", "读取图片、视频或音频节点的生成状态。", { nodeId: STRING }, ["nodeId"]),
];

export function normalizeCanvasAgentAction(name: unknown, args: unknown, id = nanoid()): CanvasAgentAction {
    if (typeof name !== "string" || !ACTION_NAME_SET.has(name)) throw new Error("模型返回了不允许的工具");
    if (args !== undefined && !isRecord(args)) throw new Error(name + " 的 arguments 必须是对象");
    const input = isRecord(args) ? args : {};
    const definition = canvasAgentToolDefinition(name);
    const { properties, required = [] } = definition.function.parameters;
    const unknownKeys = Object.keys(input).filter((key) => !Object.prototype.hasOwnProperty.call(properties, key));
    if (unknownKeys.length) throw new Error(name + " 不支持参数：" + unknownKeys.join("、"));
    const missingKeys = required.filter((key) => input[key] === undefined);
    if (missingKeys.length) throw new Error(name + " 的 arguments 缺少必填参数：" + missingKeys.join("、"));
    const actionName = name as CanvasAgentActionName;
    let normalized: Record<string, unknown> = {};

    switch (actionName) {
        case "get_canvas_summary":
        case "get_selected_nodes":
        case "get_generation_config":
        case "get_voice_presets":
            break;
        case "create_voice_preset":
        case "update_voice_preset": {
            const voicePresetId = actionName === "update_voice_preset" ? requiredString(input.voicePresetId, "voicePresetId") : undefined;
            const name = optionalString(input.name);
            const description = optionalString(input.description);
            if (name && Array.from(name).length > 100) throw new Error("作品名称最多 100 字");
            if (description && Array.from(description).length > 2000) throw new Error("作品说明最多 2000 字");
            if (actionName === "create_voice_preset" && !name) throw new Error("新建语音预设需要作品名称");
            let roles: Array<{ id?: string; alias: string; voiceDesign: string }> | undefined;
            if (input.roles !== undefined) {
                if (!Array.isArray(input.roles) || input.roles.length > 50) throw new Error("roles 必须是最多包含 50 项的数组");
                roles = input.roles.map((role) => {
                    if (!isRecord(role)) throw new Error("每个角色必须是对象");
                    const id = optionalString(role.id);
                    const alias = requiredString(role.alias, "alias");
                    const voiceDesign = requiredString(role.voiceDesign, "voiceDesign");
                    if (Array.from(alias).length > 80 || Array.from(voiceDesign).length > 2000) throw new Error("角色代称最多 80 字，声音设计最多 2000 字");
                    return { ...(id ? { id } : {}), alias, voiceDesign };
                });
            }
            if (actionName === "create_voice_preset" && !roles?.length) throw new Error("新建语音预设至少需要一个角色");
            if (actionName === "update_voice_preset" && !name && !description && roles === undefined) throw new Error("更新语音预设至少需要提供作品名称、说明或角色列表");
            normalized = { ...(voicePresetId ? { voicePresetId } : {}), ...(name ? { name } : {}), ...(description ? { description } : {}), ...(roles !== undefined ? { roles } : {}) };
            break;
        }
        case "delete_voice_preset":
            normalized = { voicePresetId: requiredString(input.voicePresetId, "voicePresetId") };
            break;
        case "create_style": {
            const name = requiredString(input.name, "name");
            const prompt = requiredString(input.prompt, "prompt");
            if (Array.from(name).length > 80 || Array.from(prompt).length > 4000) throw new Error("风格名称最多 80 字，风格描述最多 4000 字");
            const appliesTo = optionalString(input.appliesTo) || "both";
            if (!["image", "video", "both"].includes(appliesTo)) throw new Error("风格适用范围必须是 image、video 或 both");
            normalized = { name, prompt, appliesTo };
            break;
        }
        case "update_style": {
            const styleId = requiredString(input.styleId, "styleId");
            const name = optionalString(input.name);
            const prompt = optionalString(input.prompt);
            const appliesTo = optionalString(input.appliesTo);
            if (!name && !prompt && !appliesTo) throw new Error("update_style 至少需要提供 name、prompt 或 appliesTo");
            if ((name && Array.from(name).length > 80) || (prompt && Array.from(prompt).length > 4000)) throw new Error("风格名称最多 80 字，风格描述最多 4000 字");
            if (appliesTo && !["image", "video", "both"].includes(appliesTo)) throw new Error("风格适用范围必须是 image、video 或 both");
            normalized = { styleId, ...(name ? { name } : {}), ...(prompt ? { prompt } : {}), ...(appliesTo ? { appliesTo } : {}) };
            break;
        }
        case "query_canvas_nodes": {
            const nodeType = optionalString(input.type);
            if (nodeType && !NODE_TYPES.includes(nodeType)) throw new Error("无效的节点类型");
            normalized = {
                ...(optionalString(input.nodeId) ? { nodeId: optionalString(input.nodeId) } : {}),
                ...(optionalString(input.keyword) ? { keyword: optionalString(input.keyword) } : {}),
                ...(nodeType ? { type: nodeType } : {}),
                page: boundedInteger(input.page, 1, Number.MAX_SAFE_INTEGER) || 1,
                pageSize: boundedInteger(input.pageSize, 1, 50) || 20,
            };
            break;
        }
        case "get_node":
        case "get_upstream_nodes":
        case "get_downstream_nodes":
        case "get_connected_nodes":
        case "get_generation_task":
        case "get_media_task_status":
        case "delete_node":
            normalized = { nodeId: requiredString(input.nodeId, "nodeId") };
            break;
        case "delete_nodes": {
            const nodeIds = stringArray(input.nodeIds, "nodeIds");
            if (nodeIds.length < 2) throw new Error("delete_nodes 至少需要两个节点");
            normalized = { nodeIds };
            break;
        }
        case "read_skill_file":
            normalized = { skillId: requiredString(input.skillId, "skillId"), path: requiredString(input.path, "path") };
            break;
        case "delete_connection":
            normalized = { connectionId: requiredString(input.connectionId, "connectionId") };
            break;
        case "create_connection":
            normalized = {
                fromNodeId: requiredString(input.fromNodeId, "fromNodeId"),
                toNodeId: requiredString(input.toNodeId, "toNodeId"),
            };
            break;
        case "create_primary_script_node":
            normalized = {
                title: requiredString(input.title, "title"),
                content: requiredString(input.content, "content"),
                sourceNodeIds: stringArray(input.sourceNodeIds),
                projectTitle: requiredString(input.projectTitle, "projectTitle"),
            };
            break;
        case "create_text_node":
            normalized = {
                title: requiredString(input.title, "title"),
                content: requiredString(input.content, "content"),
                sourceNodeIds: stringArray(input.sourceNodeIds),
            };
            break;
        case "create_orientation_diagram": {
            if (!Array.isArray(input.objects) || input.objects.length < 1 || input.objects.length > 40) throw new Error("objects 必须包含 1 至 40 个方位图对象");
            const sourceNodeIds = optionalStringArray(input.sourceNodeIds, "sourceNodeIds");
            const objects = input.objects.map((value, index): CanvasOrientationObjectInput => {
                if (!isRecord(value)) throw new Error(`objects[${index}] 必须是对象`);
                const allowedKeys = ["type", "name", "x", "y", "angleDegrees", "gazeAngleDegrees", "viewAngleDegrees", "motionAngleDegrees", "motionDistance", "width", "height", "color"];
                const unknownKeys = Object.keys(value).filter((key) => !allowedKeys.includes(key));
                if (unknownKeys.length) throw new Error(`objects[${index}] 不支持参数：${unknownKeys.join("、")}`);
                const type = requiredString(value.type, `objects[${index}].type`);
                if (!ORIENTATION_OBJECT_TYPES.includes(type as CanvasOrientationObjectType)) throw new Error(`objects[${index}].type 类型不支持`);
                const objectType = type as CanvasOrientationObjectType;
                const name = requiredString(value.name, `objects[${index}].name`);
                if (Array.from(name).length > 80) throw new Error("对象名称最多 80 字");
                const angleDegrees = boundedNumber(value.angleDegrees, -360, 360);
                const gazeAngleDegrees = boundedNumber(value.gazeAngleDegrees, -360, 360);
                const viewAngleDegrees = boundedNumber(value.viewAngleDegrees, 10, 160);
                const motionAngleDegrees = boundedNumber(value.motionAngleDegrees, -360, 360);
                const motionDistance = boundedNumber(value.motionDistance, 0, 100);
                const width = boundedNumber(value.width, 2, 40);
                const height = boundedNumber(value.height, 2, 40);
                if (gazeAngleDegrees !== undefined && objectType !== "character") throw new Error("只有 character 支持 gazeAngleDegrees");
                if (viewAngleDegrees !== undefined && objectType !== "camera") throw new Error("只有 camera 支持 viewAngleDegrees");
                if ((width !== undefined || height !== undefined) && objectType !== "object" && objectType !== "segment") throw new Error("只有 object 和 segment 支持尺寸");
                if (height !== undefined && objectType === "segment") throw new Error("segment 不支持 height");
                if ((motionAngleDegrees === undefined) !== (motionDistance === undefined)) throw new Error("motionAngleDegrees 和 motionDistance 必须同时提供");
                const color = optionalString(value.color);
                if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error("对象颜色必须是六位十六进制颜色");
                return {
                    type: objectType,
                    name,
                    x: requiredBoundedNumber(value.x, `objects[${index}].x`, 0, 100),
                    y: requiredBoundedNumber(value.y, `objects[${index}].y`, 0, 100),
                    ...(angleDegrees !== undefined ? { angleDegrees } : {}),
                    ...(gazeAngleDegrees !== undefined ? { gazeAngleDegrees } : {}),
                    ...(viewAngleDegrees !== undefined ? { viewAngleDegrees } : {}),
                    ...(motionAngleDegrees !== undefined && motionDistance !== undefined ? { motionAngleDegrees, motionDistance } : {}),
                    ...(width !== undefined ? { width } : {}),
                    ...(height !== undefined ? { height } : {}),
                    ...(color ? { color } : {}),
                };
            });
            normalized = {
                title: requiredString(input.title, "title"),
                ...(sourceNodeIds ? { sourceNodeIds } : {}),
                objects,
            };
            break;
        }
        case "import_image_data": {
            const fileName = requiredString(input.fileName, "fileName");
            const mimeType = requiredString(input.mimeType, "mimeType");
            const dataBase64 = requiredString(input.dataBase64, "dataBase64");
            if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(mimeType)) throw new Error("仅支持 PNG、JPEG、WebP、GIF 或 AVIF 图片");
            if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64) || dataBase64.length > 14_000_000) throw new Error("图片数据无效或超过 10 MB");
            normalized = { fileName, mimeType, dataBase64 };
            break;
        }
        case "update_text_node":
            normalized = {
                nodeId: requiredString(input.nodeId, "nodeId"),
                ...(optionalString(input.title) ? { title: optionalString(input.title) } : {}),
                ...(optionalString(input.content) ? { content: optionalString(input.content) } : {}),
            };
            if (!normalized.title && !normalized.content) throw new Error("update_text_node 缺少 title 或 content");
            break;
        case "update_node":
            normalized = { nodeId: requiredString(input.nodeId, "nodeId"), title: requiredString(input.title, "title") };
            break;
        case "set_agent_state": {
            const phase = requiredString(input.phase, "phase") as CanvasAgentPhase;
            if (!PHASES.includes(phase)) throw new Error("无效的 Agent 创作阶段");
            const targetDurationSeconds = positiveNumber(input.targetDurationSeconds);
            normalized = {
                phase,
                ...(optionalString(input.brief) ? { brief: optionalString(input.brief) } : {}),
                ...(targetDurationSeconds !== undefined ? { targetDurationSeconds } : {}),
                ...(optionalString(input.approvedPlan) ? { approvedPlan: optionalString(input.approvedPlan) } : {}),
                ...(input.approvedNodeIds !== undefined ? { approvedNodeIds: stringArray(input.approvedNodeIds) } : {}),
                ...(input.referenceNodeIds !== undefined ? { referenceNodeIds: stringArray(input.referenceNodeIds) } : {}),
            };
            break;
        }
        case "create_group": {
            const nodeIds = stringArray(input.nodeIds);
            if (nodeIds.length < 2) throw new Error("create_group 至少需要两个节点");
            normalized = { nodeIds, ...(optionalString(input.title) ? { title: optionalString(input.title) } : {}) };
            break;
        }
        case "arrange_nodes":
            normalized = { nodeIds: stringArray(input.nodeIds) };
            break;
        case "merge_images": {
            const imageNodeIds = optionalStringArray(input.imageNodeIds, "imageNodeIds");
            const columns = boundedInteger(input.columns, 1, 5);
            const rows = boundedInteger(input.rows, 1, 5);
            if (imageNodeIds && (imageNodeIds.length < 2 || imageNodeIds.length > 25)) throw new Error("merge_images 需要 2 至 25 个图片节点 ID");
            if ((columns === undefined) !== (rows === undefined)) throw new Error("columns 和 rows 必须同时提供或同时省略");
            if (columns !== undefined && rows !== undefined && imageNodeIds && imageNodeIds.length > columns * rows) throw new Error("布局格数不足以容纳所有图片");
            normalized = {
                ...(imageNodeIds ? { imageNodeIds } : {}),
                ...(columns !== undefined && rows !== undefined ? { columns, rows } : {}),
                ...(optionalString(input.title) ? { title: optionalString(input.title) } : {}),
            };
            break;
        }
        case "generate_image":
        case "edit_image": {
            const sourceNodeIds = optionalStringArray(input.sourceNodeIds, "sourceNodeIds");
            normalized = {
                prompt: requiredString(input.prompt, "prompt"),
                ...(sourceNodeIds ? { sourceNodeIds } : {}),
                ...(optionalString(input.title) ? { title: optionalString(input.title) } : {}),
                ...(optionalString(input.size) ? { size: optionalString(input.size) } : {}),
                ...(boundedInteger(input.count, 1, 15) ? { count: boundedInteger(input.count, 1, 15) } : {}),
                ...(optionalString(input.styleId) ? { styleId: optionalString(input.styleId) } : {}),
            };
            if (actionName === "edit_image" && sourceNodeIds && !sourceNodeIds.length) throw new Error("edit_image 缺少图片来源节点");
            break;
        }
        case "generate_video": {
            const sourceNodeIds = optionalStringArray(input.sourceNodeIds, "sourceNodeIds");
            const seconds = boundedInteger(input.seconds, -1, 30);
            if (input.model !== undefined) optionalString(input.model);
            if (input.generateAudio !== undefined && typeof input.generateAudio !== "boolean") throw new Error("generateAudio 必须是布尔值");
            normalized = {
                prompt: requiredString(input.prompt, "prompt"),
                ...(sourceNodeIds ? { sourceNodeIds } : {}),
                ...(optionalString(input.title) ? { title: optionalString(input.title) } : {}),
                ...(optionalString(input.size) ? { size: optionalString(input.size) } : {}),
                ...(seconds !== undefined ? { seconds } : {}),
                ...(typeof input.generateAudio === "boolean" ? { generateAudio: input.generateAudio } : {}),
                ...(optionalString(input.styleId) ? { styleId: optionalString(input.styleId) } : {}),
                ...(optionalString(input.voicePresetId) ? { voicePresetId: optionalString(input.voicePresetId) } : {}),
            };
            break;
        }
        case "generate_audio": {
            const sourceNodeIds = optionalStringArray(input.sourceNodeIds, "sourceNodeIds");
            normalized = {
                prompt: requiredString(input.prompt, "prompt"),
                ...(sourceNodeIds ? { sourceNodeIds } : {}),
                ...(optionalString(input.title) ? { title: optionalString(input.title) } : {}),
                ...(optionalString(input.voice) ? { voice: optionalString(input.voice) } : {}),
                ...(optionalString(input.instructions) ? { instructions: optionalString(input.instructions) } : {}),
            };
            break;
        }
    }

    return { id, name: actionName, arguments: normalized };
}

export async function parseCanvasAgentJson(content: string, { allowRepair = false }: { allowRepair?: boolean } = {}): Promise<ParsedCanvasAgentJson> {
    const json = extractJsonObject(content);
    let actionPayload = /[{,]\s*["']?actions["']?\s*:/.test(content);
    if (!json && !actionPayload) return { parsed: false, actions: [], reply: content.trim() };
    try {
        let payload: unknown;
        try {
            payload = JSON.parse(json);
        } catch {
            if (!allowRepair) throw new Error("工具 JSON 不是合法 JSON");
            const repairSource = json || stripJsonFence(content);
            const sourceStructure = inspectJsonStructure(repairSource);
            if (!sourceStructure.complete) throw new Error("JSON 输出被截断，本批操作未执行");
            const { jsonrepair } = await import("jsonrepair");
            const repaired = jsonrepair(repairSource);
            if (inspectJsonStructure(repaired).tokens !== sourceStructure.tokens) throw new Error("JSON 修复改变了操作结构，本批操作未执行");
            payload = JSON.parse(repaired);
        }
        if (!isRecord(payload) || !Object.prototype.hasOwnProperty.call(payload, "actions")) return { parsed: false, actions: [], reply: content.trim() };
        actionPayload = true;
        if (!Array.isArray(payload.actions)) throw new Error("actions 必须是数组");
        if (payload.actions.length > 12) throw new Error("单次最多执行 12 个画布操作，请拆分调用");
        const outerKeys = Object.keys(payload).filter((key) => key !== "actions" && key !== "reply");
        if (outerKeys.length) throw new Error("JSON 外层不支持字段：" + outerKeys.join("、") + "；工具参数必须放在对应 action 的 arguments 中");
        const actions = payload.actions.map((item) => {
            if (!isRecord(item)) throw new Error("actions 中的每项必须是工具调用对象");
            const name = item.tool || item.name;
            const misplacedKeys = Object.keys(item).filter((key) => !["id", "tool", "name", "arguments"].includes(key));
            let args = item.arguments;
            if (misplacedKeys.length) {
                if (typeof name !== "string" || !ACTION_NAME_SET.has(name)) throw new Error("模型返回了不允许的工具");
                if (args !== undefined && !isRecord(args)) throw new Error(name + " 的 arguments 必须是对象");
                const supported = canvasAgentToolDefinition(name).function.parameters.properties;
                const unsupported = misplacedKeys.filter((key) => !Object.prototype.hasOwnProperty.call(supported, key));
                if (unsupported.length) throw new Error(name + " 不支持参数：" + unsupported.join("、"));
                const normalizedArgs = { ...(isRecord(args) ? args : {}) };
                const conflicts = misplacedKeys.filter((key) => Object.prototype.hasOwnProperty.call(normalizedArgs, key));
                if (conflicts.length) throw new Error(conflicts.join("、") + " 同时出现在 arguments 内外层");
                misplacedKeys.forEach((key) => { normalizedArgs[key] = item[key]; });
                args = normalizedArgs;
            }
            return normalizeCanvasAgentAction(name, args, typeof item.id === "string" && item.id ? item.id : nanoid());
        });
        return { parsed: true, actions, reply: typeof payload.reply === "string" ? payload.reply.trim() : "" };
    } catch (error) {
        if (actionPayload) return { parsed: false, actions: [], reply: "", error: error instanceof Error ? error.message : "工具 JSON 格式错误" };
        return { parsed: false, actions: [], reply: content.trim() };
    }
}

function canvasAgentToolDefinition(name: string) {
    return name === "read_skill_file" ? CANVAS_AGENT_SKILL_FILE_TOOL : CANVAS_AGENT_TOOLS.find((tool) => tool.function.name === name)!;
}

export function canvasAgentActionLabel(action: CanvasAgentAction) {
    const labels: Record<CanvasAgentActionName, string> = {
        get_canvas_summary: "正在读取画布",
        get_selected_nodes: "正在读取选中节点",
        query_canvas_nodes: "正在查找画布节点",
        get_node: "正在读取节点",
        get_upstream_nodes: "正在读取上游节点",
        get_downstream_nodes: "正在读取下游节点",
        get_connected_nodes: "正在读取关联节点",
        get_generation_config: "正在读取生成配置",
        get_voice_presets: "正在读取语音预设",
        create_voice_preset: "正在创建语音预设",
        update_voice_preset: "正在更新语音预设",
        delete_voice_preset: "正在删除语音预设",
        create_style: "正在创建生成风格",
        update_style: "正在更新生成风格",
        get_generation_task: "正在读取任务状态",
        read_skill_file: "正在读取 Skill 文件",
        set_agent_state: "正在保存创作进度",
        create_primary_script_node: "正在创建主剧本节点",
        create_text_node: "正在创建文本节点",
        create_orientation_diagram: "正在绘制方位图",
        import_image_data: "正在导入本地图片",
        update_text_node: "正在更新文本节点",
        update_node: "正在更新节点",
        delete_node: "正在删除节点",
        delete_nodes: "正在批量删除节点",
        create_connection: "正在创建连线",
        delete_connection: "正在删除连线",
        create_group: "正在创建分组",
        arrange_nodes: "正在整理画布",
        merge_images: "正在合并图片",
        generate_image: "正在创建图片节点",
        edit_image: "正在创建图片编辑节点",
        generate_video: "正在创建视频节点",
        generate_audio: "正在创建音频节点",
        get_media_task_status: "正在读取媒体任务",
    };
    return labels[action.name];
}

export function isCanvasAgentMediaAction(action: CanvasAgentAction) {
    return action.name === "generate_image" || action.name === "edit_image" || action.name === "generate_video" || action.name === "generate_audio";
}

export function userLikelyRequestedCanvasAction(text: string) {
    return /(?:创建|新增|插入|修改|更新|删除|连接|连线|分组|整理|合并|拼图|拼版|生成|生图|执行|拆成|拆分|放到画布|开始做|(?:做|制作|添加|补充|移除|去掉).{0,8}(?:视频|音频|配音|旁白))/i.test(text);
}

function extractJsonObject(content: string) {
    const trimmed = stripJsonFence(content);
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    return start >= 0 && end > start ? trimmed.slice(start, end + 1) : "";
}

function stripJsonFence(content: string) {
    return content.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
}

function inspectJsonStructure(value: string) {
    const start = value.indexOf("{");
    if (start < 0) return { complete: false, tokens: "" };
    const stack: string[] = [];
    let quote = "";
    let escaped = false;
    let tokens = "";
    let rootEnd = -1;

    for (let index = start; index < value.length; index++) {
        const char = value[index];
        if (rootEnd >= 0) continue;
        if (quote) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === quote) quote = "";
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            continue;
        }
        if (char === "{" || char === "[") {
            stack.push(char);
            tokens += char;
            continue;
        }
        if (char !== "}" && char !== "]") continue;
        tokens += char;
        const open = stack.pop();
        if ((char === "}" && open !== "{") || (char === "]" && open !== "[")) return { complete: false, tokens };
        if (!stack.length) rootEnd = index;
    }
    return { complete: rootEnd >= 0 && !value.slice(rootEnd + 1).trim(), tokens };
}

function requiredString(value: unknown, key: string) {
    if (typeof value !== "string") throw new Error(key + " 必须是字符串");
    const text = value.trim();
    if (!text) throw new Error(key + " 不能为空");
    return text;
}

function optionalString(value: unknown) {
    if (value === undefined) return "";
    if (typeof value !== "string") throw new Error("可选文本参数必须是字符串");
    return value.trim();
}

function stringArray(value: unknown, key = "节点 ID") {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error(key + " 必须是字符串数组");
    if (value.length > 50) throw new Error("节点 ID 数组最多允许 50 项，请拆分调用");
    return [...new Set(value.map((item) => {
        if (typeof item !== "string" || !item.trim()) throw new Error(key + " 必须是字符串数组");
        return item.trim();
    }))];
}

function optionalStringArray(value: unknown, key: string) {
    if (value === undefined) return undefined;
    return stringArray(value, key);
}

function positiveNumber(value: unknown) {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1) throw new Error("数值必须是大于等于 1 的数字");
    return value;
}

function boundedInteger(value: unknown, min: number, max: number) {
    const number = boundedNumber(value, min, max);
    if (number !== undefined && !Number.isInteger(number)) throw new Error("数值必须是整数");
    return number;
}

function boundedNumber(value: unknown, min: number, max: number) {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new Error("数值必须在 " + min + " 到 " + max + " 之间");
    return value;
}

function requiredBoundedNumber(value: unknown, key: string, min: number, max: number) {
    const number = boundedNumber(value, min, max);
    if (number === undefined) throw new Error(key + " 必须是数字");
    return number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
