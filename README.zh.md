---
description: "一次性的 MiniMax Code subagent 提供方，用于选择委派后端、安装 Profile bundle 或配置无人值守的 MiniMax Code 委派。"
kind: "package-bundle"
---

# @deer-ai/dsh-subagent-mcode

[English](README.md) | 中文

## 概述

当委派工作需要在父会话工作区中的真实无人值守 MiniMax Code 会话内运行时，把 `@deer-ai/dsh-subagent-mcode` 安装进 Profile。每次委派都会为一个自包含文本任务启动全新的 `mcode acp`（ACP v1 over stdio），并且只返回所选答案或安全失败诊断。本机已登录的 `mcode` CLI 继续作为身份验证的权威来源，因此本提供方不创建任何 DSH 凭据，而 `permissionMode` 选择非交互式审批行为。Bundle 注册该提供方，以全局工具形式添加其委派工具，并提供设置页：读取账号模型列表，并为该行保存默认模型与推理档位。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制与未做的工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

当任务需要委派给本机 CLI 登录下的 MiniMax Code 模型时，在 Web 或 Desktop 插件页面启用 **MiniMax Code 子智能体**。

### 前置条件

本机必须已安装并登录 `mcode` CLI（实测版本 0.8.5）。发布版安装布局为 `%USERPROFILE%\.minimax-code\<ver>\node_modules\@minimax-ai\code\cli.js`，由 `current` 指针文件选择版本。provider 直接解析包内的 `cli.js`，并使用安装器固定的 Volta Node（`C:\Program Files\Volta\node.exe`）启动它，因此绕开了需要 shell 解释的 `.cmd` / `.ps1` 垫片。用 `command` 指定绝对路径可覆盖它。

### 安装 Bundle

启用 bundle 会通过常规 bundle 安装器安装该包并选择其 profile 层。该层注册 `mcode` 提供方，把 `subagent_mcode` 作为全局工具添加到每个 Agent，并挂载 bundle 详情页背后的设置服务；在发生委派或探测之前不会启动任何子进程。安装器提示需要重启时再重启。

关闭会取消选择该层并保留已安装的包。启用或关闭都会在运行中的 Host 里注册或移除该全局工具，因此在线的 Agent 会在下一次请求时看到变化。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providerName` | `mcode` | `ctx.subagents` 上的非空注册名；每个挂载实例需要唯一值 |
| `command` | 本机 `current` 指针指向的 `cli.js` | 原生 mcode 可执行文件，或包内 `cli.js` 的绝对路径。`.cmd`/`.ps1` 等 shell 垫片会被拒绝 |
| `node` | 安装器的 Volta Node | 当 `command` 指向 JavaScript 入口时使用的 Node 可执行文件 |
| `model` | mcode 自身默认 | 该提供方实例每次运行固定的可选模型，形如 `minimax/MiniMax-M3.1-Flash`；会按账号模型目录校验 |
| `effort` | 该模型默认 | 可选，推理档位（如 `low` / `medium` / `high` / `xhigh` / `max` / `default`），按所选模型校验 |
| `permissionMode` | `bypass_permissions` | 该提供方实例每次运行固定的无人值守权限姿态 |
| `env` | `{}` | 在已剥离凭据的父环境之上叠加的显式子进程环境 |
| `disposeGraceMs` | `3000` | 共享托管区间终止层级之间的宽限时间 |

| `permissionMode` 取值 | 对应 mcode 配置 | 行为 |
|---|---|---|
| `bypass_permissions` | `bypassPermissions`（Full access） | 会话配置为完全访问，并对任何权限请求选择「允许一次」 |
| `auto-approve` | `auto`（Auto） | 让 mcode 自动处理权限；若仍收到权限请求，选择「允许一次」 |
| `deny` | `default`（Ask） | 拒绝每个服务端权限请求，因此需要权限的运行会被拒绝 |

配置的 `model` 会与 `session/new` 返回的模型目录校验；若该值不在账号目录中，运行会在启动阶段直接失败，而不是静默回退。配置的 `effort` 通过 mcode 的 `thinkingEffort` 配置项下发，mcode 会按所选模型可接受的档位校验，未列出的档位在启动阶段即失败。先设置模型，再设置推理档位。

bundle 详情页承载模型设置：它在临时目录里跑一次一次性 ACP 握手来探测账号，列出该会话公布的模型及各模型的推理档位，并在选择时立即持久化——没有保存按钮；委派单个任务时仍可用参数覆盖这两项。当探测结果为 `mcode-missing` 时，页面用指向 [MiniMax Code](https://www.minimax.io) 的安装引导与「重新检测」按钮替代选择器，因此 CLI 不存在时不会提供任何可选项。

### 暴露工具

bundle 以 Host 行插入 `tool-subagent-mcode`，因此 `subagent_mcode` 是对每个 preset（包括 minimal）都可见的全局工具。后续用户补丁可以按 id 配置或禁用该行。若要在不选择 bundle 层的情况下挂载提供方、工具与设置服务，在 `cordis.patch.yml` 中插入同样的行：

```yaml
- insert:
    - id: subagent-mcode
      name: '@deer-ai/dsh-subagent-mcode'
    - id: tool-subagent-mcode
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: mcode
        toolName: subagent_mcode
        maxDepth: provider-managed
    - id: mcode-settings
      name: '@deer-ai/dsh-subagent-mcode/settings'
