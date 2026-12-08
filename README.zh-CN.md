[English](README.md) · [简体中文](README.zh-CN.md)

# antigravity-next-prompt

在 macOS 的 Antigravity Desktop 输入框里，用浅灰字提示你下一句可能想说什么。按 **Tab** 把建议放进草稿，发送时机由你决定。

## 三步安装

1. 将 Antigravity Desktop 安装到 `/Applications`，登录官方 `agy` CLI，并准备 Node.js 22+ 和 Python 3（Xcode Command Line Tools 提供的 `/usr/bin/python3`）。安装支持 **Desktop 2.38.x + agy 1.5.x**。脚本从 PATH 或两种 Homebrew 安装目录查找 Node，从 `~/.local/bin`、PATH 或 Homebrew 查找 agy。
2. 下载并解压仓库，或执行 `git clone https://github.com/mafirs/antigravity-next-prompt.git`。把 `antigravity-next-prompt` 目录放到打算长期保留的位置，进入后执行 `./install.sh`。脚本检查版本，用一条合成请求验证登录与模型权限，生成私有配置，把当前目录软链到插件目录，再调用 agy 启用插件。重复运行会保留已有配置，并复用仍然有效的验证结果。
3. **按 ⌘Q 正常退出桌面**，双击 **Start Antigravity.command** 重开，遇到提示时允许启用 **predictor sidecar**。以后要使用灰字时也从这个启动器打开。发一条消息，等回复完成，把焦点放回空输入框就能看到建议。

## 触发规则和快捷键

| 动作或状态 | 输入框的表现 |
| --- | --- |
| 回复完成，Stop Hook 报告已空闲 | 先匹配会话和最后一条用户正文，再预测。截图加文字可以触发，纯图片和单独发送的 `/compact` 等控制命令会跳过预测。用于配对时，命令气泡会还原成斜杠命令文本。 |
| 输入框有焦点且草稿为空 | 灰字沿用原生占位符样式，自动折行，最多显示三行。编辑区外层按需增高，把工具栏向下推，避免遮住按钮。 |
| 开始打字，再删空草稿 | 打字时隐藏。仍是当前轮次时，删空就恢复同一句建议。 |
| 预测中切换会话 | 正在等待的预测会取消。30 秒内切回原会话且轮次未变，会补跑一次。 |
| 后台会话完成回复 | Stop 事件最多保留 15 分钟，队列最多容纳 20 个会话。切回并匹配到已完成的轮次后触发预测。 |
| 使用中文输入法选词 | 组词期间及结束后的第一帧，Tab 都留给输入法。 |
| 按 Tab 或 Esc | 单按 Tab 接受可见建议，Esc 放弃本轮建议。草稿支持正常撤销和重做。 |
| 打开菜单、选中文字或在草稿中添加附件 | 暂停接受建议，保留原来的键盘操作。 |

建议会模仿你最近几条消息的语言、口吻和篇幅。短问给一句简短建议，段落式表达可以给两到四句。草稿文本为单行，中文最多 200 字，英文最多 45 词。较长的建议可能只显示一部分。

默认由官方 CLI 在隔离 ACP 会话中运行 `gemini-4-hydrogen-low`。ACP 新会话和 REST 请求最多取最近 20 轮，复用 ACP 会话时只发送新增轮次。上下文预算为 30,000 个 Unicode 字符，包含指令和 JSON 格式。REST 按序列化后的完整 JSON 请求体计算同一预算。长消息可能只保留开头和结尾，图片本身不进入预测请求。

使用 ACP 时，预测会通过已登录的 CLI 发送选中的会话文字，并使用独立的工作目录和会话存储。主对话不会多出消息，桌面侧栏也不会多出预测会话。如果你有两个自己的 Pro 账号，切换后正常退出并用启动器重开。每次启动都会清理预测进程自己的登录缓存，让 CLI 使用当前登录身份。

## 手动切换备用 API

