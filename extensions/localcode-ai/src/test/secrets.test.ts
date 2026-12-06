/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { redactSecrets, secretKinds } from '../models/secrets';

const redact = (text: string) => redactSecrets(text).text;

suite('LocalCode - secret guard', () => {

	test('known token formats are replaced with their kind', () => {
		const samples = [
			'AKIAIOSFODNN7EXAMPLE',
			'ASIAY34FZKBOKMUTVV7A',
			'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
			'github_pat_' + '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz',
			'sk-' + 'abcdefghijklmnopqrstuvwxyz0123456789ABCD',
			'sk-proj-' + 'Abc123def456ghi789jkl012mno345',
			'sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123',
			'AIza' + 'SyD-abcdefghijklmnopqrstuvwxyz01234',
			'xoxb-' + '1234567890-abcdefghijkl',
			'sk_live_' + '4eC39HqLyjWDarjtT1zdp7dc',
			'rk_live_' + '4eC39HqLyjWDarjtT1zdp7dc',
			'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
		];
		assert.deepStrictEqual(samples.map(s => redact(`const v = ${s};`)), [
			'const v = [REDACTED aws-key];',
			'const v = [REDACTED aws-key];',
			'const v = [REDACTED github-token];',
			'const v = [REDACTED github-token];',
			'const v = [REDACTED openai-key];',
			'const v = [REDACTED openai-key];',
			'const v = [REDACTED anthropic-key];',
			'const v = [REDACTED google-key];',
			'const v = [REDACTED slack-token];',
			'const v = [REDACTED stripe-key];',
			'const v = [REDACTED stripe-key];',
			'const v = [REDACTED jwt];',
		]);
	});

	test('private key blocks keep their BEGIN and END lines', () => {
		const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\nabcdEFGH\n-----END RSA PRIVATE KEY-----';
		assert.deepStrictEqual(redactSecrets(`key:\n${pem}\ndone`), {
			text: 'key:\n-----BEGIN RSA PRIVATE KEY-----\n[REDACTED private-key]\n-----END RSA PRIVATE KEY-----\ndone',
			findings: [{ kind: 'private-key' }],
		});
	});

	test('only the password of URL credentials is removed', () => {
		assert.deepStrictEqual([
			redact('postgres://admin:s3cretPass@db.example.com:5432/app'),
			redact('mongodb+srv://user:hunter2@cluster0.mongodb.net'),
			redact('https://user:${DB_PASSWORD}@host'),
			redact('see http://localhost:8080/path and https://github.com/a/b'),
		], [
			'postgres://admin:[REDACTED password]@db.example.com:5432/app',
			'mongodb+srv://user:[REDACTED password]@cluster0.mongodb.net',
			'https://user:${DB_PASSWORD}@host',
			'see http://localhost:8080/path and https://github.com/a/b',
		]);
	});

	test('assignments to secret-named keys keep the key name', () => {
		assert.deepStrictEqual([
			redact('const password = "hunter2hunter2";'),
			redact('{ "apiKey": "Zm9vYmFyYmF6cXV4MTIz" }'),
			redact('db_passwd: \'correct-horse-7\''),
			redact('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'),
			redact('client.authToken = `abcd1234efgh5678`'),
			redact('mysql --password=Tr0ub4dor&3 -u root'),
			redact('$config = [\'secret_key\' => \'9f8e7d6c5b4a3210\'];'),
		], [
			'const password = "[REDACTED password]";',
			'{ "apiKey": "[REDACTED api-key]" }',
			'db_passwd: \'[REDACTED password]\'',
			'aws_secret_access_key = [REDACTED aws-secret]',
			'client.authToken = `[REDACTED token]`',
			'mysql --password=[REDACTED password] -u root',
			'$config = [\'secret_key\' => \'[REDACTED api-key]\'];',
		]);
	});

	test('.env blocks: secret-named keys are redacted, other values stay', () => {
		const env = [
			'# database',
			'DB_HOST=localhost',
			'DB_PASSWORD=supersecret',
			'export GITHUB_TOKEN="abcdef"',
			'STRIPE_SECRET_KEY=whsec_abc',
			'TOKENIZER_PATH=./models/tok.json',
			'MAX_TOKEN=4096',
			'API_KEY=changeme',
			'OPENAI_API_KEY=sk-' + 'abcdefghijklmnopqrstuvwxyz0123456789ABCD',
		].join('\n');
		const result = redactSecrets(env);
		assert.deepStrictEqual({ text: result.text, kinds: secretKinds(result.findings) }, {
			text: [
				'# database',
				'DB_HOST=localhost',
				'DB_PASSWORD=[REDACTED password]',
				'export GITHUB_TOKEN="[REDACTED token]"',
				'STRIPE_SECRET_KEY=[REDACTED secret]',
				'TOKENIZER_PATH=./models/tok.json',
				'MAX_TOKEN=4096',
				'API_KEY=changeme',
				'OPENAI_API_KEY=[REDACTED openai-key]',
			].join('\n'),
			kinds: ['openai-key', 'password', 'token', 'secret'],
		});
	});

	test('normal code, placeholders, UUIDs, SHAs and images are left alone', () => {
		const code = [
			'const tokenizer = new Tokenizer("cl100k_base_encoding");',
			'let passwordField = \'\';',
			'passwordLabel = "Enter your password";',
			'constructor(private readonly token: vscode.CancellationToken) { }',
			'const password = options.password;',
			'const apiKey = process.env.OPENAI_API_KEY;',
			'api_key = os.environ["API_KEY"]',
			'password: "<your-password>"',
			'secret = "changeme"',
			'token = "xxxxxxxxxxxx"',
			'const id = "550e8400-e29b-41d4-a716-446655440000";',
			'commit 380c2e68d0f1b5e0a9c7e1f2d3c4b5a6f7e8d9c0',
			'const task = "desk-top-skeleton-abcdefghijklmnopqrstuvwxyz";',
			'<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==">',
			'if (token === undefined) { return; }',
			'const maxTokens = 4096;',
			'readonly privateKey: Uint8Array;',
			'password: !prompt.echo,',
			'const githubToken = this._options.getGitHubToken?.(context);',
			'"progressToken": "9b2c1f7e-4a0d-4e2b-8b1a-2f7e4a0d4e2b",',
			'const key = /-----BEGIN OPENSSH PRIVATE KEY-----([\\s\\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(text);',
			'const CODE_SECRET = \'localcode.share.code\';',
			'ExpiredToken = \'expired_token\'',
			'const result = await exec(args, { cancellationToken: opts?.cancellationToken });',
			'const password = /password/i.test(request);',
			'// Delete an app token: https://docs.github.com/en/rest/apps',
			'export const TOKEN_TYPE_ID_TOKEN = \'urn:ietf:params:oauth:token-type:id_token\';',
		].join('\n');
		assert.deepStrictEqual(redactSecrets(code), { text: code, findings: [] });
	});

	test('large texts are handled quickly', () => {
		const text = ('const value = computeSomething(a, b, c); // regular code line\n'.repeat(1500)) + 'x'.repeat(20000) + ' token = "' + 'a'.repeat(5000);
		const start = Date.now();
		redactSecrets(text);
		assert.ok(Date.now() - start < 500);
	});

	test('private keys inside JSON-escaped text (tool-call arguments) are redacted', () => {
		const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890abcdef\nQWERTYUIOPasdfghjkl==\n-----END RSA PRIVATE KEY-----';
		const json = JSON.stringify({ path: 'deploy.pem', content: pem });
		const out = redactSecrets(json);
		assert.deepStrictEqual([out.text.includes('MIIEow'), out.findings.map(f => f.kind), JSON.parse(out.text).path], [false, ['private-key'], 'deploy.pem']);
	});

	test('.env secrets on added and removed lines of a git diff are redacted', () => {
		const diff = ['diff --git a/.env b/.env', '--- a/.env', '+++ b/.env', '@@ -1,2 +1,3 @@', '-DB_PASSWORD=oldpassword', '+DB_PASSWORD=correcthorsebattery', '+STRIPE_SECRET=mysupersecretvalue', ' DEBUG=true'].join('\n');
		const out = redactSecrets(diff).text;
		assert.deepStrictEqual([/oldpassword|correcthorse|mysupersecret/.test(out), out.includes('+DB_PASSWORD='), out.includes(' DEBUG=true'), out.includes('--- a/.env')], [false, true, true, true]);
	});
});
