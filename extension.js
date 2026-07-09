const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const tls = require('tls');
const vscode = require('vscode');

const CONFIG_SECTION = 'lineMemo';
const STATE_KEY = 'lineMemo.state';
const EXAMPLE_CACHE_KEY = 'lineMemo.exampleCache';
const EXAMPLE_CACHE_LIMIT = 500;

function activate(context) {
  const memo = new LineMemo(context);

  context.subscriptions.push(memo);
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.next', () => memo.next()));
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.previous', () => memo.previous()));
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.reload', () => memo.reload(true)));
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.toggleRandom', () => memo.toggleRandom()));
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.pickDirectory', () => memo.pickDirectory()));
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.copyCurrent', () => memo.copyCurrent()));
  context.subscriptions.push(vscode.commands.registerCommand('lineMemo.refreshExample', () => memo.refreshExample()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(CONFIG_SECTION)) {
      memo.reload(false);
    }
  }));
}

function deactivate() {}

class LineMemo {
  constructor(context) {
    this.context = context;
    this.items = [];
    this.index = 0;
    this.exampleCache = new Map(Object.entries(context.globalState.get(EXAMPLE_CACHE_KEY, {})));
    this.exampleRequestId = 0;
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.status.command = 'lineMemo.copyCurrent';
    this.status.name = 'Line Memo';
    this.status.tooltip = this.tooltip('Click to copy the current word.');
    this.status.show();
    this.reload(false);
  }

  dispose() {
    this.status.dispose();
  }

  get config() {
    return vscode.workspace.getConfiguration(CONFIG_SECTION);
  }

  async reload(showMessage) {
    const directory = this.resolveDirectory(this.config.get('directory', ''));
    const savedState = this.context.globalState.get(STATE_KEY, {});

    if (!directory) {
      this.items = [];
      this.index = 0;
      this.status.text = '$(book) Set lineMemo.directory';
      this.status.tooltip = this.tooltip('Run "Line Memo: Pick Txt Directory" or set lineMemo.directory.');
      if (showMessage) {
        vscode.window.showInformationMessage('Line Memo: please set lineMemo.directory first.');
      }
      return;
    }

    try {
      this.items = await readTxtItems(directory, this.config.get('includeBlankLines', false));
      if (this.config.get('rememberPosition', true) && savedState.directory === directory) {
        this.index = clamp(savedState.index || 0, 0, Math.max(this.items.length - 1, 0));
      } else {
        this.index = 0;
      }

      this.render();

      if (showMessage) {
        vscode.window.showInformationMessage(`Line Memo: loaded ${this.items.length} lines from ${directory}.`);
      }
    } catch (error) {
      this.items = [];
      this.index = 0;
      this.status.text = '$(warning) Line Memo load failed';
      this.status.tooltip = this.tooltip(error.message);
      vscode.window.showErrorMessage(`Line Memo: ${error.message}`);
    }
  }

