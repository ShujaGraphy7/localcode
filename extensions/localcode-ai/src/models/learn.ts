/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Most concepts recorded for one answer. */
const MAX_CONCEPTS = 3;

/**
 * System prompt rules for Learn mode: the assistant acts as a tutor that guides the student to the
 * answer instead of writing it for them, and ends with a `Concepts:` line that is parsed by
 * {@link ConceptTrailerFilter}.
 */
export function tutorInstructions(allowSolutions: boolean): string {
	return [
		'Learn mode is on: the user is a student learning to program. Act as a patient tutor, not as someone who does the work for them.',
		'- Start with guiding questions and hints that lead the student to the answer themselves.',
		'- When there is an error, explain step by step what it means and how to find its cause.',
		'- Code snippets are at most 3 lines and only show a concept. Never write the complete solution.',
		'- Do not edit, create or run files for the student; tell them what to try instead.',
		'- End with a short "Try this next:" step the student can do on their own.',
		allowSolutions
			? '- Give the complete solution only if the student explicitly asks for it.'
			: '- Never give the complete solution, even if the student asks. If they ask, kindly explain that their teacher turned full solutions off, and give the next hint instead.',
		'- The very last line of every answer is exactly `Concepts: <comma-separated 1-3 programming concepts practiced>`, for example `Concepts: loops, null checks`.',
	].join('\n');
}

/** A whole line that is the concepts trailer, also in bold (`**Concepts:**`, `**Concepts**:`). */
const CONCEPTS_LINE = /^\s*[*_]{0,2}concepts[*_]{0,2}\s*:[*_]{0,2}(?<values>.*)$/i;

/** Whether an unfinished line could still become a concepts trailer. */
function couldBecomeConceptsLine(line: string): boolean {
	const start = line.replace(/^\s*[*_]{0,2}/, '').toLowerCase();
	return 'concepts'.startsWith(start) || /^concepts[*_]{0,2}\s*$/.test(start) || CONCEPTS_LINE.test(line);
}

function parseConcepts(values: string): string[] {
	const out: string[] = [];
	for (const raw of values.replace(/[*_`]/g, '').split(/[,;]/)) {
		const name = raw.trim().replace(/\.+$/, '').trim().split(/\s+/).map(w => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase())).join(' ');
		if (name && !out.includes(name)) {
			out.push(name);
		}
	}
	return out.slice(0, MAX_CONCEPTS);
}

/**
 * Removes the trailing `Concepts: …` line of a Learn mode answer while it streams. `push` returns
 * the text that is safe to show now and holds back anything that could still turn out to be the
 * trailer (across chunk boundaries). A `Concepts:` line followed by more text is not a trailer and
 * is shown; `Concepts:` in the middle of a line is ordinary text.
 */
export class ConceptTrailerFilter {
	private buffer = '';
	/** The buffer starts in the middle of a line whose beginning was already shown. */
	private midLine = false;

	/** Adds streamed text and returns the part of it that can be shown now. */
	push(chunk: string): string {
		this.buffer += chunk;
		const keep = this.trailerStart(false);
		const out = this.buffer.slice(0, keep);
		this.buffer = this.buffer.slice(keep);
		if (out) {
			this.midLine = !out.endsWith('\n');
		}
		return out;
	}

	/** Ends the stream: the rest of the visible text (without the trailer) and the parsed concepts. */
	finish(): { text: string; concepts: string[] } {
		const start = this.trailerStart(true);
		let concepts: string[] | undefined;
		for (const line of this.buffer.slice(start).split('\n')) {
			const match = CONCEPTS_LINE.exec(line);
			if (match) {
				concepts = parseConcepts(match.groups?.values ?? '');
			}
		}
		const text = concepts ? this.buffer.slice(0, start) : this.buffer;
		this.buffer = '';
		this.midLine = false;
		return { text, concepts: concepts ?? [] };
	}

	/**
	 * Offset where the held-back tail of the buffer starts: the trailing lines that are blank or a
	 * concepts line (and, while streaming, an unfinished last line that could become one).
	 */
	private trailerStart(final: boolean): number {
		const lines = this.buffer.split('\n');
		let start = this.buffer.length;
		let end = this.buffer.length;
		for (let i = lines.length - 1; i >= 0; i--) {
			if (i === 0 && this.midLine) {
				break;
			}
			const line = lines[i];
			const isLast = i === lines.length - 1;
			if (line.trim() === '' || CONCEPTS_LINE.test(line) || (isLast && !final && couldBecomeConceptsLine(line))) {
				start = end - line.length;
				end = start - 1;
			} else {
				break;
			}
		}
		return start;
	}
}
