---
name: OSS Browser
description: A modern, cross-platform desktop client for Alibaba Cloud OSS with floating spatial craft
colors:
  primary: "#1668e3"
  primary-dark: "#4d94ff"
  danger: "#d93840"
  danger-dark: "#f87171"
  text-light: "#121926"
  text-dark: "#edf2f8"
  muted-light: "#607086"
  muted-dark: "#8b9bb3"
  border-light: "#e2e8f0"
  border-dark: "#253042"
  canvas-light: "#edf0f5"
  canvas-dark: "#0c1017"
  surface-light: "#ffffff"
  surface-dark: "#131a25"
typography:
  display:
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif"
    fontSize: "15px"
    fontWeight: 650
  body:
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif"
    fontSize: "13px"
    fontWeight: 450
  label:
    fontFamily: "'SF Mono', 'JetBrains Mono', 'Cascadia Code', ui-monospace, 'SFMono-Regular', Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
rounded:
  sm: "6px"
  md: "8px"
  lg: "10px"
  sheet: "12px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "14px"
  lg: "20px"
components:
  button-default:
    backgroundColor: "#ffffff"
    textColor: "#1f2b3d"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "34px"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "34px"
---

# Design System: OSS Browser

## 1. Overview

**Creative North Star: "Precision Floating Vault"**

OSS Browser 面向开发与运维人员，在 macOS 与 Windows 上提供统一、克制且具备现代桌面空间感的对象存储管理体验。界面以低饱和度的中性窗体画布（Window Canvas）承载内嵌悬浮主工作区（Floating Workspace Sheet），并将传输面板、上下文菜单、存储统计、弹窗和提示统一为通透的磨砂悬浮层（Floating Frosted Panels），让空间层级自然清晰，工具本身安静退居数据与操作之后。

**Key Characteristics:**
- **悬浮空间层级 (Floating Spatial Layering)**：窗体框架与工作区通过柔和的色调差与悬浮圆角区隔；浮层面板使用磨砂透底、细微顶部高光与柔和双层阴影建立明确景深。
- **跨平台原生感 (macOS + Windows Native Craft)**：标题栏自适应浅色/深色主题，macOS 贴合原生交通灯留白，Windows 配备精准的 Fluent 窗口控制与无边框外框描边，字体栈原生适配两套系统。
- **克制高效 (Restrained Operate Mode)**：主蓝色仅用于核心操作、选中与聚焦状态；数据与路径采用等宽或等宽数字（`tabular-nums`）提升扫视效率。

## 2. Colors

通过 `data-theme` 与 `color-scheme` 协同驱动完整的浅色与深色语义 Token：

### Primary
- **Precision Cobalt**（浅色 `#1668e3` / 深色 `#4d94ff`）：主按钮、选中状态、聚焦环与传输进度强调色，单屏占比严格控制。

### Neutral & Spatial Surfaces
- **Canvas**（浅色 `#edf0f5` / 深色 `#0c1017`）：顶栏与窗口外框底层画布。
- **Surface**（浅色 `#ffffff` / 深色 `#131a25`）：主工作区悬浮面板、卡片与表单表面。
- **Surface Subtle**（浅色 `#f5f7fa` / 深色 `#182130`）：地址栏底槽、分段控件底槽、表头与信息区块。
- **Floating Surface**（浅色 `rgba(255, 255, 255, 0.9)` / 深色 `rgba(21, 29, 42, 0.88)` + `backdrop-filter: blur(20px) saturate(160%)`）：传输悬浮面板、弹出菜单、存储统计浮窗与提示条。
- **Ink**（主文本 `#121926` / `#edf2f8`，次要文本 `#425268` / `#b4c2d5`，弱化文本 `#607086` / `#8b9bb3`）：全量满足 WCAG AA 对比度。

### Named Rules
- **The One Accent Rule**：主蓝色在单视图占比不超过 10%，仅服务于核心操作、焦点和选中反馈。
- **Declare Elevation Once**：静止平面容器使用柔和色调差与 1px 细边框；仅在悬浮面板、弹窗、浮层菜单和悬停交互时启用多层次阴影。

## 3. Typography

- **UI Sans**：`'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif`
- **Technical Mono**：`'SF Mono', 'JetBrains Mono', 'Cascadia Code', ui-monospace, 'SFMono-Regular', Consolas, monospace`，仅用于 OSS 路径、Bucket 标识、AccessKey ID、HTTP 头及分辨率等技术文本。
- **Tabular Numerals**：所有文件大小、对象数量、百分比、配额与时间戳统一开启 `font-variant-numeric: tabular-nums`。

## 4. Elevation

- **Floating Workspace Sheet**：浅色 `0 1px 2px rgba(15, 23, 42, 0.04), 0 6px 20px rgba(15, 23, 42, 0.04)`；深色 `0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 8px 28px rgba(0, 0, 0, 0.36)`。
- **Floating Popover / Menu / Transfer Panel**：浅色 `0 12px 32px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(15, 23, 42, 0.06)`；深色 `0 16px 42px rgba(0, 0, 0, 0.52), 0 2px 8px rgba(0, 0, 0, 0.28)`。
- **Modal Sheet**：带 `backdrop-filter: blur(6px)` 遮罩与深景阴影。

## 5. Components & Interaction

- **Buttons**：统一使用 `div`-based `AppButton` 封装，支持键盘激活、聚焦环（`:focus-visible`）和按压微缩（`scale(0.975)`）。
- **Inputs**：边框与底色位于外层容器（`.input-wrap`、`.select-wrap`、`.search-wrap`、`.address-wrap`、`.textarea-wrap`），内层原生控件透明无框；聚焦时平滑切换为清晰蓝色聚焦环。
- **Floating Panels**：传输面板、上下文菜单、工具栏下拉与存储统计浮窗统一采用磨砂背景、圆角与平滑弹性入场，支持 `prefers-reduced-motion`。
- **Large Modals**：收藏夹、已保存账号和设置统一使用相同的大弹窗尺寸（`820×640` 响应上限）。

## 6. Do's and Don'ts

### Do:
- **Do** 通过 `ProfileStore` 和系统密钥环安全保存凭证，前端仅做脱敏展示。
- **Do** 保持文件区全屏无常驻侧边栏，保留顶部路径输入与完整导航动作。
- **Do** 所有纯图标按钮提供 Tooltip，所有菜单项配备统一尺寸图标。

### Don't:
- **Don't** 使用渐变文字、彩色单侧装饰边条或装饰性大图/发光特效。
- **Don't** 对卡片和输入控件滥用大圆角（主容器最大 `12px`）或嵌套多层边框。
- **Don't** 在非技术文案中滥用等宽字体或全大写标签。
