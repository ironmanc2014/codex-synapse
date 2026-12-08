// Transcript text is untrusted. Every source string becomes a text node unless
// this renderer explicitly creates a supported element and validates its URL.
const markdownFence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const markdownHeading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*$)/;
const markdownRule = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const markdownListItem = /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/;
const markdownInline = new RegExp([
  /\\[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/,
  /(?<code>`+)/,
  /(?<image>!)?\[(?<label>[^[\]\n]*)\]\((?<destination><[^<>\s]+>|(?:[^()\s\\]|\\[()]|\([^()\s]*\))*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\)/,
  /<(?<autolink>https?:\/\/[^\s<>]+)>/,
  /(?<strongEm>\*\*\*[^*\n]+\*\*\*|___[^_\n]+___)/,
  /(?<strong>\*\*(?=\S)[^*\n]+?\*\*|__(?=\S)[^_\n]+?__)/,
  /(?<em>\*(?=\S)[^*\n]+?\*|(?<![\p{L}\p{N}_])_(?=\S)[^_\n]+?_(?![\p{L}\p{N}_]))/,
].map(pattern => pattern.source).join('|'), 'gu');
const markdownInlineLimit = 12;
const markdownBlockLimit = 12;

function markdownElement(container, tag) {
  const element = container.ownerDocument.createElement(tag);
  container.append(element);
  return element;
}

function markdownWebUrl(destination) {
  const address = destination.replace(/^<|>$/g, '').replace(/\\([()])/g, '$1');
  if (!/^https?:\/\//i.test(address) || /[\s\u0000-\u001f\u007f]/u.test(address)) return null;
  try {
    const url = new URL(address);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

function markdownLink(container, href) {
  const link = markdownElement(container, 'a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function appendMarkdownInline(container, text, depth = 0) {
  if (depth >= markdownInlineLimit) {
    container.append(text);
    return;
  }
  const tokens = new RegExp(markdownInline);
  let end = 0;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const token = match[0];
    const groups = match.groups;
    if (match.index > end) container.append(text.slice(end, match.index));
    end = tokens.lastIndex;

    if (groups.code) {
      const runs = /`+/g;
      runs.lastIndex = end;
      let close = runs.exec(text);
      while (close && close[0].length !== token.length) close = runs.exec(text);
      if (!close) {
        container.append(token);
        continue;
      }
      const content = text.slice(end, close.index).replace(/\n/g, ' ');
      const code = markdownElement(container, 'code');
      code.textContent = /^ .+ $/s.test(content) && /\S/.test(content) ? content.slice(1, -1) : content;
      end = runs.lastIndex;
      tokens.lastIndex = end;
      continue;
    }

    if (groups.autolink || groups.destination !== undefined) {
      const href = groups.image ? null : markdownWebUrl(groups.autolink ?? groups.destination);
      if (!href) {
        container.append(token);
        continue;
      }
      const link = markdownLink(container, href);
      if (groups.autolink) link.textContent = groups.autolink;
      else appendMarkdownInline(link, groups.label, depth + 1);
      continue;
    }

    if (groups.strongEm || groups.strong || groups.em) {
      const outer = markdownElement(container, groups.em ? 'em' : 'strong');
      const target = groups.strongEm ? markdownElement(outer, 'em') : outer;
      const delimiter = groups.strongEm ? 3 : groups.strong ? 2 : 1;
      appendMarkdownInline(target, token.slice(delimiter, -delimiter), depth + 1);
      continue;
    }

    container.append(token.slice(1));
  }
  if (end < text.length) container.append(text.slice(end));
}

function markdownCells(line) {
  const text = line.trim();
  const cells = [];
  let cell = '';
  let hasPipe = false;
  for (let index = text.startsWith('|') ? 1 : 0; index < text.length; index++) {
    const character = text[index];
    if (character === '\\' && (text[index + 1] === '|' || text[index + 1] === '\\')) {
      const next = text[++index];
      cell += next === '|' ? next : '\\\\';
    } else if (character === '|') {
      hasPipe = true;
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += character;
    }
  }
  if (cell || !text.endsWith('|') || !cells.length) cells.push(cell.trim());
  return { cells, hasPipe: hasPipe || text.startsWith('|') };
}

function markdownTableAt(lines, index) {
  const header = lines[index];
  const divider = lines[index + 1];
  if (divider === undefined || !/^[ \t|:-]+$/.test(divider)) return null;
  const columns = markdownCells(header);
  const delimiters = markdownCells(divider);
  if (
    (!columns.hasPipe && !delimiters.hasPipe) ||
    columns.cells.length !== delimiters.cells.length ||
    !delimiters.cells.every(cell => /^:?-+:?$/.test(cell))
  ) return null;
  const alignments = delimiters.cells.map(cell => {
    if (cell.endsWith(':')) return cell.startsWith(':') ? 'center' : 'right';
    return cell.startsWith(':') ? 'left' : '';
  });
  return { headings: columns.cells, alignments };
}

function appendMarkdownTableRow(section, cells, alignments, tag) {
  const row = markdownElement(section, 'tr');
  for (const [index, alignment] of alignments.entries()) {
    const cell = markdownElement(row, tag);
    if (tag === 'th') cell.scope = 'col';
    if (alignment) cell.style.textAlign = alignment;
    appendMarkdownInline(cell, cells[index] ?? '');
  }
}

function appendMarkdownTable(container, lines, index, table) {
  const wrapper = markdownElement(container, 'div');
  wrapper.className = 'markdown-table';
  wrapper.tabIndex = 0;
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', '表格');
  const element = markdownElement(wrapper, 'table');
  appendMarkdownTableRow(markdownElement(element, 'thead'), table.headings, table.alignments, 'th');
  const body = markdownElement(element, 'tbody');
  let next = index + 2;
  while (next < lines.length && lines[next].trim() && !/^\s*>/.test(lines[next]) && !markdownBlockStart(lines[next])) {
    const row = markdownCells(lines[next]);
    appendMarkdownTableRow(body, row.cells, table.alignments, 'td');
    next++;
  }
  return next;
}

function markdownBlockStart(line) {
  return markdownFence.test(line) || markdownHeading.test(line) || markdownRule.test(line) || markdownListItem.test(line);
}

function appendMarkdownFence(container, lines, index, fence) {
  const marker = fence[1];
  const close = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}[ \\t]*$');
  let next = index + 1;
  while (next < lines.length && !close.test(lines[next])) next++;
  const code = markdownElement(markdownElement(container, 'pre'), 'code');
  code.textContent = lines.slice(index + 1, next).join('\n');
  return next < lines.length ? next + 1 : next;
}

