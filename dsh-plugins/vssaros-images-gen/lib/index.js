import { downloadLightAIImage, IMAGE_TYPES, MAX_IMAGE_BYTES } from './result-download.js';
import { createGifRoute, findGifRef, gifFrameCodec, GIF_EDIT, GIF_MIME, makeEditedGif, readGifFile, readGifId, saveGifFile, validatedGif } from './gif-host.js';
export { downloadLightAIImage } from './result-download.js';

export const name = 'vssaros-images-gen';
export const inject = ['tools'];

const MODELS = 'vssaros_images_models';
const GENERATE = 'vssaros_images_generate';
const BATCH = 'vssaros_images_batch';
const EDIT = 'vssaros_images_edit';
const MAX_PROMPT_CHARS = 8_000;
const MAX_BATCH = 10;
const MAX_RESULTS_PER_PROMPT = 4;
const FULL_ID = /^sha256:[0-9a-f]{64}$/i;
const ATTACHMENT_HANDLE = /^sha256:[0-9a-f]{8,64}$/i;
// Only these image routes consume imageInput in vssaros-bridge/lightaiGen.js.
const EDIT_MODELS = new Set(['picture_banana_2', 'picture_gpt_image_2', 'picture_seedream_50']);

const text = description => ({ type: 'string', ...(description ? { description } : {}) });
const bool = { type: 'boolean' };
const integer = { type: 'integer' };
const array = items => ({ type: 'array', items });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const attachmentSchema = object({
	attachmentId: text(), mediaType: { type: 'string', enum: IMAGE_TYPES }, bytes: integer, width: integer, height: integer,
	name: text(), originalDimensions: object({ width: integer, height: integer }),
}, ['attachmentId', 'mediaType', 'bytes', 'width', 'height']);
const fileAttachmentSchema = object({ attachmentId: text(), bytes: integer, name: text() });
const imagesSchema = array(object({ attachment: attachmentSchema, originalGif: fileAttachmentSchema }, ['attachment']));
const singleSchema = object({ modelId: text(), images: imagesSchema });
const batchSchema = object({ modelId: text(), cancelled: bool, results: array({ oneOf: [
	object({ index: integer, ok: { type: 'boolean', const: true }, images: imagesSchema }),
	object({ index: integer, ok: { type: 'boolean', const: false }, error: text() }),
] }) });
const catalogSchema = object({ signedIn: bool, defaultModel: text(), models: array(object({ id: text(), name: text(), supportsEdit: bool })) });
const promptField = text('图片提示词，1–8000 字符。');
const modelField = text('可选 LightAI 模型 id；留空使用可用的默认模型。');

function assertArgs(args, keys) {
	if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !keys.includes(key))) {
		throw new Error('输入字段无效；不接受额外参数或外部图片来源');
	}
}

function readPrompt(value) {
	if (typeof value !== 'string' || !value.trim() || value.length > MAX_PROMPT_CHARS) {
		throw new Error('提示词不能为空，且最多 8000 字符');
	}
	return value.trim();
}

function requireLightAI(get) {
	const lightAI = get('vssarosLightAI');
	if (!lightAI || typeof lightAI.status !== 'function' || typeof lightAI.models !== 'function' || typeof lightAI.generate !== 'function') {
		throw new Error('当前宿主未提供 LightAI 生成服务');
	}
	return lightAI;
}

async function readCatalog(lightAI, signal) {
	signal?.throwIfAborted();
	let status, catalog;
	try { [status, catalog] = await Promise.all([lightAI.status(), lightAI.models('image')]); } catch {
		signal?.throwIfAborted();
		throw new Error('读取 LightAI 登录状态或图像模型目录失败');
	}
	signal?.throwIfAborted();
	const models = (Array.isArray(catalog?.models) ? catalog.models : [])
		.filter(entry => typeof entry?.id === 'string' && /^picture_[a-z0-9_]+$/.test(entry.id) && entry.id.length <= 80)
		.map(entry => ({ id: entry.id, name: typeof entry.name === 'string' ? entry.name.slice(0, 120) : entry.id, supportsEdit: EDIT_MODELS.has(entry.id) }));
	const defaultModel = models.find(entry => entry.id === catalog?.defaultModel)?.id ?? models[0]?.id ?? '';
	return { signedIn: status?.signedIn === true, models, defaultModel };
}

function selectModel(catalog, supplied, editing) {
	if (!catalog.signedIn) { throw new Error('LightAI 尚未登录，请在设置中登录后重试'); }
	if (supplied !== undefined && (typeof supplied !== 'string' || supplied.length > 80)) { throw new Error('LightAI 模型 id 无效'); }
	const selected = supplied?.trim() || (editing && !EDIT_MODELS.has(catalog.defaultModel)
		? catalog.models.find(entry => entry.supportsEdit)?.id : catalog.defaultModel);
	if (!selected || !catalog.models.some(entry => entry.id === selected)) { throw new Error('没有匹配的可用 LightAI 图像模型'); }
	if (editing && !EDIT_MODELS.has(selected)) { throw new Error('所选 LightAI 模型不支持参考图改图'); }
	return selected;
}

