# Antigravity 系统提示兼容修复

独立的 DSH Host 扩展，为 `dsh-plugin-subscriptions` 的 Google Antigravity 生成请求实现 [PR #225](https://github.com/V1ki/dsh-plugin-subscriptions/pull/225) 的四条精确文案替换。与订阅插件一同安装，不替换其登录、模型目录、代理或重试逻辑。

## 使用

1. 先安装并启用 `dsh-plugin-subscriptions`，再在 DSH 的 **插件 → 添加插件**（**Plugins → Add plugin**）中选择本目录并启用。若已链接安装旧版，可停用后重新启用；若仍运行旧代码或 DSH 提示需要重启，请重启 DSH。
2. 通过订阅插件登录 Google Antigravity，在会话中选用其模型。本扩展无需配置。停用后，后续请求恢复订阅插件的原始行为。

## 修改范围

只为 Antigravity 适配器传给请求序列化器的 `systemInstruction` 处理四条固定句子。显式 `system` 优先（空字符串仍表示不发系统指令）；否则使用系统角色消息的文本。其他系统文本、运行时上下文、用户和工具消息、Session 历史均不改。普通流式、账号/池成员和适配器自身的非流式生成共享该边界；若手工传入的系统消息含图片且未提供显式 `system`，则保留原样。

这是针对 DSH `0.2.2-rc.5` 与 `dsh-plugin-subscriptions` `0.9.14` 的实验性兼容层，使用适配器私有结构，升级后需要复测；结构不匹配时不接管请求。如果订阅插件已合入等价修复，应禁用本扩展。该扩展不改变配额或重试策略，也不会修复真正的限流。

## 验证

`npm test` 运行本地测试。将 `DSH_INSTALL_DIR` 指向运行时 CLI 包目录、`DSH_TEST_SUBSCRIPTIONS_DIR` 指向已构建的订阅插件目录后，可使用该运行时执行同一测试套件。离线集成测试以假账号和假响应捕获真实适配器的流式与非流式请求，不使用 Google 账号或实际网络。