function appendMarkdownList(container, lines, index, first, depth) {
  const ordered = /^\d/.test(first[2]);
  const list = markdownElement(container, ordered ? 'ol' : 'ul');
  if (ordered && Number.parseInt(first[2], 10) !== 1) list.start = Number.parseInt(first[2], 10);
  const indent = first[1].length;
  let next = index;
  while (next < lines.length) {
    const match = markdownListItem.exec(lines[next]);
    if (!match || match[1].length !== indent || /^\d/.test(match[2]) !== ordered || markdownRule.test(lines[next])) break;
    const width = indent + match[2].length + Math.min(match[3].length, 4);
    const itemLines = [match[4]];
    next++;
    while (next < lines.length) {
      const line = lines[next];
      if (line.startsWith(' '.repeat(width))) {
        itemLines.push(line.slice(width));
        next++;
      } else if (!line.trim() && lines[next + 1]?.startsWith(' '.repeat(width))) {
        itemLines.push('');
        next++;
      } else {
        break;
      }
    }
    const item = markdownElement(list, 'li');
    if (itemLines.length === 1) appendMarkdownInline(item, itemLines[0]);
    else appendMarkdownBlocks(item, itemLines, depth + 1);
    while (next < lines.length && !lines[next].trim()) next++;
  }
  return next;
}

function appendMarkdownBlocks(container, lines, depth = 0) {
  if (depth >= markdownBlockLimit) {
    markdownElement(container, 'p').textContent = lines.join('\n');
    return;
  }
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    const fence = markdownFence.exec(line);
    if (fence) {
      index = appendMarkdownFence(container, lines, index, fence);
      continue;
    }
    const heading = markdownHeading.exec(line);
    if (heading) {
      appendMarkdownInline(markdownElement(container, 'h' + heading[1].length), (heading[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim());
      index++;
      continue;
    }
    if (markdownRule.test(line)) {
      markdownElement(container, 'hr');
      index++;
      continue;
    }
    const list = markdownListItem.exec(line);
    if (list) {
      index = appendMarkdownList(container, lines, index, list, depth);
      continue;
    }
    const table = markdownTableAt(lines, index);
    if (table) {
      index = appendMarkdownTable(container, lines, index, table);
      continue;
    }
    let next = index + 1;
    while (
      next < lines.length &&
      lines[next].trim() &&
      !markdownBlockStart(lines[next]) &&
      !markdownTableAt(lines, next)
    ) next++;
    appendMarkdownInline(markdownElement(container, 'p'), lines.slice(index, next).join('\n'));
    index = next;
  }
}

export function appendMarkdown(container, text) {
  if (typeof text !== 'string' || !text) return;
  appendMarkdownBlocks(container, text.split(/\r\n?|\n/));
}
