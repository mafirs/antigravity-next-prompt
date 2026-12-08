[English](README.md) · [简体中文](README.zh-CN.md)

# antigravity-next-prompt

A macOS plugin that suggests your next message in the Antigravity Desktop composer. Press **Tab** to put the suggestion in your draft. You decide when to send it.

## Install in three steps

1. Install Antigravity Desktop in `/Applications`, sign in to the official `agy` CLI, and have Node.js 22+ and Python 3 (`/usr/bin/python3`, supplied by the Xcode Command Line Tools) available. The installer supports **Desktop 2.38.x + agy 1.5.x**. The launcher finds Node on PATH or in either Homebrew prefix. It finds agy in `~/.local/bin`, on PATH or in Homebrew.
2. Download and extract the repository, or run `git clone https://github.com/mafirs/antigravity-next-prompt.git`. Keep the `antigravity-next-prompt` directory where you want it to stay and run `./install.sh` from it. The installer checks the versions, validates access with a synthetic model request, creates private settings, links the checkout into Antigravity’s plugins directory and enables it with agy. On repeat runs it preserves your settings and reuses valid checks.
3. **Quit Desktop normally with ⌘Q**, double-click **Start Antigravity.command**, and allow the **predictor sidecar** when Antigravity asks. Use this launcher whenever you want suggestions. Send a message, wait for the reply to finish and focus the empty composer.

## When suggestions appear

| Action or state | What happens |
| --- | --- |
| A reply finishes and the Stop hook reports idle | The plugin matches the conversation and the text of the latest user message before predicting. Text sent with a screenshot counts. Image-only messages and standalone control commands such as `/compact` skip prediction. Command chips are read as slash text for matching. |
| The composer is focused and empty | The suggestion uses the native placeholder’s styling and wraps to at most three visible lines. The outer editor grows as needed so the toolbar moves below the suggestion and its buttons stay clear. |
| Start typing, then clear the draft | The suggestion hides while you type and returns when the draft is empty if the turn is still current. |
| Switch conversations during prediction | The pending prediction is cancelled. Return to the same unchanged turn within 30 seconds to retry once. |
| A background conversation finishes | Its Stop event is queued for up to 15 minutes, with space for 20 conversations. Return to the conversation and the matching finished turn to trigger prediction. |
| Compose Chinese with an IME | Tab stays with the IME during composition and through the first animation frame after composition ends. |
| Press Tab / Esc | An unmodified Tab accepts a visible suggestion. Esc dismisses it for the turn. Normal undo and redo work in the draft. |
| Open a menu, select text or attach a file to the draft | Acceptance is suspended while the control or draft needs the keyboard. |

Suggestions follow the language, tone and length of your recent messages. Short requests get a short sentence. Paragraph-style messages can get two to four sentences. The draft text is a single line with no newline characters, up to 200 characters in Chinese or 45 words in English. Longer text may be clipped in the preview.

By default, the official CLI runs `gemini-4-hydrogen-low` in an isolated ACP session. A new ACP session or REST request takes up to 20 recent turns, and a reused ACP session sends only new turns. The context budget is 30,000 Unicode characters, including instructions and JSON formatting. REST counts the entire serialized JSON body against the same budget. Long messages can be shortened to their opening and ending, and images stay out of the prediction.

With ACP, the predictor sends the selected conversation text through the signed-in CLI and keeps its own workspace and conversation storage. Predictions add no messages to your main chat and no conversations to the Desktop sidebar. When switching between two of your own Pro accounts, quit and reopen via the launcher after switching. Each launch clears the predictor’s cached login so the CLI can use the current sign-in.

## Manual API alternatives

Settings live in `~/Library/Caches/antigravity-next-prompt/settings.json` (mode `0600`). Defaults are `mode: live`, `primary: acp` and `fallbackMode: manual`. To use a separate API, merge **one** of these examples into the existing settings. Merge the nested `proof` field as well, keeping the installed version and validation fields. Replace the model placeholder with an ID enabled by your provider.

**OpenAI-compatible Chat Completions**

```json
{
  "primary": "openai",
  "fallbackMode": "manual",
  "openai": { "base": "https://api.openai.com/v1", "model": "YOUR_MODEL_ID" },
  "proof": { "openai": true }
}
```

For `gpt-6-luna`, you can set `openai.reasoningEffort` to `none`, `low`, `medium`, `high`, or `xhigh`. Omit it for models or compatible APIs that do not support this option.

**Gemini REST**

```json
{
  "primary": "gemini",
  "fallbackMode": "manual",
  "gemini": { "model": "YOUR_GEMINI_MODEL_ID" },
  "proof": { "gemini": true }
}
```

With Desktop running from the launcher, use the matching command below in the repository. Type a dedicated API key at the hidden prompt. The short-lived shell hands it to the verified local sidecar, which keeps it in memory. Keep keys out of the repository, settings and persistent shell profiles.

```sh
# OpenAI-compatible
/bin/bash -c 'read -rsp "OpenAI key: " NEXT_PROMPT_OPENAI_KEY && echo && export NEXT_PROMPT_OPENAI_KEY && exec "./Start Antigravity.command" --provide-keys'
# Gemini
/bin/bash -c 'read -rsp "Gemini key: " NEXT_PROMPT_GEMINI_KEY && echo && export NEXT_PROMPT_GEMINI_KEY && exec "./Start Antigravity.command" --provide-keys'
```

The selected API receives the conversation text used for prediction and may charge for requests. An OpenAI or Gemini primary never falls back to ACP. When the instance is ineligible, the API key or provider verification is missing, or the API request fails, no suggestion is shown. Request failures are recorded in `last-status.json`. Set `primary` back to `acp` to return to the CLI. An ACP failure under the default manual policy sends nothing to a fallback provider.

## Updates, diagnostics and rollback

A Desktop upgrade outside 2.38.x stops page attachment. ACP also requires agy 1.5.x. OpenAI and Gemini predictions can continue if the agy version changes or is unavailable. After installing a plugin release that supports a new version combination, run `./install.sh --refresh`, then quit and reopen via the launcher. Refresh checks the private runner, updates the recorded versions, and preserves custom settings.

For missing suggestions, check `last-status.json` next to the settings. It retains up to 20 events with stage names, timing and short conversation hashes. For ACP, look for `hook_received → paired → acp_ok → offered → shown`. A `pair_skip` event records a reason such as `user_mismatch` or `background_expired`.

To uninstall, run `./install.sh --rollback` (also available via `"./Start Antigravity.command" --rollback`). This removes the plugin registration, symlink, private settings, prediction cache and owned helper processes. If the launcher’s Desktop is running, rollback requests a normal quit and reopens Desktop normally. If another Desktop instance is running, quit it yourself first. Repeating rollback after removal is safe. Your checkout stays available for reinstall.

## Platform and terms

This unofficial community plugin supports **macOS and Antigravity Desktop only**. It uses a verified loopback debugging port to insert the gray overlay into the running Desktop page and leaves the installed `.app` bundle intact. Local processes that can connect to the debugging port can access the running page. The official CLI handles authentication. Section 6 of Google’s terms covers supported interfaces such as ACP and restricts modifying the runtime and using account entitlements. [Google Antigravity Additional Terms](https://antigravity.google/terms/)

Licensed under the [MIT License](LICENSE).
