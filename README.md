# 轻羽嗅探 (v1.2.9) — 网页媒体识别、3D/动效预览与全能百宝箱

一款基于 **Manifest V3**（纯原生零构建、零外链 CDN、严格 CSP 合规）的浏览器扩展，采用 **Apple Pro Titanium 曜石钛金暗色 / 陶瓷珍珠浅色** 双主题毛玻璃界面，支持 **极速弹窗（Popup）+ 常驻侧边栏（Side Panel）+ 网页悬浮微胶囊** 三种顺手交互形态。

---

## 核心能力（v1.2.9）

### 1. 全维度网页媒体 + 3D/动效资产识别与灯箱交互预览
采用 **网络响应头嗅探 + 主世界运行时 Hook + DOM/Shadow DOM 深度扫描** 三层联合引擎：
- **常规格式**：`MP4` / `WEBM` / `MOV` / `OGV` / `JPG` / `PNG` / `GIF` / `WEBP` / `BMP` / `ICO`
- **特殊 / 小众 / CDN 伪装格式**：
  - 图片：`AVIF`、`HEIC` / `HEIF`、`JXL` (JPEG XL)、`APNG`、`AWEBP`、`TIFF`、`SVG`（含内联矢量）、`PSD`、`DDS`、`TGA`、`EXR`、`QOI`、`JP2`、`JXR`、`RAW/DNG`
  - CDN 无后缀与参数伪装：自动识别 `?wx_fmt=webp`、`~tplv-xxx.awebp`、`!webp`、`@1080w.avif`、`?x-oss-process=image/format,avif` 及完全无扩展名但响应头为 `image/*` 或 `video/*` 的流，自动还原正确扩展名
  - 视频与流媒体：`M3U8` (HLS)、`MPD` (DASH)、`FLV` / `F4V`、`MKV`、`AVI`、`TS`、`M4S`、`3GP`、MSE (`MediaSource`) 与 `blob:` 容器
  - 隐藏来源：懒加载高清原图（`srcset` / `data-original` / `data-src`）、CSS 背景图与伪元素图、开放 Shadow DOM、内联 `<svg>`、防盗 `<canvas>` 画布、跨域 `iframe`
- **3D 模型与前端动效资产（v1.2.0 新增）**：
  - 支持识别 `GLB`、`GLTF`、`USDZ`、`OBJ`、`FBX`、`STL`、`PLY`、`SPLAT` 与 `Lottie JSON`、`.lottie`、`SVGA`、`PAG`（并严格排斥普通非 Lottie API `.json` 接口不误报）
  - **纯原生零外链灯箱交互预览**：内置 Canvas 3D 轨道查看器（360° 拖拽旋转 / 滚轮缩放 / 线框着色切换）、Lottie 实时播放器（播放暂停 / 进度条 / FPS 信息）、SVGA 原生 `DecompressionStream` 解压与内嵌 PNG 提取，以及 PAG/其他 3D 资产元数据检视卡
- **实用增强**：
  - **奇葩格式一键转 PNG / JPG**：解决 WebP / AVIF / AWEBP / SVG / Canvas / Blob 在本地软件不好打开的痛点
  - **HLS (`.m3u8`) 解析与合并下载**：支持多清晰度主列表选择、AES-128-CBC 浏览器端自动解密合并导出，并可一键复制 `ffmpeg` 下载命令

### 2. 智能下载目录与命名模板（v1.2.0 新增）
- 默认按 `轻羽嗅探/{域名}/{页面标题}/{序号}_{宽}x{高}.{ext}` 自动创建子目录并规范命名（可在右上角 **设置** 中开关、任选 4 套精选预设、点击插入中英文占位符并实时预览最终路径）
- 宽高未知（`0x0`）时智能折叠避免难看文件名；内置 Windows 非法字符、保留设备名（`CON`/`NUL`/`PRN` 等）与路径穿越严格清洗及下载回退兜底

### 3. 标签页纯数字内录 & 600% 独立音量放大器 / 3 段 EQ（v1.2.0 新增）
- 基于 MV3 **Offscreen Document + `tabCapture`** 实现：
  - **纯数字无损内录**：支持 **仅录音频（WebM/Opus）** 与 **音画同步录制（WebM VP9/VP8 + Opus）**，直接抓取标签页数字音轨，彻底隔绝环境麦克风杂音
  - **独立音量放大（0%–600%）与 3 段 EQ**：内置 `DynamicsCompressorNode` 软拐点防破音限幅保护，提供 5 套场景 EQ 预设（原声平衡 / 人声清晰网课 / 重低音增强 / 清晰高音 / 影院动态）及低/中/高频微调，全程保证原标签页持续出声绝不静音，并在恢复原声或关闭标签页时自动释放媒体轨与 `AudioContext`

### 4. 单标签 UA 伪装（v1.2.0 新增）
- 通过 `declarativeNetRequest` 会话规则（严格按 `tabIds` 单标签隔离，关闭标签自动清理）联动 `MAIN` 世界 `navigator` 同步覆写，互不干扰其他标签页
- 一键切换：**原生浏览器 / iPhone Safari / Android Chrome / 微信 iOS / 微信 Android / Googlebot**，可选切换后自动刷新页面立即生效

### 5. 外链中转自动直达 & 追踪参数净化（v1.2.0 新增）
- 自动跳过知乎、CSDN、简书、掘金、微博、B 站、QQ / 微信安全提示、豆瓣、Gitee、YouTube、Steam 等 **35+ 主流外链中转拦截页**（支持最多 4 层嵌套解包与防死循环，且严格仅放行 `http:`/`https:` 协议拦截 XSS）
- 剥离 190+ 追踪参数（`utm_*`、`spm*`、`vd_source`、`fbclid`、`gclid` 等）同时强保护登录鉴权与内容参数（`xsec_token`、`token`、`sign`、`v`、`bvid`、`id` 等）
- 支持 **百宝箱实时预览 + 一键复制当前页清爽链接**、**右键菜单复制页面/链接清爽地址**，以及可选的复制独立网址自动净化

### 6. 网页超级解除限制、免 F12 改字与全量 Cookie 百宝箱
- **网页解除限制**：独立可控解除禁止右键、禁止框选、禁止复制/快捷键，支持透明防盗遮罩穿透、剪贴板版权尾巴净化、强力 Prototype 防劫持、按站点记忆与全局自动解锁
- **网页文字魔术师（免 F12 改字）**：自由改字模式、元素精准拾取编辑/隐藏、全页查找替换与一键无损还原
- **Cookie 百宝箱（含 HttpOnly）**：查看当前站点全量 Cookie（高亮核心登录态与 HttpOnly 标识）、一键复制 Header 字符串 / JSON、单条编辑、批量导入与删除

---

## 3 步快速安装（Chrome / Edge / Brave）

1. 打开浏览器扩展管理页：
   - Chrome 地址栏输入 `chrome://extensions/`
   - Edge 地址栏输入 `edge://extensions/`
2. 打开右上角（或左侧）的 **「开发者模式」** 开关。
3. 点击 **「加载已解压的扩展程序」**（Edge 为「加载解压缩的扩展」），选择本仓库根目录（包含 `manifest.json` 的文件夹）。

> 提示：如果想用本地测试页 `demo\test_playground.html` 直接体验全部能力，安装完后在扩展详情页打开 **「允许访问文件网址」**，再双击打开 `demo\test_playground.html` 即可！

## 常用快捷键

- `Alt + Shift + U`：一键开启/关闭当前网页的解除限制
- `Alt + Shift + S`：一键打开常驻侧边栏（边刷网页边自动抓图抓视频）