设置文件位于 `~/Library/Caches/antigravity-next-prompt/settings.json`，权限为 `0600`。默认是 `mode: live`、`primary: acp`、`fallbackMode: manual`。要切换服务商，将下面**一组**字段合并进现有配置；嵌套的 `proof` 也要合并，保留已有版本和验证字段。模型占位符换成你的服务商已开通的模型 ID。

**OpenAI 兼容 Chat Completions**

```json
{
  "primary": "openai",
  "fallbackMode": "manual",
  "openai": { "base": "https://api.openai.com/v1", "model": "YOUR_MODEL_ID" },
  "proof": { "openai": true }
}
```

使用 `gpt-6-luna` 时，可将 `openai.reasoningEffort` 设为 `none`、`low`、`medium`、`high` 或 `xhigh`。模型或兼容接口不支持该选项时，省略这个字段。

**Gemini REST**

```json
{
  "primary": "gemini",
  "fallbackMode": "manual",
  "gemini": { "model": "YOUR_GEMINI_MODEL_ID" },
  "proof": { "gemini": true }
}
```

从启动器打开桌面，在仓库目录执行对应命令，在隐藏输入提示处粘贴专用 API Key。短命 shell 把 Key 交给已核对身份的本机 sidecar，只在内存保留。不要把 Key 写进仓库、配置或 shell 启动文件。

```sh
# OpenAI 兼容接口
/bin/bash -c 'read -rsp "OpenAI key: " NEXT_PROMPT_OPENAI_KEY && echo && export NEXT_PROMPT_OPENAI_KEY && exec "./Start Antigravity.command" --provide-keys'
# Gemini
/bin/bash -c 'read -rsp "Gemini key: " NEXT_PROMPT_GEMINI_KEY && echo && export NEXT_PROMPT_GEMINI_KEY && exec "./Start Antigravity.command" --provide-keys'
```

选中的 API 会收到用于预测的会话文字，并可能计费。以 OpenAI 或 Gemini 为主通道时，实例未通过检查、缺少 API Key 或通道验证、请求失败，都只会跳过建议，绝不回退 ACP。请求失败会写入 `last-status.json`。把 `primary` 改回 `acp` 即可恢复 CLI。默认手动模式下，ACP 失败不会向备用服务商发送内容。

## 升级、诊断与回滚

Desktop 跨出 2.38.x 后，插件会停止接入页面。ACP 还要求 agy 为 1.5.x。OpenAI 或 Gemini 为主通道时，agy 版本变动或读不到版本都不影响接入。换到支持新版本组合的插件发行版后，执行 `./install.sh --refresh`，再正常退出并用启动器重开。刷新会检查私有预测目录、更新实际版本记录，并保留自定义配置。

没有出现灰字时，可以看设置文件旁的 `last-status.json`。它最多保留 20 条事件，包含阶段、时间和会话短哈希。ACP 路径可见 `hook_received → paired → acp_ok → offered → shown`。`pair_skip` 会记录原因，例如正文不匹配（`user_mismatch`）或后台事件过期（`background_expired`）。

卸载执行 `./install.sh --rollback`，也可用 `"./Start Antigravity.command" --rollback`。回滚会移除插件注册、软链、私有设置、预测缓存和本插件的辅助进程。如果桌面由启动器打开，会请求正常退出并以普通方式重开；遇到其他桌面实例则提示你先自行退出。卸载后可重复执行，仓库目录保留，方便重装。

## 平台与条款

这是仅支持 **macOS + Antigravity Desktop** 的社区非官方扩展。插件通过经核验的回环调试端口，在正在运行的桌面页面里加入灰字，`.app` 安装包保持原样。能够连接调试端口的本机进程可以访问正在运行的页面。认证由官方 CLI 处理。Google 附加条款第 6 条涉及 ACP 等受支持的接口，也限制修改运行时和使用账号权益。[Google Antigravity 附加条款](https://antigravity.google/terms/)

本项目采用 [MIT 协议](LICENSE)。