  async pickDirectory() {
    const selection = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Use This Folder',
      title: 'Pick a folder containing txt files'
    });

    if (!selection || selection.length === 0) {
      return;
    }

    await this.config.update('directory', selection[0].fsPath, vscode.ConfigurationTarget.Global);
    await this.reload(true);
  }

  next() {
    if (!this.items.length) {
      this.reload(true);
      return;
    }

    if (this.config.get('random', false)) {
      this.index = randomIndex(this.items.length, this.index);
    } else {
      this.index = (this.index + 1) % this.items.length;
    }

    this.render();
  }

  previous() {
    if (!this.items.length) {
      this.reload(true);
      return;
    }

    this.index = (this.index - 1 + this.items.length) % this.items.length;
    this.render();
  }

  async copyCurrent() {
    if (!this.items.length) {
      await this.reload(true);
      return;
    }

    const item = this.items[this.index];
    const word = extractWord(item.text);
    await vscode.env.clipboard.writeText(word);
    vscode.window.setStatusBarMessage(`Line Memo: copied "${word}"`, 1800);
  }

  async refreshExample() {
    if (!this.items.length) {
      await this.reload(true);
      return;
    }

    const item = this.items[this.index];
    this.exampleCache.delete(this.cacheKeyFor(item));
    await this.saveExampleCache();
    this.render();
  }

  async toggleRandom() {
    const nextValue = !this.config.get('random', false);
    await this.config.update('random', nextValue, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Line Memo: random mode ${nextValue ? 'enabled' : 'disabled'}.`);
    this.render();
  }

  render() {
    if (!this.items.length) {
      this.status.text = '$(book) No txt lines';
      this.status.tooltip = this.tooltip('No txt lines found in lineMemo.directory.');
      return;
    }

    const item = this.items[this.index];
    const showFileName = this.config.get('showFileName', false);
    const maxLength = this.config.get('maxLength', 100);
    const prefix = showFileName ? `${item.file}: ` : '';
    const example = this.exampleCache.get(this.cacheKeyFor(item));
    const displayParts = [`${prefix}${item.text}`];

    if (this.config.get('showExamples', true) && example) {
      const exampleText = formatExample(example);
      if (exampleText) {
        displayParts.push(exampleText);
      }
    }

    const position = `${this.index + 1}/${this.items.length}`;
    const text = withTrailingPosition(displayParts.join('  '), position, maxLength);

    this.status.text = `$(book) ${text}`;
    this.status.tooltip = this.tooltip(this.tooltipBody(item, example));
    this.saveState();
    this.loadExampleForCurrent();
  }

  saveState() {
    if (!this.config.get('rememberPosition', true)) {
      return;
    }

    const directory = this.resolveDirectory(this.config.get('directory', ''));
    this.context.globalState.update(STATE_KEY, {
      directory,
      index: this.index
    });
  }

  tooltipBody(item, example) {
    const lines = [
      `${this.index + 1}/${this.items.length}`,
      item.file,
      item.text
    ];

    if (this.config.get('showExamples', true)) {
      lines.push('');
      if (example && example.status === 'ready') {
        lines.push(example.sentence);
        lines.push(example.translation);
      } else if (example && example.status === 'none') {
        lines.push(example.translation || '');
      } else if (example && example.status === 'error') {
        lines.push('');
      }
    }

    return lines.join('\n');
  }

  async loadExampleForCurrent() {
    if (!this.config.get('showExamples', true) || !this.items.length) {
      return;
    }

    const item = this.items[this.index];
    const cacheKey = this.cacheKeyFor(item);
    if (this.exampleCache.has(cacheKey)) {
      return;
    }

    const requestId = ++this.exampleRequestId;
    const word = extractWord(item.text);
    const sourceLanguage = this.sourceLanguageFor(item.text);
    const targetLanguage = this.config.get('translationLanguage', 'zh-CN');
    const requestOptions = {
      proxy: this.config.get('httpsProxy', ''),
      timeoutMs: this.config.get('requestTimeoutMs', 8000),
      googleSearchApiKey: this.config.get('googleSearchApiKey', ''),
      googleSearchCx: this.config.get('googleSearchCx', ''),
      googleSearchSites: this.config.get('googleSearchSites', [])
    };

    try {
      const result = await getExampleWithTranslation(word, sourceLanguage, targetLanguage, requestOptions);
      this.exampleCache.set(cacheKey, result);
      await this.saveExampleCache();
    } catch (error) {
      this.exampleCache.set(cacheKey, {
        status: 'error',
        message: error.message
      });
      await this.saveExampleCache();
    }

    if (requestId === this.exampleRequestId) {
      this.render();
    }
  }

  sourceLanguageFor(text) {
    const configured = this.config.get('exampleSourceLanguage', 'ja');
    if (configured !== 'auto') {
      return configured;
    }

    return /[\u3040-\u30ff\u3400-\u9fff]/.test(text) ? 'ja' : 'en';
  }

  cacheKeyFor(item) {
    return `${this.sourceLanguageFor(item.text)}:${extractWord(item.text)}`;
  }

  async saveExampleCache() {
    while (this.exampleCache.size > EXAMPLE_CACHE_LIMIT) {
      const firstKey = this.exampleCache.keys().next().value;
      this.exampleCache.delete(firstKey);
    }

    await this.context.globalState.update(EXAMPLE_CACHE_KEY, Object.fromEntries(this.exampleCache));
  }

  resolveDirectory(rawDirectory) {
    if (!rawDirectory || !rawDirectory.trim()) {
      return '';
    }

    let directory = rawDirectory.trim();
    if (directory === '~' || directory.startsWith(`~${path.sep}`) || directory.startsWith('~/')) {
      directory = path.join(os.homedir(), directory.slice(1));
    }

    if (path.isAbsolute(directory)) {
      return path.normalize(directory);
    }

    const workspaceFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (!workspaceFolder) {
      return path.resolve(directory);
    }

    return path.join(workspaceFolder.uri.fsPath, directory);
  }

  tooltip(extra) {
    return [
      'Line Memo',
      extra,
      '',
      'Click: copy current word',
      'Next: Ctrl+Alt+N / Cmd+Alt+N',
      'Previous: Ctrl+Alt+P / Cmd+Alt+P'
    ].filter(Boolean).join('\n');
  }
}

async function getExampleWithTranslation(word, sourceLanguage, targetLanguage, requestOptions) {
  const example = await findExampleSentence(word, sourceLanguage, requestOptions)
    || await findGoogleExampleSentence(word, sourceLanguage, requestOptions);

  if (!example) {
    const translation = await translateText(word, sourceLanguage, targetLanguage, requestOptions).catch(() => '');
    return {
      status: 'none',
      translation
    };
  }

  const translation = example.translation || await translateText(example.sentence, sourceLanguage, targetLanguage, requestOptions);
  return {
    status: 'ready',
    sentence: example.sentence,
    translation
  };
}

async function findGoogleExampleSentence(word, sourceLanguage, requestOptions) {
  if (!requestOptions.googleSearchApiKey || !requestOptions.googleSearchCx) {
    return null;
  }

  const url = new URL('https://www.googleapis.com/customsearch/v1');
  url.searchParams.set('key', requestOptions.googleSearchApiKey);
  url.searchParams.set('cx', requestOptions.googleSearchCx);
  url.searchParams.set('num', '5');
  url.searchParams.set('q', buildGoogleSearchQuery(word, sourceLanguage, requestOptions.googleSearchSites));

  const response = await requestJson(url, requestOptions);
  const items = Array.isArray(response.items) ? response.items : [];

  for (const item of items) {
    const sentence = extractSentenceFromSearchItem(item, word, sourceLanguage);
    if (sentence) {
      return {
        sentence,
        translation: ''
      };
    }
  }

  return null;
}

function buildGoogleSearchQuery(word, sourceLanguage, sites) {
  const languageHint = sourceLanguage === 'ja' ? '例文' : 'example sentence';
  const siteFilters = Array.isArray(sites) && sites.length
    ? ` (${sites.map((site) => `site:${site}`).join(' OR ')})`
    : '';

  return `"${word}" ${languageHint}${siteFilters}`;
}

function extractSentenceFromSearchItem(item, word, sourceLanguage) {
  const candidates = [
    item && item.snippet,
    item && item.htmlSnippet,
    item && item.title
  ].map(stripHtml).map(cleanSearchText).filter(Boolean);

  for (const candidate of candidates) {
    const sentence = pickSentenceContainingWord(candidate, word, sourceLanguage);
    if (sentence) {
      return sentence;
    }
  }

  return '';
}

function pickSentenceContainingWord(text, word, sourceLanguage) {
  const normalizedWord = word.toLowerCase();
  const parts = text
    .split(/(?<=[。！？!?\.])\s+|[｜|]/)
    .map(cleanSearchText)
    .filter(Boolean);

  for (const part of parts) {
    if (!containsWord(part, normalizedWord, sourceLanguage)) {
      continue;
    }

    const sentence = trimSearchSentence(part);
    if (sentence && sentence.length <= 220) {
      return sentence;
    }
  }

  const fallback = trimSearchSentence(text);
  if (fallback && containsWord(fallback, normalizedWord, sourceLanguage) && fallback.length <= 220) {
    return fallback;
  }

  return '';
}

function containsWord(text, normalizedWord, sourceLanguage) {
  if (sourceLanguage === 'en') {
    return text.toLowerCase().includes(normalizedWord);
  }

  return text.includes(normalizedWord) || text.toLowerCase().includes(normalizedWord);
}

function stripHtml(text) {
  return String(text || '').replace(/<[^>]*>/g, ' ');
}

function cleanSearchText(text) {
  return cleanText(String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\.\.\./g, ' ')
    .replace(/…/g, ' '));
}

function trimSearchSentence(text) {
  return cleanSearchText(text)
    .replace(/^(例文|Examples?|Sentences?)[:：]\s*/i, '')
    .replace(/\s*[-–—]\s*(Weblio|Jisho|Tatoeba).*$/i, '')
    .trim();
}

async function findExampleSentence(word, sourceLanguage, requestOptions) {
  const url = new URL('https://tatoeba.org/en/api_v0/search');
  url.searchParams.set('query', word);
  url.searchParams.set('from', sourceLanguage === 'ja' ? 'jpn' : 'eng');
  url.searchParams.set('sort', 'relevance');
  url.searchParams.set('orphans', 'no');
  url.searchParams.set('unapproved', 'no');
  url.searchParams.set('trans_filter', 'limit');
  url.searchParams.set('trans_to', 'cmn');
  url.searchParams.set('trans_link', 'direct');
  url.searchParams.set('trans_orphan', 'no');
  url.searchParams.set('trans_unapproved', 'no');

  const response = await requestJson(url, requestOptions);
  const results = Array.isArray(response.results) ? response.results : [];
  const normalizedWord = word.toLowerCase();

  for (const result of results) {
    const sentence = cleanText(result && result.text);
    if (!sentence) {
      continue;
    }

    if (sourceLanguage === 'en' && !sentence.toLowerCase().includes(normalizedWord)) {
      continue;
    }

    if (sentence.length > 180) {
      continue;
    }

    const chineseTranslation = pickChineseTranslation(result);
    if (chineseTranslation) {
      return {
        sentence,
        translation: chineseTranslation
      };
    }

    return {
      sentence,
      translation: ''
    };
  }

  return null;
}

async function translateText(text, sourceLanguage, targetLanguage, requestOptions) {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', sourceLanguage);
  url.searchParams.set('tl', targetLanguage);
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', text);

  const response = await requestJson(url, requestOptions);
  if (!Array.isArray(response) || !Array.isArray(response[0])) {
    throw new Error('unexpected translation response');
  }

  return response[0]
    .map((part) => Array.isArray(part) ? part[0] : '')
    .filter(Boolean)
    .join('');
}

function pickChineseTranslation(result) {
  const translations = Array.isArray(result && result.translations) ? result.translations : [];
  for (const group of translations) {
    const candidates = Array.isArray(group) ? group : [];
    for (const candidate of candidates) {
      if (candidate && candidate.lang === 'cmn' && candidate.text) {
        return cleanText(candidate.text);
      }
    }
  }

  return '';
}

function requestJson(url, options) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const timeoutMs = options.timeoutMs || 8000;
    const request = requestUrl(url, options, (response) => {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`request failed with HTTP ${response.statusCode}`));
        return;
      }

      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (error) {
          reject(new Error(`invalid JSON response: ${error.message}`));
        }
      });
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`request timed out after ${timeoutMs}ms`));
    });
    request.on('error', reject);
    request.end();
  });
}

function requestUrl(url, options, callback) {
  const proxy = parseProxy(options.proxy);
  if (!proxy) {
    const client = url.protocol === 'https:' ? https : http;
    return client.request(url, {
      headers: {
        'user-agent': 'line-memo-vscode-extension'
      }
    }, callback);
  }

  if (url.protocol === 'http:') {
    const proxyClient = proxy.protocol === 'https:' ? https : http;
    return proxyClient.request({
      protocol: proxy.protocol,
      hostname: proxy.hostname,
      port: proxy.port,
      method: 'GET',
      path: url.href,
      headers: {
        host: url.host,
        'user-agent': 'line-memo-vscode-extension'
      }
    }, callback);
  }

  const requestOptions = {
    host: proxy.hostname,
    port: proxy.port,
    method: 'CONNECT',
    path: `${url.hostname}:${url.port || 443}`,
    headers: {
      host: `${url.hostname}:${url.port || 443}`
    }
  };

  const proxyClient = proxy.protocol === 'https:' ? https : http;
  const connectRequest = proxyClient.request(requestOptions);
  connectRequest.on('connect', (response, socket) => {
    if (response.statusCode !== 200) {
      socket.destroy();
      connectRequest.destroy(new Error(`proxy CONNECT failed with HTTP ${response.statusCode}`));
      return;
    }

    const secureSocket = tls.connect({
      socket,
      servername: url.hostname
    });

    const secureRequest = https.request({
      host: url.hostname,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      createConnection: () => secureSocket,
      headers: {
        host: url.host,
        'user-agent': 'line-memo-vscode-extension'
      }
    }, callback);

    secureRequest.on('error', (error) => connectRequest.emit('error', error));
    secureRequest.end();
  });

  return connectRequest;
}

function parseProxy(rawProxy) {
  if (!rawProxy || !rawProxy.trim()) {
    return null;
  }

  const proxyUrl = new URL(rawProxy.trim());
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    throw new Error('lineMemo.httpsProxy must start with http:// or https://');
  }

  return {
    protocol: proxyUrl.protocol,
    hostname: proxyUrl.hostname,
    port: Number(proxyUrl.port || (proxyUrl.protocol === 'https:' ? 443 : 80))
  };
}

function extractWord(text) {
  const parts = text.split(/\s[-–—:：|｜,，;；]\s|[-–—:：|｜,，;；]/);
  return cleanText(parts[0] || text);
}

function cleanText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function formatExample(example) {
  if (!example) {
    return '';
  }

  if (example.status === 'ready') {
    return [example.sentence, example.translation].filter(Boolean).join('  ');
  }

  if (example.status === 'none') {
    return example.translation || '';
  }

  return '';
}

function withTrailingPosition(text, position, maxLength) {
  const suffix = `  ${position}`;
  const bodyMaxLength = Math.max(maxLength - suffix.length, 0);
  return `${truncate(text, bodyMaxLength)}${suffix}`;
}

async function readTxtItems(directory, includeBlankLines) {
  const stat = await fs.promises.stat(directory).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`directory does not exist: ${directory}`);
  }

  const fileNames = await fs.promises.readdir(directory);
  const txtFiles = fileNames
    .filter((fileName) => fileName.toLowerCase().endsWith('.txt'))
    .sort((a, b) => a.localeCompare(b));

  const items = [];
  for (const fileName of txtFiles) {
    const filePath = path.join(directory, fileName);
    const fileStat = await fs.promises.stat(filePath);
    if (!fileStat.isFile()) {
      continue;
    }

    const content = await fs.promises.readFile(filePath, 'utf8');
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const text = line.trim();
      if (!includeBlankLines && !text) {
        continue;
      }

      items.push({ file: fileName, text });
    }
  }

  return items;
}

function truncate(text, maxLength) {
  if (text.length <= maxLength) {
    return text;
  }

  if (maxLength <= 3) {
    return '.'.repeat(Math.max(maxLength, 0));
  }

  return `${text.slice(0, maxLength - 3)}...`;
}

function randomIndex(length, currentIndex) {
  if (length <= 1) {
    return 0;
  }

  let nextIndex = Math.floor(Math.random() * length);
  while (nextIndex === currentIndex) {
    nextIndex = Math.floor(Math.random() * length);
  }
  return nextIndex;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

module.exports = {
  activate,
  deactivate
};
