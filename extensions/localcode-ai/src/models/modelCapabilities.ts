/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Which models can see images (no vscode import).

const VISION = /llava|bakllava|llama3\.2-vision|llama4|-vl\b|-vl[:-]|qwen2\.?5-?vl|qwen3-?vl|vision|gemma3(?!n)|gemma-3(?!n)|minicpm-v|moondream|pixtral|mistral-small3\.[12]|granite3\.2-vision|internvl|glm-4\.?\dv|claude-3|claude-(opus|sonnet|haiku)-[4-9]|gpt-4o|gpt-4\.1|gpt-5|\bo[34](-mini)?\b|gemini/i;

/** Whether a model can take images, from its name and (Ollama) model families such as "clip". */
export function visionFromName(name: string, families: readonly string[] = []): boolean {
	return VISION.test(name) || families.some(f => /clip|mllama|vl$/i.test(f));
}

/** Image types every provider accepts. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Most images per message and largest image, to keep requests reasonable. */
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
