# Line Memo

一个用于背日语、英文和单词的本地 VS Code 扩展。它会读取指定目录下所有 `.txt` 文件的内容，按行显示在 VS Code 底部状态栏里。

## 用法

1. 在 VS Code 中打开这个扩展目录。
2. 按 `F5` 启动 Extension Development Host 试用。
3. 在新开的 VS Code 窗口中运行命令 `Line Memo: Pick Txt Directory`，选择存放 `.txt` 的目录。
4. 底部状态栏会显示当前行。
5. 按 `Ctrl+Alt+N` 显示下一条，macOS 是 `Cmd+Alt+N`。
6. 按 `Ctrl+Alt+P` 显示上一条，macOS 是 `Cmd+Alt+P`。
7. 点击底部状态栏文字会复制当前词汇。

也可以在 VS Code 设置里直接配置：

```json
{
  "lineMemo.directory": "/Users/you/words",
  "lineMemo.random": false,
  "lineMemo.showFileName": false,
  "lineMemo.maxLength": 180,
  "lineMemo.showExamples": true,
  "lineMemo.exampleSourceLanguage": "ja",
  "lineMemo.translationLanguage": "zh-CN",
  "lineMemo.googleSearchApiKey": "",
  "lineMemo.googleSearchCx": "",
  "lineMemo.googleSearchSites": ["ejje.weblio.jp", "tatoeba.org", "jisho.org"],
  "lineMemo.httpsProxy": "http://127.0.0.1:7890"
}
```

## 例句和翻译

开启 `lineMemo.showExamples` 后，插件会在当前词汇后面用空格拼接一条例句和中文翻译。例句还没有加载好时不会显示加载提示。状态栏末尾会显示当前进度，例如 `12/300`。

- 例句来源：Tatoeba 公开例句库
- 备用例句来源：Google Custom Search JSON API
- 翻译来源：优先使用 Tatoeba 的中文翻译，没有时使用 Google Translate 的公开接口
- 结果会缓存在 VS Code 全局状态里，避免每次切换都重复请求
- 如果网络需要代理，设置 `lineMemo.httpsProxy`，例如 `http://127.0.0.1:7890`
- 如果你的文本混合日语和英文，可以把 `lineMemo.exampleSourceLanguage` 设置为 `auto`

Google 搜索是可选的。需要先创建 Google Programmable Search Engine，拿到 API key 和 Search Engine ID，然后配置：

```json
{
  "lineMemo.googleSearchApiKey": "你的 API key",
  "lineMemo.googleSearchCx": "你的 Search Engine ID",
  "lineMemo.googleSearchSites": ["ejje.weblio.jp", "tatoeba.org", "jisho.org"]
}
```

查找顺序是：

```txt
本地缓存 -> Tatoeba -> Google Custom Search -> 单词中文翻译
```

点击状态栏复制的是当前行提取出的词汇。插件会优先取分隔符前的内容，例如：

```txt
覚える - to remember
take care of - 照顾
```

复制结果分别是 `覚える` 和 `take care of`。

## 文本格式

每个 `.txt` 文件按行读取，空行默认跳过。例如：

```txt
覚える - to remember
忘れる - to forget
apple - 苹果
take care of - 照顾
```

## 命令

- `Line Memo: Next Line`
- `Line Memo: Previous Line`
- `Line Memo: Reload Txt Lines`
- `Line Memo: Toggle Random Mode`
- `Line Memo: Pick Txt Directory`
- `Line Memo: Copy Current Word`
- `Line Memo: Refresh Example Sentence`

## 打包安装

如果你想打成 `.vsix` 安装包：

```bash
npm run package
```

然后在 VS Code 中运行 `Extensions: Install from VSIX...`，选择生成的 `.vsix` 文件。
