import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMarketClient, MARKET_JWT_REF } from '../lib/marketClient.js';

test('旧审核列表缺权限时读取详情的服务端权限，保留外部只读裁决', async () => {
	const calls = [];
	const client = createMarketClient({
		config: { marketEndpoint: 'http://localhost' },
		credentials: { resolve: async ref => ref === MARKET_JWT_REF ? { value: 'qa-token' } : undefined },
		fetchImpl: async url => {
			const path = new URL(url).pathname; calls.push(path);
			const body = path.endsWith('/admin/review')
				? { items: [{ slug: 'local' }, { slug: 'external' }, { slug: 'new', permissions: { canReview: true } }], total: 3 }
				: { permissions: { canReview: path.endsWith('/local') } };
			return new Response(JSON.stringify(body));
		},
	});
	const result = await client.reviewList();
	assert.deepEqual(result.items.map(x => x.permissions.canReview), [true, false, true]);
	assert.deepEqual(calls, ['/api/v1/admin/review', '/api/v1/packages/local', '/api/v1/packages/external']);
});
