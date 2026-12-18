# pi-rmux

让 Android 上的 Rmux 在 SSH 终端和 tmux 会话旁显示 Pi 的任务标题、已运行时间、当前工具、交互提示和上下文用量。等待操作、完成、失败或中断时，Rmux 可以发出系统通知。

## 一条命令安装

在**运行 Pi 的机器**上，以平时使用 Pi 的用户执行（Pi 1.10+、Git）：

```sh
pi install git:github.com/wzl-prolliance/pi-rmux
```

新启动的 Pi 会自动加载插件。已打开的 Pi 会话中执行 `/reload` 即可，无需重建 tmux 会话。如果之前手动复制过 `~/.pi/agent/extensions/rmux.ts`，先把旧副本移出扩展目录，避免重复加载。

在 Rmux 1.3.0+ 中连接该机器，点击会话旁的任务标记，来源显示「Pi · 插件报告」即已生效。需要提醒时，在 Rmux 设置中打开「任务通知」并允许系统通知。tmux 列表约每 5 秒刷新一次。

## 在终端查看剩余额度

从插件 **1.1.0** 和 **Rmux 1.7.0** 开始，在手机的 Magpie 页面配置好用量来源后，终端标题栏会显示当前模型和对应服务商的剩余额度。Pi 启动、切换模型和请求实际切换服务商时，插件通过原有连接上报 `provider` 与 `model` 标识，无需修改模型或网关配置。手机只跟随当前 SSH 终端或 tmux 活动窗格。

多个账号共用一个服务商时，手机优先显示最近观察到额度发生变化的账号，不保证就是 Pi 的登录账号。插件本身不查询额度，不上报账号、凭据或每次请求的输入/输出 Token 明细。`RMUX_PRIVATE=1` 隐藏标题和问答文本，但仍上报模型标识。旧版 Rmux 只显示任务状态。

## 管理

```sh
# 查看已安装的包
pi list

# 仅更新这个插件
pi update git:github.com/wzl-prolliance/pi-rmux

# 卸载
pi remove git:github.com/wzl-prolliance/pi-rmux
```

更新或卸载后，已有会话执行 `/reload`。如果需要固定版本，可在安装命令的仓库名后加 `@v1.1.0`；固定标签不会自动跟随主分支更新。

## 上报内容与隐私

- 插件只在交互式 TUI 下上报，不影响 `pi -p`、JSON 或 RPC 输出。使用 Pi 的 `agent_settled` 事件判断最终结果，不会把一次自动重试误报为任务结束。
- 默认以交互请求的首行作为标题（最多 96 个 Unicode 字符），没有时尝试会话名。报告还可包含工具名和待回答的问题。用 `RMUX_PRIVATE=1 pi` 启动可隐藏标题和问答文本。
- 裸 SSH 通过 OSC 发送；tmux 使用当前窗格的 `@rmux_v1` 选项，无需改配置或开启透传。能访问同一 tmux 服务器的客户端也可能读到这些信息。详情见 [Rmux 任务协议 v1](docs/task-protocol.md)。
- 插件本身不联网，不上传对话到 GitHub，也不需要 API 密钥或常驻服务。手机通知依赖已有 SSH 连接；断网或进程被强杀时不能保证送达。

## 源码与验证

Pi 直接从标准的 [`extensions/rmux.ts`](extensions/rmux.ts) 加载插件，无第三方运行时依赖。开发测试使用 Node.js 22.18+：

```sh
node --test tests/rmux-extension.test.mjs
```
