# Antigravity Quota Rings（模型用量双环）

为 **Google Antigravity 桌面客户端（Desktop App）** 打造的极简模型用量双环插件，停靠在左侧栏 **`⚙ 设置`** 正上方，无需点开多层设置即可一眼查看额度与重置时间。

A lightweight, native **Google Antigravity Desktop** plugin (`plugin.json` + `sidecars/`) that renders ChatGPT/Codex-style dual-arc quota rings directly above **Settings** in the left sidebar — zero `app.asar` patching, live enable/disable switching, and 100% local data via official `agy usage --json`.

---

## 核心特性 / Features

- **双池双弧设计（Dual Pools & Dual Arcs）**：
  - **左环（Gemini 主池）**：上方 ~1/4 圆弧代表 **5 小时限额**，下方 ~3/4 圆弧代表 **每周限额**；固定坐标系四色渐变（蓝 → 紫 → 粉 → 绿），随消耗固定缩减，已消耗部分保留同色低透明度轨道，中心为官方 Gemini 星标。
  - **右环（第三方池 / Claude）**：同款双弧结构，采用 Claude 品牌暖橙色（`#D97757`），中心为官方 Claude 星芒 Logo。
- **三段式极简交互**：
  1. **悬停圆环**：弹出黑底白字圆角胶囊，显示 5 小时限额与每周限额剩余百分比。
  2. **点击圆环**：展开自适应浅/深色主题的圆角详情卡片，支持一键「刷新用量」。
  3. **卡片内悬停限额行**：高亮当前行并在右侧弹出纯中文重置倒计时胶囊（如 `将在 6 天 23 小时后重置`）。
- **100% 本地安全**：直接调用官方 `agy usage --json` 获取配额，不上传任何凭证、不依赖第三方登录、不修改 `app.asar`。
- **一键开关 / 更新免重装**：通过 Antigravity 原生插件系统管理，停用即干净卸载 DOM，客户端升级不失效。

---

## 安装方法 / Installation

### 方式一：通过 Antigravity CLI 安装（推荐）

```powershell
git clone https://github.com/<your-username>/antigravity-quota-rings.git
agy plugin validate --strict .\antigravity-quota-rings
agy plugin install .\antigravity-quota-rings
agy plugin enable antigravity-quota-rings
```

### 方式二：手动安装 / Manual Install

1. 下载本仓库（或从 Releases 下载 `.zip` 压缩包并解压）。
2. 将目录放置到 Antigravity 插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\antigravity-quota-rings`
   - **macOS / Linux**：`~/.gemini/config/plugins/antigravity-quota-rings`
3. 在 Antigravity 客户端的 **插件（Plugins）** 页面中开启 **模型用量双环 / Quota Rings** 即可生效。

---

## 运行前提 / Prerequisites

- **Node.js 22+**（内置 `fetch` 与 `WebSocket`，零第三方 npm 依赖）。
- 已安装 **Google Antigravity Desktop** 与 `agy` CLI（默认位于 `~/.gemini/bin/agy` 或 `%USERPROFILE%\.gemini\bin\agy.exe`，也可通过环境变量 `AGY_BIN` 指定）。
- 客户端需启用本机回环调试端口（`--remote-debugging-port=0 --remote-debugging-address=127.0.0.1`，若已安装 `antigravity-localization` 等同类插件则已自动开启）。

---

## 目录结构 / Project Structure

```text
antigravity-quota-rings/
├── plugin.json                        # Antigravity 插件清单
├── package.json                       # 项目元信息与校验脚本
├── LICENSE                            # MIT 开源协议
├── README.md                          # 说明文档
├── assets/
│   └── logo.svg                       # 插件图标
└── sidecars/
    └── quota-rings/
        ├── sidecar.json               # Sidecar 进程声明
        ├── main.mjs                   # 本机回环 CDP 连接与 agy usage 轮询
        └── widget-runtime.js          # 双弧 SVG、悬停胶囊与详情弹窗前端运行时
```

---

## 本地校验 / Validation

```powershell
node --check sidecars/quota-rings/main.mjs
node --check sidecars/quota-rings/widget-runtime.js
agy plugin validate --strict .
```

---

## License

[MIT](./LICENSE)