function imageLimit(attachments) {
	const limit = attachments.imageLimits?.maxImageBytes;
	return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_IMAGE_BYTES) : MAX_IMAGE_BYTES;
}

function authorizedRef(session, handle) {
	if (typeof handle !== 'string' || !ATTACHMENT_HANDLE.test(handle.trim())) {
		throw new Error('只接受当前会话图片附件的 sha256 ID，不接受 URL、路径或 Base64');
	}
	if (!session || typeof session.deriveMessages !== 'function') { throw new Error('无法验证当前会话图片附件的归属'); }
	const wanted = handle.trim().toLowerCase();
	const hits = new Map();
	// Host-admitted image blocks prove membership; text and file blocks do not.
	// In particular, never synthesize a store reference from the model's ID.
	for (const message of session.deriveMessages()) {
		for (const block of Array.isArray(message?.content) ? message.content : []) {
			const ref = block?.type === 'image' ? block.attachment : undefined;
			if (typeof ref?.attachmentId !== 'string' || !FULL_ID.test(ref.attachmentId)) { continue; }
			const id = ref.attachmentId.toLowerCase();
			if (id.startsWith(wanted)) { hits.set(id, ref); }
		}
	}
	if (hits.size !== 1) { throw new Error(hits.size ? '当前会话中有多个图片附件匹配该前缀，请提供完整 ID' : '图片附件未获当前会话授权，请先将参考图附到本会话'); }
	return hits.values().next().value;
}

async function readReference(attachments, ref, signal) {
	const maxBytes = imageLimit(attachments);
	if (!Number.isSafeInteger(ref.bytes) || ref.bytes < 1 || ref.bytes > maxBytes) { throw new Error('参考图附件超过允许的大小或为空'); }
	let image;
	try { image = await attachments.readImage(ref, signal); } catch {
		signal?.throwIfAborted();
		throw new Error('无法读取或验证当前会话参考图附件');
	}
	signal?.throwIfAborted();
	if (!(image?.data instanceof Uint8Array) || image.data.length !== ref.bytes || !IMAGE_TYPES.includes(image.ref?.mediaType)) {
		throw new Error('参考图附件无有效图片内容');
	}
	return `data:${image.ref.mediaType};base64,${Buffer.from(image.data).toString('base64')}`;
}

function usableResultRef(ref) {
	return typeof ref?.attachmentId === 'string' && FULL_ID.test(ref.attachmentId) && IMAGE_TYPES.includes(ref.mediaType)
		&& [ref.bytes, ref.width, ref.height].every(value => Number.isSafeInteger(value) && value > 0);
}

async function generateImageResults({ lightAI, prompt, modelId, imageInput, signal }) {
	signal?.throwIfAborted();
	let result;
	try { result = await lightAI.generate('image', { prompt, modelId, ...(imageInput ? { imageInput } : {}) }, { signal }); } catch {
		signal?.throwIfAborted();
		// Upstream exceptions can include the raw HTTP body or signed result URL.
		throw new Error('LightAI 图像任务失败，请检查登录、模型状态或稍后重试');
	}
	signal?.throwIfAborted();
	if (!Array.isArray(result?.images) || !result.images.length) { throw new Error('LightAI 没有返回图像'); }
	if (result.images.length > MAX_RESULTS_PER_PROMPT) { throw new Error('LightAI 返回的图像数量超过单条提示词的 4 张上限'); }
	return result.images;
}

async function saveGeneratedImage(attachments, input, name, signal, requireOriginal = false) {
	const isGif = input.mediaType === GIF_MIME;
	let retainOriginal = isGif;
	if (isGif) {
		try { validatedGif(input.data); } catch (error) {
			if (requireOriginal || error?.code !== 'GIF_LIMIT') { throw error; }
			// The Host still fully validates the image for the existing static preview.
			// This GIF is outside our editing budget and must not become an original.
			retainOriginal = false;
		}
	}
	const extension = input.mediaType === 'image/jpeg' ? 'jpg' : input.mediaType.split('/')[1];
	const fileName = `${name}.${extension}`;
	try {
		const attachment = await attachments.saveImage({ ...input, name: fileName });
		if (!usableResultRef(attachment)) { throw new Error('Invalid attachment reference'); }
		signal?.throwIfAborted();
		if (!retainOriginal || (!requireOriginal && typeof attachments.saveFile !== 'function')) { return { attachment }; }
		let originalGif;
		try { originalGif = await saveGifFile(attachments, input.data, fileName); } catch (error) {
			signal?.throwIfAborted();
			if (!requireOriginal && error?.code === 'ATTACHMENT_FILES_UNSUPPORTED') { return { attachment }; }
			throw error;
		}
		signal?.throwIfAborted();
		return { attachment, originalGif };
	} catch {
		signal?.throwIfAborted();
		throw new Error(isGif ? '保存 GIF 预览或原件到 DSH 会话附件失败' : '保存生成图片到 DSH 会话附件失败');
	}
}

