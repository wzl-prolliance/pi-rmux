# Rmux 任务协议 v1

Rmux 只接收状态，不接受远程命令。支持同一设备的一个裸 SSH 终端及多个 tmux 窗格，每个终端或窗格一个当前状态。无需注册工具名。Pi 的适配器是 [extensions/rmux.ts](../extensions/rmux.ts)，其他工具可独立实现下面的协议，无需 Pi 或 TypeScript。

## 一条记录

ASCII 文本 `v1:key=value:key=value…`，最多 2048 字符。字段不重复，文本值用标准 Base64 编码 UTF-8，不换行。不要包含控制符、双向文本控制符或行分隔符。示例：

```text
v1:app=Demo:state=working:ts=1800000015000:start=1800000000000:title=QnVpbGQgQVBL:provider=openai-codex:model=Z3B0LTUuNA==
v1:app=Demo:state=blocked:ts=1800000016000:start=1800000000000:id=q-1:title=QnVpbGQgQVBL:msg=Q29udGludWU/
v1:app=Demo:state=done:ts=1800000025000:start=1800000000000:end=1800000025000:id=r-1:title=QnVpbGQgQVBL
```

| 字段 | 含义 |
| --- | --- |
| `app` | 工具名，1–16 个 ASCII 字符。以字母或数字开头，后续允许字母、数字、`_`、`.`、`-`。直接用于显示。 |
| `state` | `idle` 空闲、`working` 运行、`blocked` 等待用户交互、`done` 正常完成、`error` 失败、`interrupted` 中断。 |
| `ts` | 发出本次快照时的远端 Unix 时间，**毫秒**。状态变化立即发，其他时候每 15 秒更新一次，包括空闲及已结束状态。 |
| `start` | 除 `idle` 外必填。原始任务开始时间（毫秒），跨重试、问答、恢复保持不变。独立的用户交互可用弹出时间。 |
| `end` | 仅 `done`、`error`、`interrupted` 必填，满足 `0 < start ≤ end ≤ ts`。最终结果用时固定为 `end - start`。 |
| `id` | `blocked` 和三种最终结果必填。用 UUID 等生成**每个事件**唯一的标识，1–64 个字母、数字、`_` 或 `-`。同一问题的心跳复用 ID，再次提问、最终结果各用新 ID。 |
| `title`、`msg` | 可选。分别是任务标题、当前工具名或交互提示，Base64 编码。手机最多显示 160 / 200 个 UTF-16 单元。建议只传简短摘要，不传完整对话、工具参数或密钥。 |
| `ctx` | 可选，0–100 的上下文使用百分比，不是执行进度。 |
| `provider` | 可选，与 `model` 一起使用。模型服务商 ID，1–64 个 ASCII 字符，以字母或数字开头，后续允许字母、数字、`_`、`.`、`-`。不使用账号、URL 或 API Key。 |
| `model` | 可选，标准 Base64 编码的模型 ID。解码后 1–128 个 ASCII 字符，以字母或数字开头，后续允许字母、数字、`_`、`.`、`+`、`@`、`:`、`/`、`-`；不允许 `://`。上例为 `gpt-5.4`。 |

Rmux 1.7.0 起根据当前终端或 tmux 活动窗格的 `provider` 匹配手机已配置的 Magpie 额度来源。`app` 仍然表示 Harness，不能用模型名称代替服务商。建议在启动、切换模型、请求实际改用另一服务商时立即上报，并在后续快照及心跳中保留两个字段。例如 `openai-codex`、`kimi-coding`、`anthropic`、`github-copilot`、`openrouter`。未知服务商仅显示名称，不作为请求地址。旧插件可省略这两个字段，旧版客户端会忽略它们。

插件不查询额度，不传输输入/输出 Token 明细或账号凭据。手机显示的是匹配服务商的订阅窗口或余额，不是本次对话的消耗。多账号时优先显示最近观察到额度变化的账号，这只是推断。关闭 Magpie 的「终端实时额度」或选择「仅手动」可停止终端自动查询。

## 发送方式（二选一）

- **裸终端**：写入 `ESC ] 7502;rmux;` + 一条记录 + `ESC \`，也接受 BEL 结尾。退出时把记录换成 `v1:clear`。接收端不修改送往 Ghostty 的字节。不要写入非交互式命令的 stdout。
- **tmux**：只设置当前窗格的用户选项 `@rmux_v1`，无需 `allow-passthrough`。在同一 socket 中使用 `tmux set-option -p -t "$TMUX_PANE" @rmux_v1 "$record"`，退出时 `tmux set-option -pu -t "$TMUX_PANE" @rmux_v1`。敏感内容不要放进进程参数；Pi 示例通过 `tmux source-file -` 的标准输入传输，仅拼接已校验的窗格 ID、固定指令、协议标记和 Base64 值。不要把未转义的报告文本插入 shell 或 tmux 命令。
- tmux 可在当前记录后用 `;` 追加最近最多 3 个已结束事件，旧的在前，总长度不超过 8192 字符。保持原 `id/start/end`，更新 `ts`。用于合并轮询间的短任务，不重放已回答的问答。首个成功列表中的旧结果仅用于显示，仍待处理的问答可以提醒。

时间以远端为准：裸 SSH 按收到的 `ts - start` 计时，tmux 以同次 SSH 查询的远端时钟校正。手机在快照间更新秒数。超过 45 秒没有心跳视为报告失效，不解释为任务失败或中断。连接断开、应用退出或远端进程被强杀都可能导致事件未送达。

## 临时验证

保存以下片段为 Python 文件，在 Rmux **裸 SSH** 中运行，观察 `Demo` 的标题、时钟、问答和结果（示例未加心跳，请在 45 秒内回答）。它不读终端内容、不调用 Pi，也不操作 tmux。

```python
import base64, time, uuid

def ms(): return time.time_ns() // 1_000_000
start = ms()
title = base64.b64encode('构建 APK'.encode()).decode()

def send(state, extra=''):
    record = f'v1:app=Demo:state={state}:ts={ms()}:start={start}:title={title}{extra}'
    print(f'\033]7502;rmux;{record}\033\\', end='', flush=True)

send('working')
time.sleep(3)
send('blocked', f':id={uuid.uuid4()}:msg=Q29udGludWU/')
input('Continue? ')
send('done', f':id={uuid.uuid4()}:end={ms()}')
time.sleep(5)
print('\033]7502;rmux;v1:clear\033\\', end='', flush=True)
```

这些是来自远端程序的自述，不是身份认证或安全审批。Rmux 不在通知中执行回答；点按只返回现有设备和窗格。通知默认关闭，系统通知按连接去重、限量，锁屏设置为隐藏。Base64 **不是加密**，同一 tmux 服务器的其他客户端也可能读取窗格选项。
