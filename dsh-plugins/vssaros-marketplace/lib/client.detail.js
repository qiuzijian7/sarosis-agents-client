/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
(function () {
	'use strict';
	var React = window.React, h = React.createElement;
	var allowed = new Set(['div', 'section', 'article', 'p', 'span', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'pre', 'code', 'blockquote', 'strong', 'em', 'b', 'i', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'figure', 'figcaption']);
	function safeUrl(value, source, image) {
		var text = String(value || '').replace(/[\u0000-\u0020\u007f]/g, '');
		if (!text) { return ''; }
		if (image && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(text)) { return text; }
		try {
			var url = new URL(text, /^https?:\/\//i.test(source || '') ? source : window.location.href);
			return ['http:', 'https:'].includes(url.protocol) || !image && url.protocol === 'mailto:' ? url.href : '';
		} catch (_) { return ''; }
	}
	function escapeHtml(value) { return String(value).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
	function inline(text) {
		return escapeHtml(text).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
			.replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, '<img alt="$1" src="$2">').replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, '<a href="$2">$1</a>');
	}
	/** Read-only rich content, following the reference marketplace's tag allowlist. */
	function detailHtml(raw, source) {
		var content = String(raw || ''), html = '';
		// Literal HTML inside Markdown code fences must remain code, not select HTML rendering.
		var outsideCode = content.replace(/^\s*```[^\n]*\n[\s\S]*?(?:^\s*```[^\n]*$|$(?![\s\S]))/gm, '').replace(/`[^`]*`/g, '');
		if (/<\s*(div|section|article|p|h[1-6]|ul|ol|pre|img|table|blockquote)\b/i.test(outsideCode)) { html = content; }
		else {
			var code = false, list = '', lines = content.replace(/\r\n/g, '\n').split('\n'), table = false;
			function cells(line) { return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (cell) { return cell.trim(); }); }
			lines.forEach(function (line, index) {
				if (/^\s*```/.test(line)) { if (list) { html += '</' + list + '>'; list = ''; } html += code ? '</code></pre>' : '<pre><code>'; code = !code; return; }
				if (code) { html += escapeHtml(line) + '\n'; return; }
				var separator = function (row) { return row && row.includes('|') && cells(row).every(function (cell) { return /^:?-{3,}:?$/.test(cell); }); };
				if (table && separator(line)) { return; }
				if (table && line.includes('|') && line.trim()) { html += '<tr>' + cells(line).map(function (cell) { return '<td>' + inline(cell) + '</td>'; }).join('') + '</tr>'; return; }
				if (table) { html += '</tbody></table>'; table = false; }
				if (line.includes('|') && separator(lines[index + 1])) {
					if (list) { html += '</' + list + '>'; list = ''; }
					html += '<table><thead><tr>' + cells(line).map(function (cell) { return '<th>' + inline(cell) + '</th>'; }).join('') + '</tr></thead><tbody>'; table = true; return;
				}
				var item = /^\s*(?:[-*]|\d+[.)])\s+(.*)/.exec(line), heading = /^\s*(#{1,6})\s+(.*)/.exec(line);
				if (item) { var type = /^\s*\d/.test(line) ? 'ol' : 'ul'; if (list && list !== type) { html += '</' + list + '>'; list = ''; } if (!list) { html += '<' + type + '>'; list = type; } html += '<li>' + inline(item[1]) + '</li>'; return; }
				if (list) { html += '</' + list + '>'; list = ''; }
				if (heading) { html += '<h' + heading[1].length + '>' + inline(heading[2]) + '</h' + heading[1].length + '>'; }
				else if (line.trim()) { html += '<p>' + inline(line) + '</p>'; }
			});
			if (list) { html += '</' + list + '>'; } if (table) { html += '</tbody></table>'; } if (code) { html += '</code></pre>'; }
		}
		var doc = new DOMParser().parseFromString(html, 'text/html');
		function clean(parent) {
			Array.from(parent.children).forEach(function (element) {
				var tag = element.tagName.toLowerCase();
				if (!allowed.has(tag)) { element.remove(); return; }
				Array.from(element.attributes).forEach(function (attribute) {
					var name = attribute.name.toLowerCase();
					if (['title', 'alt'].includes(name)) { return; }
					if (tag === 'a' && name === 'href' || tag === 'img' && name === 'src') {
						var url = safeUrl(attribute.value, source, tag === 'img');
						if (url) { element.setAttribute(name, url); return; }
					}
					element.removeAttribute(attribute.name);
				});
				if (tag === 'a') { element.setAttribute('target', '_blank'); element.setAttribute('rel', 'noopener noreferrer'); }
				if (tag === 'img') { element.setAttribute('loading', 'lazy'); element.setAttribute('referrerpolicy', 'no-referrer'); }
				clean(element);
			});
		}
		clean(doc.body); return doc.body.innerHTML;
	}
	function dateOf(value) {
		if (value === null || value === undefined || value === '') { return '未提供'; }
		var date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
		return Number.isNaN(date.getTime()) ? '未提供' : date.toLocaleDateString('zh-CN');
	}
	function sizeOf(value) { var bytes = Number(value); return !Number.isFinite(bytes) || bytes <= 0 ? '外部发布源 / 未提供大小' : bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'; }
	function latestOf(pkg) { var versions = pkg.versions || []; return versions.find(function (v) { return v.version === pkg.version; }) || versions.find(function (v) { return v.isLatest; }) || versions[0]; }
	function fact(label, value) { return h('div', { key: label }, h('dt', null, label), h('dd', null, value === 0 ? '0' : value || '未提供')); }
	function Metadata(props) {
		var p = props.pkg, latest = latestOf(p), distribution = latest && latest.distribution || p.distribution || {};
		return h('section', { className: 'vs-mp-detail-section' }, h('h3', null, '资源信息'), h('dl', { className: 'vs-mp-detail-facts' },
			fact('作者', p.author), fact('分类', p.category || '未分类'), fact('下载量', p.downloads), fact('资源标识', p.slug), fact('最新版本', p.version), fact('更新时间', dateOf(p.updated_at)),
			fact('可见性', p.visibility === 'private' ? '私有' : '公开'), fact('发布源', distribution.type || p.distributionType || 'bundle'), fact('包名 / 仓库', distribution.name || distribution.url || distribution.repository), fact('创建时间', dateOf(p.created_at))),
			Array.isArray(p.tags) && p.tags.length ? h('div', { className: 'vs-mp-tagrow' }, p.tags.map(function (tag) { return h('span', { key: tag, className: 'vs-mp-tag' }, String(tag)); })) : null);
	}
	function Body(props) {
		var p = props.pkg, source = safeUrl(p.detail_source), isPage = source && !/\/(index|display|plugins)\.json($|\?)/i.test(source);
		return h('section', { className: 'vs-mp-detail-section' }, h('h3', null, '资源详情'),
			p.detail_md ? h('div', { className: 'vs-mp-detail-body', dangerouslySetInnerHTML: { __html: detailHtml(p.detail_md, p.detail_source) } })
				: h('p', { className: 'vs-mp-detail-body' }, p.description || '暂未提供详情正文。'),
			p.detail_source || p.detail_fetched_at ? h('p', { className: 'vs-mp-detail-source' }, '内容来源：', isPage ? h('a', { href: source, target: '_blank', rel: 'noopener noreferrer' }, '查看原始页面') : p.source || '上游数据源', p.detail_fetched_at ? ' · 抓取于 ' + dateOf(p.detail_fetched_at) : '') : null);
	}
	function Files(props) {
		var pkg = props.pkg, latest = latestOf(pkg), version = latest && latest.version;
		var canRead = ['skill', 'knowledge'].includes(pkg.kind) && latest && Number(latest.size) > 0 && props.loadFiles;
		var listing = React.useState({ busy: false, files: [], error: '' }), state = listing[0], selected = React.useState(''), file = selected[0];
		var reading = React.useState({ busy: false, content: '', error: '' }), content = reading[0];
		React.useEffect(function () {
			if (!canRead) { return; } var active = true, controller = new AbortController();
			listing[1]({ busy: true, files: [], error: '' }); selected[1]('');
			void props.loadFiles({ slug: pkg.slug, version: version }, controller.signal).then(function (r) {
				if (!active) { return; } var files = r && r.ok && Array.isArray(r.files) ? r.files.filter(function (f) { return typeof f === 'string'; }) : [];
				listing[1]({ busy: false, files: files, error: r && r.ok ? '' : String(r && r.error || '包内容读取失败') });
				selected[1](files.find(function (f) { return /(^|\/)skill\.md$/i.test(f); }) || files.find(function (f) { return /(^|\/)readme\.md$/i.test(f); }) || files.find(function (f) { return /\.md$/i.test(f); }) || files[0] || '');
			}).catch(function (error) {
				if (active) { listing[1]({ busy: false, files: [], error: String(error && error.message || '包内容读取失败') }); }
			});
			return function () { active = false; controller.abort(); };
		}, [pkg.slug, version, Boolean(canRead), props.loadFiles]);
		React.useEffect(function () {
			if (!file || !canRead) { return; } var active = true, controller = new AbortController();
			reading[1]({ busy: true, content: '', error: '' });
			void props.loadFiles({ slug: pkg.slug, version: version, file: file }, controller.signal).then(function (r) { if (active) { reading[1]({ busy: false, content: r && r.ok ? String(r.content || '') : '', error: r && r.ok ? '' : String(r && r.error || '文件内容读取失败') }); } }).catch(function (error) { if (active) { reading[1]({ busy: false, content: '', error: String(error && error.message || '文件内容读取失败') }); } });
			return function () { active = false; controller.abort(); };
		}, [pkg.slug, version, file, Boolean(canRead), props.loadFiles]);
		if (!canRead) { return null; }
		return h('section', { className: 'vs-mp-detail-section' }, h('h3', null, '包内容 · v' + version), state.busy ? h('p', { role: 'status' }, '正在读取包内文件…') : state.error ? h('p', { role: 'alert' }, state.error)
			: !state.files.length ? h('p', null, '该版本暂无可预览的文件') : h('div', { className: 'vs-mp-detail-files' }, h('div', null, h('label', null, '包内文件', h('select', { value: file, onChange: function (event) { selected[1](event.target.value); } }, state.files.map(function (path) { return h('option', { key: path, value: path }, path); })))), content.busy ? h('p', { role: 'status' }, '正在读取文件…') : content.error ? h('p', { role: 'alert' }, content.error) : h('pre', { 'aria-label': '文件内容' }, content.content)));
	}
	window.MarketplaceDetail = { Metadata: Metadata, Body: Body, Files: Files, detailHtml: detailHtml, latestOf: latestOf, dateOf: dateOf, sizeOf: sizeOf };
})();