async function archiveGeneration(context) {
	const { attachments, modelId, signal, download } = context;
	const images = [];
	for (const image of await generateImageResults(context)) {
		const input = await download(image?.url, { signal, maxBytes: imageLimit(attachments) });
		signal?.throwIfAborted();
		images.push(await saveGeneratedImage(attachments, input, `lightai-${images.length + 1}`, signal));
	}
	signal?.throwIfAborted();
	return { modelId, images };
}

function renderImages(_args, value) {
	const blocks = [{ type: 'text', text: JSON.stringify(value) }];
	for (const row of value.results ?? [value]) {
		for (const { attachment, originalGif } of row.images ?? []) {
			blocks.push({ type: 'image', attachment });
			if (originalGif) { blocks.push({ type: 'file', attachment: originalGif }); }
		}
	}
	return blocks;
}

function mutationOutput(schema) {
	return { schema, render: renderImages, presentationMeta: (_args, value) => value };
}

export function createToolDefinitions(get, download = downloadLightAIImage, createFrameCodec = gifFrameCodec) {
	async function prepare(args, exec, ref, editing = !!ref) {
		const signal = exec?.signal;
		signal?.throwIfAborted();
		const lightAI = requireLightAI(get);
		const attachments = get('attachments');
		if (!attachments || typeof attachments.saveImage !== 'function' || (ref && typeof attachments.readImage !== 'function')) {
			throw new Error('当前宿主未提供所需的 DSH 附件服务');
		}
		const catalog = await readCatalog(lightAI, signal);
		const modelId = selectModel(catalog, args.model, editing);
		const imageInput = ref ? await readReference(attachments, ref, signal) : undefined;
		return { lightAI, attachments, modelId, imageInput, signal, download };
	}
	return [
		{
			name: MODELS, description: '查询当前宿主 LightAI 图像模型、默认模型和登录状态，不生成图片。',
			parameters: object({}), output: { schema: catalogSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
			async execute(args, exec) { assertArgs(args, []); return readCatalog(requireLightAI(get), exec?.signal); },
		},
		{
			name: GENERATE, description: '用 LightAI 按一条提示词生成图像并保存为聊天附件；审批后才会提交，可能产生费用。',
			parameters: object({ prompt: promptField, model: modelField }, ['prompt']), output: mutationOutput(singleSchema),
			async execute(args, exec) {
				assertArgs(args, ['prompt', 'model']);
				const prompt = readPrompt(args.prompt);
				return archiveGeneration({ ...await prepare(args, exec), prompt });
			},
		},
		{
			name: BATCH, description: '经一次审批后按输入顺序提交 LightAI 生图任务（每条可能产生费用），逐项报告结果。',
			parameters: object({ prompts: array(promptField), model: modelField }, ['prompts']), output: mutationOutput(batchSchema),
			async execute(args, exec) {
				assertArgs(args, ['prompts', 'model']);
				if (!Array.isArray(args.prompts) || args.prompts.length < 1 || args.prompts.length > MAX_BATCH) { throw new Error('批量需要 1–10 条提示词'); }
				const prompts = args.prompts.map(readPrompt);
				const context = await prepare(args, exec);
				const results = [];
				for (const [index, prompt] of prompts.entries()) {
					if (context.signal?.aborted) { break; }
					try {
						const { images } = await archiveGeneration({ ...context, prompt });
						results.push({ index, ok: true, images });
					} catch (error) {
						if (context.signal?.aborted) { break; }
						results.push({ index, ok: false, error: error instanceof Error ? error.message : 'LightAI 图像处理失败' });
					}
				}
				return { modelId: context.modelId, cancelled: context.signal?.aborted === true, results };
			},
		},
		{
			name: EDIT, description: '用 LightAI 按提示词编辑当前会话的一张图片附件；审批后才会提交，可能产生费用。',
			parameters: object({ prompt: promptField, attachmentId: text('当前会话图片附件的 sha256 ID，也可用当前会话内唯一的 8 位以上前缀。'), model: modelField }, ['prompt', 'attachmentId']), output: mutationOutput(singleSchema),
			async execute(args, exec) {
				assertArgs(args, ['prompt', 'attachmentId', 'model']);
				const prompt = readPrompt(args.prompt);
				const ref = authorizedRef(exec?.agent?.session, args.attachmentId);
				return archiveGeneration({ ...await prepare(args, exec, ref), prompt });
			},
		},
		{
			name: GIF_EDIT, description: '用 LightAI 编辑本插件在当前会话保存的 GIF 原件中的一帧（从 1 开始），其余帧和时序保留为新 GIF，不覆盖原件；审批后上传所选帧，可能产生费用。',
			parameters: object({ attachmentId: text('本插件 GIF 原件 originalGif.attachmentId 的完整 sha256 ID。'),
				frame: { ...integer, description: '要编辑的 GIF 帧编号，从 1 开始。' }, prompt: promptField, model: modelField }, ['attachmentId', 'frame', 'prompt']),
			output: mutationOutput(singleSchema),
			async execute(args, exec) {
				assertArgs(args, ['attachmentId', 'frame', 'prompt', 'model']);
				const prompt = readPrompt(args.prompt);
				const id = readGifId(args.attachmentId);
				if (!Number.isSafeInteger(args.frame) || args.frame < 1) { throw new Error('GIF 帧编号必须是从 1 开始的整数'); }
				const signal = exec?.signal;
				signal?.throwIfAborted();
				const sessionId = exec?.agent?.session?.id;
				let ref;
				if (typeof sessionId === 'string') {
					try { ref = await findGifRef(get('sessionQuery'), sessionId, id); } catch { signal?.throwIfAborted(); }
				}
				signal?.throwIfAborted();
				if (!ref) { throw new Error('GIF 原件未获当前会话授权；请使用本插件结果中原件的完整附件 ID'); }
				const attachments = get('attachments');
				if (typeof attachments?.saveFile !== 'function') { throw new Error('当前宿主未提供 GIF 原件保存服务'); }
				let source;
				try { source = await readGifFile(attachments, ref, signal); } catch {
					signal?.throwIfAborted();
					throw new Error('无法读取或验证当前会话 GIF 原件');
				}
				const gif = validatedGif(source);
				const index = args.frame - 1;
				if (index >= gif.frames.length) { throw new Error(`GIF 帧编号超出范围；此原件共 ${gif.frames.length} 帧`); }
				const codec = createFrameCodec();
				let inputPng;
				try { inputPng = await codec.encodePng(gif, gif.frames[index]); } catch {
					signal?.throwIfAborted();
					throw new Error('无法将所选 GIF 合成帧转换为 PNG');
				}
				if (!inputPng?.length || inputPng.length > imageLimit(attachments)) { throw new Error('所选 GIF 帧的 PNG 大小超过参考图限制'); }
				const context = await prepare(args, exec, undefined, true);
				const imageInput = `data:image/png;base64,${Buffer.from(inputPng).toString('base64')}`;
				const [result] = await generateImageResults({ ...context, prompt, imageInput });
				// One frame accepts one replacement. A provider may return variations;
				// consume only the first result in the provider’s order.
				const replacement = await download(result?.url, { signal, maxBytes: imageLimit(attachments) });
				signal?.throwIfAborted();
				const rgba = await codec.decodeReplacement(replacement, gif);
				signal?.throwIfAborted();
				const data = makeEditedGif(gif, index, rgba);
				const image = await saveGeneratedImage(attachments, { data, mediaType: GIF_MIME }, `lightai-frame-${args.frame}-edit`, signal, true);
				return { modelId: context.modelId, images: [image] };
			},
		},
	];
}

export function apply(ctx) {
	ctx.effect(() => ctx.on('tools/pre-execute', (exec, next) => {
		if (exec.name !== GENERATE && exec.name !== EDIT && exec.name !== BATCH && exec.name !== GIF_EDIT) { return next(); }
		if (exec.name === GIF_EDIT) {
			const reason = '允许将所选 GIF 帧上传至 LightAI 并提交 1 条改图任务？此任务可能产生费用，不会上传整个 GIF。';
			return { kind: 'ask', reason, displayReason: { zh: reason, en: 'Upload the selected GIF frame (not the entire GIF) and submit one LightAI image editing task? Fees may apply.' } };
		}
		const count = exec.name === BATCH ? (Array.isArray(exec.arguments?.prompts) ? exec.arguments.prompts.length : MAX_BATCH) : 1;
		const reason = `允许向 LightAI 提交 ${count} 条图片任务？每条都可能产生费用；改图会上传本会话参考图。`;
		return { kind: 'ask', reason, displayReason: { zh: reason, en: `Submit ${count} LightAI image task(s)? Each may incur fees. Editing uploads the selected conversation image.` } };
	}));
	for (const definition of createToolDefinitions(service => ctx.get(service))) {
		ctx.effect(() => ctx.tools.register(definition));
	}
	ctx.inject?.(['webServer', 'sessionQuery', 'attachments'], page => page.effect(() => page.webServer.register(createGifRoute(page))));
}
