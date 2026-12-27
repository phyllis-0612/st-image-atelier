# 安装、升级与卸载

## 推荐：酒馆内一键安装

要求 SillyTavern 1.14.x–1.18.x。

1. 打开 SillyTavern 扩展管理。
2. 选择“安装扩展”。
3. 粘贴：

   ```text
   https://github.com/phyllis-0612/st-image-atelier
   ```

4. 安装后刷新页面或重启酒馆。
5. 打开「✦ 画笺」，确认状态为「免服务端模式已就绪」。

该方式只安装标准 UI Extension，不修改 `config.yaml`，也不要求 `enableServerPlugins`。

## 升级

在 SillyTavern 的已安装扩展列表中使用更新按钮，然后刷新页面。

从 1.0.0 升级到 1.1.0 后默认切换为免服务端模式。旧 Server Plugin 数据不会被删除；由于免服务端模式不会读取服务端 secrets，需要在设置中重新填写一次 API Key。

从 1.1.0 升级到 1.2.0 时，原来的单组 URL、Key、模型与缓存会自动迁移为第一个 API 预设，无需重新填写。之后每个新增预设会独立保存自己的 Key。

从 1.2.0 升级到 1.3.0 不需要重新配置。旧尺寸中若含乘号 `×`，保存或生图时会自动转换成 API 要求的英文小写 `x`。

升级到 1.5.0 时会自动补齐主题与画廊保留设置，默认跟随酒馆主题且自动清理保持关闭，不会在升级时删除现有图片。只有用户主动启用并确认规则后才开始清理。

升级到 1.6.0 时会自动补齐临时提示词重绘、智能重试、收藏和提示词快照字段。两个新开关默认关闭，旧画廊记录默认未收藏；无需清空扩展设置或历史图片。

升级到 1.6.2 或更高版本时，首次加载会先把旧 `extension_settings.stImageAtelier.gallery` 中的可用记录写入当前用户的 `st-image-atelier-gallery.json`，写入成功后再移除旧画廊与删除墓碑。提示词三份重复字段会合并为一份；已有图片与收藏不受影响。

## 免服务端模式说明

- 生成：浏览器直接调用 OpenAI Images 兼容端点。
- 存图：使用 SillyTavern 自带的 `/api/images/upload`。
- 删除：使用 SillyTavern 自带的 `/api/images/delete`。
- 卡片状态：保存在 `message.extra.stImageAtelier`。
- 画廊索引：通过 SillyTavern `/api/files` 保存在当前用户的独立 `st-image-atelier-gallery.json` 中。
- API Key：保存在当前 SillyTavern 账户的前端账户存储中。

中转站必须支持 CORS。Base URL 是 HTTPS 时无需额外设置；HTTP 默认禁止，只应在可信本地网络中手动开启。

## Latent 取图助手

新图默认直接接收图片包，不需要助手。若要找回被浏览器拦住的旧图，或使用原生排队和酒馆代取，请在运行酒馆的设备上安装这个独立小插件。它不需要画笺增强模式，也不会覆盖已装的增强插件。

1. 更新画笺至 1.7.8 或以上。将仓库的 [atelier-latent.mjs](../downloads/atelier-latent.mjs) 放入酒馆根目录的 `plugins` 文件夹。Termux 用默认目录安装酒馆、用酒馆更新画笺后，也可以直接复制已更新的文件：

   ```bash
   cd ~/SillyTavern_new
   mkdir -p plugins
   find data public/scripts/extensions/third-party -type f -path '*/st-image-atelier/downloads/atelier-latent.mjs' -print
   ```

   如果找到多个文件，请选当前使用的扩展目录。把下面的示例路径改成上一步找到的路径：

   ```bash
   cp "data/default-user/extensions/st-image-atelier/downloads/atelier-latent.mjs" plugins/
   ```

2. 确认酒馆根目录的 `config.yaml` 中已有 `enableServerPlugins: true`，重启酒馆并刷新网页。
3. 在「画笺 → 接口 → MOSS」选中原来的 Latent 预设，在「MOSS-Image 参数」开启「酒馆代取」，保存预设。**取图时会把该预设的 Latent Key 交给当前酒馆服务器**，只在自己信任的酒馆开启。助手只向 latent.moe 请求指定作品，不在磁盘保存 Key。
4. 点原卡片的「重新取图」。若只显示「重试」，不要用它找回图片，它会重新生成。可在卡片显示设置开启找回功能，用「更多 → 找回 Latent 图片」指定原作品链接。

关闭「酒馆代取」并保存后，新请求恢复直收图片包。要卸载助手，删除 `plugins/atelier-latent.mjs` 并重启酒馆。

## 可选：Server Plugin 增强模式

只有以下情况需要：

- 中转站不支持 CORS；
- 不允许 Key 进入浏览器运行时；
- 需要服务端进程锁、原子 JSON 元数据和更强的跨标签页幂等。

### 下载服务端插件包（无需 Git）

先确认酒馆里的画笺扩展已更新到 **1.6.18 或以上**。下载 [Server Plugin 1.3.11](https://github.com/phyllis-0612/st-image-atelier/raw/refs/heads/main/downloads/atelier-server-1.3.11.tar.gz)，把安装包放到运行 SillyTavern 的设备上。退出正在运行的 SillyTavern 后，在它的安装目录执行：

```bash
mkdir -p plugins &&
tar -xzf "/实际下载路径/atelier-server-1.3.11.tar.gz" -C plugins &&
node -p "require('./plugins/st-image-atelier/package.json').version"
```

输出 `1.3.11` 后，在 SillyTavern 的 `config.yaml` 里确认 `enableServerPlugins: true`，然后重新启动。终端出现 `[画笺] Server Plugin 已加载` 后，刷新网页，在画笺「设置 → 高级设置 → 运行模式」选择「Server Plugin 增强模式」，保存后重新填写服务端 API 预设。

Termux 可先执行 `termux-setup-storage` 并允许文件访问，然后使用 `"$HOME/storage/downloads/atelier-server-1.3.11.tar.gz"` 作为安装包路径。如果酒馆在 VPS 或 Docker 上，需要把插件装到那台主机或容器挂载的 `plugins` 目录；只在手机浏览器里下载不会启用服务器上的插件。

### 用仓库脚本安装

在 SillyTavern 主机上运行：

```bash
node scripts/install.mjs \
  --st /path/to/SillyTavern \
  --with-server-plugin \
  --enable-server-plugins
```

脚本会先备份 `config.yaml`，再安装 UI 与可选 Server Plugin。重启后在设置中把运行模式改为「Server Plugin 增强模式」。

验证增强模式：

```bash
node scripts/verify-install.mjs \
  --st /path/to/SillyTavern \
  --with-server-plugin
```

## 本地脚本的普通安装

如果不能使用酒馆安装界面，也可只安装普通扩展：

```bash
node scripts/install.mjs --st /path/to/SillyTavern
```

此命令不会安装 Server Plugin。

## 卸载

推荐直接在 SillyTavern 的扩展管理中删除扩展。图片位于当前用户图片目录的 `st-image-atelier` 子目录；扩展删除不会自动删除历史图片。

源码仓库也提供主机端卸载脚本：

```bash
node scripts/uninstall.mjs --st /path/to/SillyTavern
```

它会移除 UI 和可能存在的可选 Server Plugin，但默认保留用户图片与旧版服务端数据。
