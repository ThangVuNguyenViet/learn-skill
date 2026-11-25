// Parser for the small YAML subset workflow.yaml uses: block maps, block lists,
// one-line [flow] lists and {flow} maps, quoted and plain scalars, # comments.
// Anchors, tags, multi-line scalars and multiple documents are rejected.

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `workflow.yaml line ${line}: ${message}` : message);
    this.line = line;
  }
}

function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:\[{,-]/.test(text[i - 1])) quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i);
    }
  }
  return text;
}

function parseScalar(raw, line) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s[0] === '"') {
    if (s.length < 2 || s[s.length - 1] !== '"') throw new YamlError('unterminated double-quoted string', line);
    try {
      return JSON.parse(s);
    } catch {
      throw new YamlError('invalid double-quoted string', line);
    }
  }
  if (s[0] === "'") {
    if (s.length < 2 || s[s.length - 1] !== "'") throw new YamlError('unterminated single-quoted string', line);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!|>]/.test(s)) throw new YamlError(`unsupported YAML feature near "${s.slice(0, 12)}"`, line);
  return s;
}

function splitFlow(inner, line) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      cur += c;
      if (c === '\\' && quote === '"') cur += inner[++i] ?? '';
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === '[' || c === '{') {
      depth++;
      cur += c;
    } else if (c === ']' || c === '}') {
      depth--;
      cur += c;
    } else if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  if (quote || depth !== 0) throw new YamlError('unbalanced flow collection', line);
  if (cur.trim() !== '') parts.push(cur);
  return parts;
}

function findKeyColon(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      if (i === 0) quote = c;
    } else if (c === ':' && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
      return i;
    }
  }
  return -1;
}

function parseValue(raw, line) {
  const s = raw.trim();
  if (s[0] === '[') {
    if (s[s.length - 1] !== ']') throw new YamlError('unterminated flow list', line);
    return splitFlow(s.slice(1, -1), line).map((p) => parseValue(p, line));
  }
  if (s[0] === '{') {
    if (s[s.length - 1] !== '}') throw new YamlError('unterminated flow map', line);
    const obj = {};
    for (const part of splitFlow(s.slice(1, -1), line)) {
      const idx = findKeyColon(part.trim() + ' ');
      if (idx < 0) throw new YamlError(`flow map entry needs "key: value": ${part.trim()}`, line);
      const key = part.trim().slice(0, idx);
      setKey(obj, parseScalar(key, line), parseValue(part.trim().slice(idx + 1), line), line);
    }
    return obj;
  }
  return parseScalar(s, line);
}

function setKey(obj, key, value, line) {
  const k = String(key);
  if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new YamlError(`key "${k}" is not allowed`, line);
  if (Object.prototype.hasOwnProperty.call(obj, k)) throw new YamlError(`duplicate key "${k}"`, line);
  obj[k] = value;
}

export function parseYaml(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((rawLine, idx) => {
    if (/\t/.test(rawLine.match(/^\s*/)[0])) throw new YamlError('tabs are not allowed for indentation', idx + 1);
    const body = stripComment(rawLine).replace(/\s+$/, '');
    if (body.trim() === '') return;
    if (/^---\s*$/.test(body) || /^\.\.\.\s*$/.test(body)) {
      if (lines.length > 0 || /^\.\.\./.test(body)) throw new YamlError('multiple documents are not supported', idx + 1);
      return;
    }
    lines.push({ indent: body.match(/^ */)[0].length, text: body.trim(), no: idx + 1 });
  });
  if (lines.length === 0) throw new YamlError('empty document');
  let pos = 0;

  function parseBlock(indent) {
    const first = lines[pos];
    if (first.text === '-' || first.text.startsWith('- ')) return parseList(first.indent);
    return parseMap(first.indent);
  }

  function parseMap(indent) {
    const obj = {};
    while (pos < lines.length && lines[pos].indent === indent) {
      const { text, no } = lines[pos];
      if (text === '-' || text.startsWith('- ')) break;
      const idx = findKeyColon(text);
      if (idx < 0) throw new YamlError(`expected "key: value", got "${text}"`, no);
      const key = parseScalar(text.slice(0, idx), no);
      const rest = text.slice(idx + 1).trim();
      pos++;
      if (rest !== '') {
        setKey(obj, key, parseValue(rest, no), no);
      } else if (pos < lines.length && lines[pos].indent > indent) {
        setKey(obj, key, parseBlock(lines[pos].indent), no);
      } else if (pos < lines.length && lines[pos].indent === indent && (lines[pos].text === '-' || lines[pos].text.startsWith('- '))) {
        setKey(obj, key, parseList(indent), no);
      } else {
        setKey(obj, key, null, no);
      }
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('unexpected indentation', lines[pos].no);
    return obj;
  }

  function parseList(indent) {
    const arr = [];
    while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text === '-' || lines[pos].text.startsWith('- '))) {
      const { text, no } = lines[pos];
      const rest = text === '-' ? '' : text.slice(2).trim();
      if (rest === '') {
        pos++;
        if (pos < lines.length && lines[pos].indent > indent) arr.push(parseBlock(lines[pos].indent));
        else arr.push(null);
      } else if (rest[0] !== '[' && rest[0] !== '{' && rest[0] !== '"' && rest[0] !== "'" && findKeyColon(rest) >= 0) {
        // "- key: value" opens a map whose later keys sit two columns deeper.
        lines[pos] = { indent: indent + 2, text: rest, no };
        arr.push(parseMap(indent + 2));
      } else {
        pos++;
        arr.push(parseValue(rest, no));
      }
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('unexpected indentation', lines[pos].no);
    return arr;
  }

  const rootIndent = lines[0].indent;
  const result = parseBlock(rootIndent);
  if (pos < lines.length) throw new YamlError('unexpected content', lines[pos].no);
  return result;
}
