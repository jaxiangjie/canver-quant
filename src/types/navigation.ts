/**
 * 顶部导航的可达页面（2026-12-07 收口）。
 *
 * 背景：旧版有 8 个并列导航项，在 1280px 下已经溢出（品牌 380 + 导航 ~1070 + 右侧控件 ~580
 * ≈ 2090px），且 6 个面板几乎没被用过。现收敛为 4 个主导航 + 2 个图标入口：
 *   主导航  sizer（定仓与调仓）/ analytics（标的深度）/ backtest（历史回测）/ portfolio（自选组合）
 *   图标入口 adapter（数据接口与纪律）/ docs（系统文档）
 *
 * adapter / docs 仍是合法 tab（面板按整页布局设计，塞进弹窗会挤），只是不出现在主导航里，
 * 由 Header 右侧图标进入。这样新增面板不用改布局，也不用把 669 行的运维面板压进弹窗。
 */
export type TabId = 'sizer' | 'analytics' | 'backtest' | 'portfolio' | 'adapter' | 'docs';

/**
 * 「定仓与调仓」页内的两个视图。用分段控件（不是 tab 条）切换，避免出现第三层导航。
 * plan = 定仓表（默认，用户熟悉的那一屏）；exec = 调仓执行单。
 */
export type SizerView = 'plan' | 'exec';

/** 数据健康度，供 Header 的齿轮入口显示红/黄/绿点。 */
export type DataHealth = 'ok' | 'warn' | 'bad';