```

工具在接受任务后返回子代理名称，并在完成时把结果发送给父 Agent。每次外部激活只执行一次，不接受后续输入或恢复。

### 你会得到什么

完成通知包含 MiniMax Code 产出的最后一条非空助手消息，或停止原因加可选的安全诊断。MiniMax Code 运行自己的 agent 循环与工具，因此它的推理、工具活动与原始 stderr 不会进入父会话；只有最终答案被返回。不会创建本地子会话。

### 失败与恢复

启动失败发生在运行发布之前，会以固定诊断拒绝该次委派，诊断中给出阶段（`initialize`、`session-start`、`configure`、`prompt`、`process` 或 `teardown`）与粗略分类。mcode 通过 JSON-RPC 错误响应返回的产品级消息（例如模型不在目录、档位不合法、账号余额不足）会经过单行化与长度截断后附加在诊断之后；原始协议文本留在 Host stderr。被取消的运行以 `aborted` 结算；已完成但没有非空答案的回合以错误结算。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 —— 点击展开</summary>

本节说明本提供方如何驱动 `mcode acp`，以及可观察行为来自何处；完整契约见[使用本包](#use-this-package)。

### 设计概念

- **每次运行一个全新进程与会话。** 每次运行都启动全新的 ACP 服务端，并为一条提示只打开一个会话；没有续接、恢复或池化。
- **CLI 登录是权威来源。** 本提供方不创建凭据、不添加 API key；它复用本机 CLI 已登录的账号，包括该账号的模型目录。
- **默认无人值守。** 默认以完全访问（`bypassPermissions`）启动，不向用户弹权限提示；可选的 `deny` 姿态会拒绝服务端权限请求。任何其他服务端请求都会使该次运行失败。

### 源码地图

| 文件 | 角色 |
|---|---|
| [`lib/index.js`](lib/index.js) | 插件入口：配置 schema、命令解析、提供方注册 |
| [`lib/run.js`](lib/run.js) | 运行生命周期：启动计划解析、spawn、发布、结算、取消、销毁 |
| [`lib/wire.js`](lib/wire.js) | 最小 ACP v1 JSON-RPC 协议实现 |
| [`lib/probe.js`](lib/probe.js) | 只读设置探测：一次性握手、模型与推理档位目录 |
| [`lib/settings-service.js`](lib/settings-service.js) | Host Remote（`probe` / `save`），读写提供方行的配置 |
| [`lib/client.js`](lib/client.js) | 浏览器半边：bundle 详情页的模型表单与安装引导 |
| [`cordis.patch.yml`](cordis.patch.yml) | 注册提供方、委派工具与设置服务的 Profile 层 |

### 运行流程

启动只接受非空的文本块序列，并使用 subagent 服务选定的子工作目录。它经 subprocess seam 在该目录启动 `node <cli.js> acp`，完成 `initialize` 握手，用 `session/new` 打开一个会话，然后依次设置 `permissionMode`、`model`、`thinkingEffort`。只有这些步骤全部成功后运行才被发布；任何更早的失败都会以安全诊断拒绝该次委派。

已发布的运行只发送一次 `session/prompt`，并按 `messageId` 聚合 `agent_message_chunk` 更新。最后一条非空助手消息是答案权威；思考块与工具调用流量永不被选中。终止 `stopReason` 映射为 `completed`、`max-tokens`、`refusal`、`aborted` 或错误（`max_turn_requests` 也归为错误并标记为 `limit`）。取消时先以通知（notification）发送 `session/cancel`，再终止托管进程区间。

### 协议事实

已针对 MiniMax Code (mcode) 0.8.5 实测：

- `session/new` 返回 `models.availableModels`（账号模型目录，`modelId` 形如 `minimax/MiniMax-M3.1-Flash`）与 `configOptions`（`permissionMode`、`model`、`thinkingEffort`、`contextWindow`；注意是 `thinkingEffort` 而非 `effort`）。
- `session/set_config_option` 的 `permissionMode` 原生取值为 `default` / `auto` / `bypassPermissions`；未知模型或档位返回 JSON-RPC `-32602`。它采用 `{sessionId, configId, value}` 并回传会话更新后的 `configOptions`，wire 会采纳它，因此切换模型后会显露出该模型的推理档位选项。
- `session/prompt` 的内容数组参数名是 `prompt`；助手文本以 `session/update` 通知流式送达，`sessionUpdate` 为 `"agent_message_chunk"`；提示请求以 `{ stopReason }` 结算。
- `session/cancel` 是客户端通知（notification），不是请求：按请求发送会被拒绝为 `-32601 Method not found`。发送通知后，进行中的 `session/prompt` 解析为 `{ stopReason: "cancelled" }`。
- 服务端的 `session/request_permission` 以 `allow-once`、可选的 `allow-always`、`deny` 作为 `optionId`；`auto-approve` / `bypass_permissions` 姿态只选择 `kind` 为 `allow_once` / `allow_always` 的选项，`deny` 姿态回 `cancelled`。

</details>

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与未做的工作

- **仅限委派。** MiniMax Code 模型无法被选为主会话模型。MiniMax Code 运行自己的 agent 循环，因此 DSH 看不到它的逐工具步骤，只有最终答案回到父会话。
- **每实例一个模型。** 目录把子代理模型选择绑定到 DSH 自己的 LLM provider，因此外部提供方无法提供逐次调用的模型选择。要暴露多个模型，请挂载多个实例，各自使用不同的 `providerName` 与不同的工具名。
- **需要本机登录。** 当 CLI 缺失、未登录，或配置的模型不在账号目录中时，委派会在启动阶段失败。账号余额不足等运行期错误会在提示阶段以错误诊断返回。
- **模型与档位 id 属于 MiniMax Code 自身。** 配置值必须是账号会话公布过的取值，设置页才是权威列表；未公布的取值会在配置阶段失败，而不是回退。
- **设置页探测要启动一次进程。** 读取模型列表会在临时目录执行一次真实 ACP 握手，并限时 45 秒；它从不提交提示。
- **权限请求的实际触发取决于 mcode 自身的权限策略。** 插件在 ACP 层按上述方式应答；实测 0.8.5 中即使切到 `default` 姿态，本轮文件写入或删除也可能由 mcode 自身策略直接放行而不发出 `request_permission`。
- **不是 LLM provider 桥。** 若要在 DSH 主模型选择器中注册这些模型，需要逆向上游 WebSocket 协议与凭据容器；该方案经评估后被有意排除在范围之外。
