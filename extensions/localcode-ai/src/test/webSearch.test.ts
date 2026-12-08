/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { checkQuery, checkUrl, htmlToText, isPrivateHost, parseDuckDuckGoHtml, parseMdnSearch, parseStackExchange, parseWikipediaSearch } from '../models/webSearch';

suite('LocalCode - web search', () => {

	test('DuckDuckGo HTML results: redirect links decoded, ads skipped, captcha detected', () => {
		const html = `<div class="result results_links"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fapi%2Ffs.html&amp;rut=x">File system | Node.js</a></h2><a class="result__snippet" href="#">The <b>fs</b> module enables interacting with the file system.</a></div>
			<div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>`;
		assert.deepStrictEqual(parseDuckDuckGoHtml(html), [{ title: 'File system | Node.js', url: 'https://nodejs.org/api/fs.html', snippet: 'The fs module enables interacting with the file system.' }]);
		assert.strictEqual(parseDuckDuckGoHtml('<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>'), undefined);
	});

	test('documentation APIs: Wikipedia, MDN, Stack Exchange', () => {
		assert.deepStrictEqual(parseWikipediaSearch({ pages: [{ key: 'Binary_search', title: 'Binary search', description: 'Search algorithm' }] }), [{ title: 'Binary search', url: 'https://en.wikipedia.org/wiki/Binary_search', snippet: 'Search algorithm' }]);
		assert.deepStrictEqual(parseMdnSearch({ documents: [{ title: 'Array.prototype.map()', mdn_url: '/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map', summary: 'Creates a new array.' }] })[0].url, 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map');
		assert.deepStrictEqual(parseStackExchange({ items: [{ title: 'How to &quot;fix&quot; this?', link: 'https://stackoverflow.com/q/1', is_answered: true, score: 12 }] }), [{ title: 'How to "fix" this?', url: 'https://stackoverflow.com/q/1', snippet: 'answered, score 12' }]);
	});

	test('pages become readable text: no scripts or menus; headings, lists, code and links kept', () => {
		const html = '<html><head><title>Guide &amp; tips</title><script>steal()</script></head><body><nav>Home | About</nav><main><h1>Install</h1><p>Run <code>npm i x</code> then:</p><pre><code>x --init\nx run</code></pre><ul><li>fast</li><li>small</li></ul><p>See <a href="https://example.com/docs">the docs</a>.</p></main><footer>© 2026</footer></body></html>';
		const page = htmlToText(html, 10_000);
		assert.deepStrictEqual({ title: page.title, text: page.text.split('\n').filter(Boolean) }, {
			title: 'Guide & tips',
			text: ['# Install', 'Run `npm i x` then:', '```', 'x --init', 'x run', '```', '- fast', '- small', 'See [the docs](https://example.com/docs).'],
		});
		assert.ok(htmlToText(`<p>${'word '.repeat(5000)}</p>`, 100).text.includes('page cut at 100 characters'));
	});

	test('guards: queries with code or secrets are refused; private addresses are never fetched', () => {
		assert.deepStrictEqual([
			checkQuery('typescript generic constraint error TS2344'),
			checkQuery('fix this\nconst a = 1;'),
			checkQuery('my key is AKIAIOSFODNN7EXAMPLE why does it fail'),
			checkQuery('x'.repeat(200)),
			checkQuery('function(){a=1;b=2;c={};d<e>}'),
		].map(r => r ?? 'ok'), [
			'ok',
			'Search queries must be one line of words, not code.',
			'The query contains what looks like a secret (key, token or password), so it was not sent.',
			'The search query is too long (at most 150 characters). Search for the key words only.',
			'The query looks like code. Search for the error message or the key words instead.',
		]);
		assert.deepStrictEqual(['localhost', '127.0.0.1', '10.1.2.3', '192.168.0.10', '172.20.0.1', '169.254.169.254', '100.70.0.1', '[::1]', 'fd00::1', 'printer.local', 'example.com', '8.8.8.8'].map(isPrivateHost),
			[true, true, true, true, true, true, true, true, true, true, false, false]);
		assert.deepStrictEqual([checkUrl('https://example.com/a'), checkUrl('file:///etc/passwd'), checkUrl('http://user:pw@example.com'), checkUrl('http://192.168.1.1/admin')].map(r => r ?? 'ok'),
			['ok', 'Only http and https pages can be read.', 'Addresses with a user name or password are not read.', 'Pages on this computer or the local network are not read.']);
	});
});
