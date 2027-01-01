'use strict';

(() => {
  const itemsNode = document.getElementById('items');
  const summaryNode = document.getElementById('summary');
  const allowedTags = new Set([
    'p', 'br', 'strong', 'em', 'del', 'blockquote', 'ul', 'ol', 'li', 'code', 'pre',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td'
  ]);
  const blockedTags = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template']);

  function safeMarkdown(source) {
    const html = window.marked && typeof window.marked.parse === 'function'
      ? window.marked.parse(String(source), { gfm: true, breaks: true })
      : String(source);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const copy = node => {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.nodeValue || '');
      if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();
      const tag = node.tagName.toLowerCase();
      if (blockedTags.has(tag)) return document.createDocumentFragment();
      if (!allowedTags.has(tag)) {
        const fragment = document.createDocumentFragment();
        [...node.childNodes].forEach(child => fragment.append(copy(child)));
        return fragment;
      }
      const element = document.createElement(tag);
      if (tag === 'a') {
        const href = node.getAttribute('href') || '';
        if (/^(?:https?:\/\/|mailto:|\/(?!\/)|#|\.\.?\/)/i.test(href)) {
          element.setAttribute('href', href);
          if (!/^mailto:/i.test(href)) {
            element.target = '_blank';
            element.rel = 'noopener noreferrer';
          }
        }
        const title = node.getAttribute('title');
        if (title) element.title = title;
      }
      [...node.childNodes].forEach(child => element.append(copy(child)));
      return element;
    };
    const fragment = document.createDocumentFragment();
    [...parsed.body.childNodes].forEach(child => fragment.append(copy(child)));
    return fragment;
  }

  function formatSize(size) {
    if (!Number.isFinite(size) || size < 0) return '';
    if (size < 1024) return size + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = size / 1024, i = 0;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
    return value.toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' ' + units[i];
  }

  function render(items) {
    itemsNode.textContent = '';
    summaryNode.textContent = items.length + ' publikasi tersedia';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Belum ada file atau folder yang dipublikasikan.';
      itemsNode.append(empty);
      return;
    }
    items.forEach(item => {
      if (!/^[a-f0-9]{8,16}$/.test(String(item.slug || '')) || !['file', 'dir'].includes(item.type)) return;
      const link = typeof item.url === 'string' && /^\/p\/[a-f0-9]{8,16}(?:\/|$)/.test(item.url) ? item.url : null;
      if (!link || typeof item.title !== 'string') return;
      const card = document.createElement('article');
      card.className = 'card';
      const preview = document.createElement('div');
      preview.className = 'preview';
      if (typeof item.thumbnailUrl === 'string' && /^\/publics\/image\/[a-f0-9]{8,16}$/.test(item.thumbnailUrl)) {
        const image = document.createElement('img');
        image.src = item.thumbnailUrl;
        image.alt = '';
        image.loading = 'lazy';
        image.onerror = () => { image.remove(); };
        preview.append(image);
      } else {
        const icon = document.createElement('span');
        icon.className = 'icon';
        icon.textContent = item.type === 'dir' ? '▣' : '▤';
        preview.append(icon);
      }
      const content = document.createElement('div');
      content.className = 'content';
      const kind = document.createElement('div');
      kind.className = 'kind';
      kind.textContent = item.type === 'dir' ? 'folder' : 'file';
      const heading = document.createElement('h2');
      heading.className = 'title';
      const titleLink = document.createElement('a');
      titleLink.href = link;
      titleLink.textContent = item.title;
      heading.append(titleLink);
      content.append(kind, heading);
      if (typeof item.description === 'string' && item.description.trim()) {
        const description = document.createElement('div');
        description.className = 'markdown';
        description.append(safeMarkdown(item.description));
        content.append(description);
      }
      const details = document.createElement('div');
      details.className = 'details';
      const name = document.createElement('span');
      name.textContent = item.name || '';
      details.append(name);
      if (item.type === 'file' && Number.isFinite(item.size)) {
        const size = document.createElement('span');
        size.textContent = formatSize(item.size);
        details.append(size);
      }
      const open = document.createElement('a');
      open.className = 'open';
      open.href = link;
      open.textContent = item.type === 'dir' ? 'buka folder' : 'buka file';
      details.append(open);
      content.append(details);
      card.append(preview, content);
      itemsNode.append(card);
    });
  }

  fetch('/publics/data', { cache: 'no-store' }).then(response => {
    if (!response.ok) throw new Error('gagal memuat publikasi');
    return response.json();
  }).then(data => render(Array.isArray(data.items) ? data.items : []))
    .catch(() => {
      summaryNode.textContent = 'gagal memuat publikasi';
      summaryNode.classList.add('error');
    });
})();
