/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toAnthropicConversation } from '../models/anthropicMessages';
import { ChatMessage, FetchLike, LocalEndpoint, LocalModel } from '../models/localModels';
import { visionFromName } from '../models/modelCapabilities';
import { OllamaProvider } from '../models/providers/ollama';
import { OpenAICompatibleProvider } from '../models/providers/openaiCompatible';

const message: ChatMessage = { role: 'user', content: 'What is in this screenshot?', images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }] };

function capture(): { fetchFn: FetchLike; bodies: Record<string, unknown>[] } {
	const bodies: Record<string, unknown>[] = [];
	const fetchFn: FetchLike = async (_url, init) => {
		bodies.push(JSON.parse(String(init?.body)));
		return new Response('{"message":{"content":"ok"},"done":true}\n', { status: 200 });
	};
	return { fetchFn, bodies };
}

async function drain(it: AsyncIterable<unknown>): Promise<void> {
	try {
		for await (const _ of it) { /* consume */ }
	} catch {
		// the fake stream format differs per provider; only the request body matters here
	}
}

suite('LocalCode - images in chat', () => {

	test('vision models are recognized by name and Ollama families', () => {
		assert.deepStrictEqual(
			['qwen2.5vl:7b', 'llama3.2-vision:11b', 'gemma3:4b', 'gemma3n:e4b', 'llava:7b', 'qwen2.5-coder:14b', 'claude-sonnet-4-5', 'gpt-4o-mini', 'deepseek-r1:8b'].map(n => visionFromName(n)),
			[true, true, true, false, true, false, true, true, false]);
		assert.strictEqual(visionFromName('custom-model', ['llama', 'clip']), true);
	});

	test('each provider sends images in its own format', async () => {
		const ollamaEp: LocalEndpoint = { id: 'o', kind: 'ollama', label: 'Ollama', baseUrl: 'http://h:11434' };
		const openaiEp: LocalEndpoint = { id: 'l', kind: 'openai-compatible', label: 'LM Studio', baseUrl: 'http://h:1234' };
		const o = capture();
		await drain(new OllamaProvider(o.fetchFn).chat({ model: { id: 'x', name: 'qwen2.5vl', endpoint: ollamaEp } as LocalModel, messages: [message] }));
		const l = capture();
		await drain(new OpenAICompatibleProvider(l.fetchFn).chat({ model: { id: 'y', name: 'vlm', endpoint: openaiEp } as LocalModel, messages: [message] }));
		const anthropic = toAnthropicConversation([message]);
		assert.deepStrictEqual({
			ollama: (o.bodies[0].messages as Record<string, unknown>[])[0].images,
			openai: (l.bodies[0].messages as Record<string, unknown>[])[0].content,
			anthropic: anthropic.messages[0].content,
		}, {
			ollama: ['iVBORw0KGgo='],
			openai: [{ type: 'text', text: 'What is in this screenshot?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }],
			anthropic: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }, { type: 'text', text: 'What is in this screenshot?' }],
		});
	});
});
