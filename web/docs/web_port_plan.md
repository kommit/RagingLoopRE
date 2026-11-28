# 《人狼村之谜》（Raging Loop）Web 版移植执行计划（TS 解析器与状态机优先）

> 本文档为**自包含执行蓝图**，汇总了已逆向验证的游戏底层结构、全量 58 条脚本指令清单、C# 原版核心类映射、状态机数据模型及分阶段里程碑，确保在任何**全新对话**中无需重新摸底即可直接开工。

---

## 1. 环境与关键路径基准

- **Web 工程根目录**：仓库内的 `web/`。本文的工程路径以该目录为基准。
- **前置资源分析文档**：`docs/resource_and_script_analysis.md`
- **正版 Steam 游戏源目录**：`/run/media/kommit/DATA/SteamLibrary/steamapps/common/レイジングループ/ragingloop_Data`
  - **C# 源码参考基准**：`Managed/Assembly-CSharp.dll`（Unity `2018.3.10f1` Mono，未混淆，354 KB；其中 `Plugins/plugin.dll` 经确认为废弃的 `DmmDrm` 空壳，**100% 游戏与脚本解析逻辑均在 `Assembly-CSharp.dll` 中**）
  - **内置脚本与索引包**：`globalgamemanagers`（`ResourceManager` 路径表）+ `resources.assets`（112 个 `TextAsset`、21,575 个 `AudioClip` 元数据、字体与 SpriteStudio Prefab）
  - **音频流包**：`resources.resource`（830.22 MiB，`FSB5` Ogg Vorbis，含 21,499 条语音 + 76 条 BGM/SE）
  - **外部明文图像/视频**：`StreamingAssets/`（角色立绘部件 `01`~`32`、背景 `background/`、弹窗 `popup/`、UI `ui/`、缩略图 `thumb/`、视频 `Movies/`）
- **版权与仓库原则**：`RagingLoopRev` 代码库**不提交任何提取出的原版资产**，提取产物统一输出到 `.gitignore` 忽略的 `assets_extracted/` 目录中。

---

## 2. 总体技术栈与仓库结构设计

采用 **Monorepo（pnpm workspace）** 将“纯逻辑内核（解析器 + 状态机）”与“前端渲染层”彻底解耦，前期 100% 聚焦在无浏览器依赖、可纯 Node/Vitest 高速测试的 `@ragingloop/core` 上：

```text
RagingLoopRev/web/
├── docs/
│   ├── resource_and_script_analysis.md   # 资源格式逆向报告
│   └── web_port_plan.md                  # 本移植计划
├── tools/                                # M0: 离线提取与反编译辅助脚本 (Python)
│   ├── decompile_csharp.sh               # 调用 ilspycmd 反编译 Assembly-CSharp.dll 供精确对照
│   ├── extract_assets.py                 # 从 resources.assets 提取全部 script/* 与 script_en/* 及音频索引
│   └── audit_scripts.py                  # 全量剧本静态语法扫描与脏数据报告
├── reference_csharp/                     # (.gitignore) 反编译出的原版 C# 源码，作为 1:1 行为真值参考
├── assets_extracted/                     # (.gitignore) 导出的明文剧本、JSON 配置、音频索引与软链接图像
├── packages/
│   ├── core/                             # M1~M3: 纯 TypeScript 解析器、指令虚拟机与状态机（零 DOM 依赖）
│   │   ├── src/
│   │   │   ├── parser/                   # 剧本 DSL、流程图 CSV/Pipe、resourcedef 等解析器
│   │   │   ├── state/                    # Global(CommonData) / Session(SlotData) 双层状态与存档序列化
│   │   │   ├── vm/                       # 脚本执行引擎、条件栈、跳转、预读器
│   │   │   ├── chart/                    # 剧情树拓扑构建、钥匙锁判定、节点跳转上下文恢复
│   │   │   └── index.ts
│   │   └── tests/                        # Vitest 单元测试 + 全量 1.5M 字剧本 Dry-Run 遍历测试
│   └── web/                              # M4~M5: Vite + React + TypeScript + PixiJS v8 + Web Audio + IndexedDB
└── pnpm-workspace.yaml
```

### 本地运行

从仓库根目录执行：

```sh
cd web
pnpm install --frozen-lockfile
pnpm dev
```

打开 Vite 输出的地址，默认是 `http://localhost:5173`。开发服务器从 `web/assets_extracted/` 读取游戏资源。如果还未提取资源，从 `web/` 运行 `GAME_DATA_DIR=/path/to/ragingloop_Data python3 tools/extract_assets.py`，其中 `GAME_DATA_DIR` 指向本地 Steam 安装的 `ragingloop_Data` 目录。

---

## 3. 原版 C# 核心类映射表（行为对齐基准）

在实现 TS 解析器与状态机时，所有边界逻辑（如偏移计算、Flag 位数、跳转清理规则）均以反编译 `Assembly-CSharp.dll` 中的以下类为准：

| 原版 C# 类名 | 关键字段 / 方法 | 对应 TS 模块职责 |
| :--- | :--- | :--- |
| **`Script`** | `Parce()`, `LoadFile()`, `Data`, `LabelList`, `LabelIndex`, `LabelTitle` | `ScenarioParser`：按行解析剧本，构建指令数组与 `#L(label) -> lineIndex` 映射表 |
| **`MainScene`** | `Program()`, `FindLine()`, `Jump()`, `Key()`, `SelectButton()`, `CheckSavable()`, `ImgBack()`, `ImgBust()`, `ImgFace()`, `ImgItem()`, `Cmp`, `CMP_P` | `ScenarioVM`：核心指令分发器、条件寄存器 `Cmp`、舞台槽位（`SLOT_SIZE` / `ITEM_SIZE`）更新逻辑 |
| **`Message`** / **`Ruby`** | `Mes()`, `CalculateRubysize()`, `horror`, `ruby`, `dot`, `fontColor` | `RichTextParser`：解析对白内联控制符（`%dot`、`%rbs...%rbe`、`%hos...%hoe`、`%co...`） |
| **`SaveData`** | `Common` (`CommonData`), `Slot` (`SlotData[]`), `Flag`, `ReadChapter`, `ReadLabel`, `GetFlag()`, `SetFlag()`, `HasRead()`, `IsSecretMode()` | `StateManager`：管理全局跨周目状态（`Global`）与单局存档槽状态（`Local`）、已读位图与暴露模式判定 |
| **`ChartSelectScene`** / **`ChartDetailScene`** / **`ChartNode`** | `loadCSVScript()`, `createChart()`, `LoadCurrentpoint()`, `SaveWhiteList` | `ChartEngine`：解析 `c00_01`~`c07_01` 剧情树、节点锁与可见性判定、跳章时的自动存档点/状态加载 |
| **`ViewController`** | `BG_PATH`, `BUST_PATH`, `SS_PATH`, `ITEM_PATH`, `BROW_PATH`, `EYE_PATH`, `MOUTH_PATH`, `COLOR_PATH` | `ResourceRegistry`：解析 `resourcedef` 与 `sounddef`，将数字 ID 映射为实际资源路径 |
| **`GameInitialize`** / **`StrList`** | `StartScript`, `StartLabel`, `SaiakuScript`, `AllUnlockScript`, `GameClearFlag`, `HorrorFlag`, `SecretScriptFlag` | `GameConstants`：初始入口脚本、特殊坏结局入口、通关/暴露模式系统 Flag 常量定义 |

---

## 4. 解析器详细规范（`@ragingloop/core/parser`）

### 4.1 演出剧本语法规范（Scenario DSL）

剧本位于 `script/scenario01_start` ~ `scenario08_bad`、`extra01` ~ `05`、`gameover`、`gameover_sp`、`chart_unlock`、`test`。

1. **行分类规则**：
   - 以 `#` 开头的行解析为**指令节点（Command Node）**；
   - `#MesSta(...)` 与 `#MesEnd()` 之间的非 `#` 开头行合并为**对白文本块（Dialogue Block）**，保留行间换行。
2. **已知原版/汉化补丁脏数据容错要求（实测共 4 处，解析器必须兼容！）**：
   - 扫描全部剧本共发现 4 行非标准拼接语法，**切勿使用严格的 `^#(\w+)\((.*)\)$` 死匹配报错**，需使用容错词法规则：
     1. `#MesName房石@s阳明)` —— 缺失左括号 `(`，需兼容 `#MesName([^()]+)\)`；
     2. `#MesEnd()。` —— 右括号后多余文本 `。`，提取 `#MesEnd()` 并忽略或记录行尾残余；
     3. `#WipeIn(0,10)しかし。` —— 右括号后紧跟正文或废案残留；
     4. `#MesSta()的` —— `#MesSta()` 同行尾部粘连了正文字符 `的`（需注意检查原版 `Script.Parce` 对同行尾随字符是丢弃还是归入正文）。

### 4.2 全量 58 条 `#` 指令清单（已按全剧本静态扫描穷举）

以下为全部剧本中出现的 **100% 指令全集（共 58 条）**、参数个数（Arity）及典型示例：

#### A. 标签、跳转与分支选择（11 条）
| 指令 | 参数个数 | 频次 | 示例 | 语义简述 |
| :--- | :---: | ---: | :--- | :--- |
| `#L` | 1 | 1046 | `#L(放弃唤醒记忆)` | 定义剧情锚点标签（用于跳转、流程图绑定、已读记录） |
| `#data` | 1 | 346 | `#data(-1d)` / `#data(none)` | 设置当前段落游戏内日期标识（写入 `SlotData.Date`） |
| `#Jump` | 1 | 147 | `#Jump(ループ演出)` | 当前剧本文件内无条件跳转到指定 `#L` 标签 |
| `#JumpF` | 2 | 90 | `#JumpF(scenario01_start,ふりだし直前)` | 跨剧本文件跳转到目标脚本的指定 `#L` 标签 |
| `#JumpC` | 2 | 245 | `#JumpC(0,１～４)` | 条件跳转（基于 `Cmp` 比较结果或指定值跳转到标签，需核对 `MainScene.Program`） |
| `#Ret` | 1 | 6 | `#Ret(2)` | 从子程序/特殊段落返回或返回指定场景状态 |
| `#Select` | 3~6 | 70 | `#Select(2,使用,取消)` | 普通分支选择：参数 1 为选项数 `N`，后续为 `N` 个选项文本（随后紧跟分支判断） |
| `#SelectLimited` | 5, 7, 11 | 27 | `#SelectLimited(2,…不管了,-1,唤醒记忆,f4)` | 带钥匙/Flag 锁的分支选择：参数 1 为选项数 `N`，后续为 `N` 组 `(选项文本, 解锁条件如 -1 或 f4)` |
| `#End` | 0 | 21 | `#End()` | 当前剧本执行结束（返回标题或触发结局流转） |
| `#Staff` | 0 | 3 | `#Staff()` | 切换到制作人员滚动名单（`EndingScene` / `credit`） |
| `#Save` | 0 | 4 | `#Save()` | 触发系统保存提示点 |

#### B. Flag 读写与条件判断（9 条）
| 指令 | 参数个数 | 频次 | 示例 | 语义简述 |
| :--- | :---: | ---: | :--- | :--- |
| `#FlagCON` | 1 | 185 | `#FlagCON(231)` | 将局部/周目 Flag（`C` Flag）置为 `1`（含钥匙获取、路线标记等） |
| `#FlagCOFF` | 1 | 63 | `#FlagCOFF(74)` | 将局部/周目 Flag（`C` Flag）置为 `0` |
| `#FlagSON` | 1 | 59 | `#FlagSON(12)` | 将全局系统 Flag（`S` Flag）置为 `1`（跨存档永久保留） |
| `#FlagSOFF` | 1 | 122 | `#FlagSOFF(11)` | 将全局系统 Flag（`S` Flag）置为 `0` |
| `#CmpC` | 1 | 1454 | `#CmpC(1027)` | 读取指定 `C` Flag 的值存入虚拟机的比较寄存器 `Cmp`（如 `1025`+ 常用于暴露模式判定） |
| `#CmpS` | 1 | 39 | `#CmpS(11)` | 读取指定 `S` Flag 的值存入比较寄存器 `Cmp` |
| `#CmpP` | 0 | 6 | `#CmpP()` | 读取平台标识 `CMP_P` 存入比较寄存器 `Cmp`（用于屏蔽调试菜单或平台差异文本） |
| `#If` / `#Else` / `#EndIf` | 2 / 0 / 0 | 1561 / 34 / 1564 | `#If(==,0)` ... `#Else()` ... `#EndIf()` | 将 `Cmp` 寄存器与右值按运算符（`==`, `!=`, `>=`, `<=` 等）比较，支持嵌套条件块跳过 |

#### C. 文本框与对白控制（6 条）
| 指令 | 参数个数 | 频次 | 示例 | 语义简述 |
| :--- | :---: | ---: | :--- | :--- |
| `#MesName` | 0, 1 | 39751 | `#MesName(房石@s阳明)` | 设置说话人名称（无参表示旁白；`@s` 替换为空格） |
| `#MesSta` | 0, 2 | 39752 | `#MesSta(00001_01,1)` | 开始对白块；2 参数时 `(voiceId, charaVoiceChannel)` 绑定播放 `voice/{voiceId}` |
| `#MesEnd` | 0 | 39751 | `#MesEnd()` | 结束对白块，挂起虚拟机等待玩家点击（或 Auto/Skip 推进），并写入 `BackLog` |
| `#MesWin` | 1 | 2234 | `#MesWin(1)` / `#MesWin(-1)` | 切换消息窗口样式（普通框 / 隐藏 / 暴露模式特殊框） |
| `#MesType` | 1 | 162 | `#MesType(1)` | 切换文本排版类型（常规左下对齐 / 全屏居中独白等） |
| `#MesColor` | 1 | 100 | `#MesColor(1)` | 设置整段对白基础文字颜色 |

#### D. 背景、立绘拼合与舞台动画（17 条）
| 指令 | 参数个数 | 频次 | 示例 | 语义简述 |
| :--- | :---: | ---: | :--- | :--- |
| `#BgColor` | 3 | 844 | `#BgColor(0,0,0)` | 设置底层纯色背景 RGB |
| `#ImgBack` | 1 | 2009 | `#ImgBack(20)` | 显示背景/事件 CG（查 `resourcedef` 的 `@@BACKGROUND`，同时触发画廊解锁判定） |
| `#ImgBackOff` | 0 | 845 | `#ImgBackOff()` | 关闭当前背景图（露出 `#BgColor`） |
| `#WipeOut` / `#WipeIn` | 2 / 2 | 3299 / 3208 | `#WipeOut(1,5)` / `#WipeIn(0,10)` | 转场遮罩淡出/淡入 `(wipeType, durationFrames)` |
| `#ImgBustAdv` | 7 | 11768 | `#ImgBustAdv(9,1,-113,446,0,0,0)` | 在指定图层槽位加载角色身体底图或弹窗图（查 `@@CHARACTER`），设置初始坐标与淡入参数 |
| `#ImgBustOffAdv` | 4 | 7633 | `#ImgBustOffAdv(9,0,0,0)` | 移除/淡出指定槽位的立绘 |
| `#ImgBustXY` | 5 | 692 | `#ImgBustXY(2,380,354,-20,0)` | 调整或平移指定槽位立绘坐标 |
| `#ImgScale` | 2 | 11728 | `#ImgScale(9,83)` | 设置指定槽位缩放百分比（如 `83` = 83%） |
| `#ImgAlpha` | 2 | 404 | `#ImgAlpha(7,5)` | 设置指定槽位透明度 |
| `#ImgFaceAdv` | 6 | 20725 | `#ImgFaceAdv(9,0,1,5,0,-1)` | 设置槽位角色的脸色（`@@COLOR`）、眉（`@@BROW`）、眼（`@@EYE`）、嘴（`@@MOUTH`）差分编号 |
| `#ImgItem` | 3 | 16508 | `#ImgItem(9,7,1)` | 在角色槽位的子挂点设置附加配件/眼泪/香烟/手势图层（查 `@@ITEM`） |
| `#ImgAnim` | 5 | 131 | `#ImgAnim(2,3,3,1,4)` | 执行角色槽位预设补间动画（跳跃、点头、颤抖等） |
| `#MoveTo` | 4 | 5 | `#MoveTo(7,10,320,144)` | 将指定槽位在给定帧数内平滑移动到目标坐标 |
| `#SpriteStudioOn` / `#SpriteStudioOff` | 2 / 1 | 496 / 499 | `#SpriteStudioOn(8,366)` | 在指定槽位播放/关闭 SpriteStudio 动效（`@@SPRITESTUDIO` 仅 18 个条目，主要为日期变更与拿钥匙动画） |
| `#Quake` / `#QuakeStart` / `#QuakeStop` | 1 / 1 / 0 | 31 / 17 / 15 | `#Quake(0)` | 单次画面震动 / 持续画面震动开启与停止 |

#### E. 音频、视频、等待与系统杂项（15 条 → 补齐总计 58 条）
- **音频**：`#Bgm(id)` (952)、`#BgmStop()` (264)、`#BgmOut()` (812，淡出)、`#BgmIn(frames)` (107，淡入)、`#Se(id)` (442，查 `sounddef`)、`#SoundEffect(type, param)` (21794，如 `Voice,-1` 混响/电话音滤镜)
- **视频与等待**：`#Movie(name)` (16，`OP` / `ED` / `LOOP`)、`#Wait(frames)` (397)
- **系统与外设**：`#Vib()` (114，手柄震动，Web 端可映射为轻微屏幕抖动或忽略)、`#Trophy(id)` (33，成就解锁)、`#Bonus(script, ...)` (29，解锁通关声优感言特典)、`#Analytics(...)` (32，遥测埋点，No-op 忽略即可)

### 4.3 对白内联富文本标记（Inline Tags）

在 `#MesSta` 与 `#MesEnd` 之间的正文中，需实现微型富文本 Token 解析器处理以下标记：
- `%dot<单字>`（出现 4,194 次）：为紧随其后的字符添加着重号（傍点）；
- `%rbs...%rbe`（出现 73 对）：Ruby 振假名注音块（需核对 `Message.Mes` 中正文与读音的分隔符，并支持 `CommonData.RubyMode` 开关）；
- `%hos...%hoe`（出现 140 对）：恐怖文字抖动/异色特效区间（受系统设置 `HORROR` 控制）；
- `%co1`、`%co14`、`%co1KEY` ... `%coe`（出现约 75 对）：文字局部高亮变色区间；
- `@n`（用于 `keylist` 等配置中的显式换行）、`@s`（用于 `#MesName` 姓名中间隔）、`%r`（用于 `credit` 居中控制）。

### 4.4 辅助数据表格式规范

1. **`resourcedef`**：分段配置表，忽略 `//` 注释行，包含 7 个 `@@` 节：
   - `@@BACKGROUND`：`id,background/bg_001`
   - `@@CHARACTER`：`id,01/body_01` 或 `411,popup/ftitle04`（角色底图与弹窗共用）
   - `@@SPRITESTUDIO`：`id,ss/n_date/day_move_0510_Control`（共 18 项，ID `365`~`397`）
   - `@@BROW` / `@@EYE` / `@@MOUTH` / `@@ITEM`：`charId(支持 1|41 多ID共用),部件1路径,部件2路径,...`
   - `@@COLOR`：`charId,none路径,red路径,blue路径,black路径`（脸色覆盖层，如脸红 `02/red`、黑脸 `02/black`、阴影 `03/shadow`）
2. **`c00_01` ~ `c07_01`（剧情流程图拓扑）**：
   - 交替行结构（奇数行为列节点定义，偶数行为向下连线类型编码）：
   - 节点单元格以 `|` 分隔 7 个字段：`日期|剧本名|标签名|钥匙/条件锁(如 -1 或 L20)|节点类型(normal/select/prev/next)|next数|secret标记`（对应 `ChartNode` 的 8 个字段）。
3. **`save_whitelist`**：`章节显示名,标签名`（定义允许手动存档或流程图节点跳转落点的合法 `#L` 标签集合，共 259 行）。
4. **`keylist`**：`keyId,钥匙标题,钥匙详情描述(@n换行)`（共 20 把钥匙；注意 `script_en/keylist` 使用 `%,` 作为字段分隔符以规避英文逗号冲突！解析器需分别适配 `script/` 的 `,` 与 `script_en/` 的 `%,`）。
5. **`gallery`**：`flagId,bgResourceId`（共 73 项，将全局 Flag 与 `@@BACKGROUND` ID 绑定）。

---

## 5. 状态机架构规范（`@ragingloop/core/state` & `vm`）

### 5.1 双层状态隔离模型

严格复刻原版 `SaveData` 的双层生命周期，杜绝跳章时污染跨周目进度：

```typescript
/** 1. 全局持久化状态（对应原版 CommonData，跨所有存档与周目共享） */
export interface GlobalState {
  saveVersion: number;
  language: 'ja' | 'en';               // 注：汉化版下 'ja' 对应 script/ 中文目录
  settings: UserSettings;              // 语速、自动速度、音量、各角色语音开关、恐怖特效开关等
  globalFlags: Uint8Array;             // S Flags (#FlagSON / #FlagSOFF / #CmpS)
  readLabels: Set<string>;             // 已抵达过的 "scriptName#label" 集合（驱动流程图节点点亮）
  readLines: Record<string, Uint32Array>; // 各剧本行级已读位图（驱动“仅跳过已读文本” Skip 模式）
  unlockedBonuses: Set<string>;        // 已解锁声优特典
  unlockedTrophies: Set<number>;       // 已解锁成就
}

/** 2. 单局会话/存档槽状态（对应原版 SlotData，随读档或流程图空降切换） */
export interface SessionState {
  scriptName: string;                  // 当前剧本文件名，如 "scenario02_victim"
  lineIndex: number;                   // 当前指令指针 PC
  lastChartLabel: string;              // 最近经过的流程图节点标签
  lastSaveLabel: string;               // 最近经过的 save_whitelist 合法存档标签
  date: string;                        // #data(...) 当前日期标识
  cmpRegister: number;                 // #CmpC / #CmpS / #CmpP 比较结果寄存器
  localFlags: Uint8Array;              // C Flags (#FlagCON / #FlagCOFF / #CmpC，含钥匙持有与周目局部状态)
  stage: StageSnapshot;                // 完整舞台快照（读档时可无损重建画面与音频！）
  backlog: BacklogEntry[];             // 当前环形历史对话队列
}
```

> **重点核查项（M1 阶段必查 `Assembly-CSharp.dll`）**：
> 在反编译 `SaveData.GetFlag` / `SetFlag` 与 `ChartSelectScene` 后，需精确确认哪些 `C` Flag ID 区间在通过流程图跳章时会被继承（例如钥匙获取 Flag、暴露模式解锁 Flag），哪些局部临时 `C` Flag 会随章节检查点快照回滚！原版每个流程图白名单节点是否自动保存了一份隐式 `SlotData` 快照，以 `SaveData` 源码为准。

### 5.2 步进式非阻塞虚拟机（Generator / Step VM）

虚拟机本身不持有任何定时器或 `Audio` 实例，而是采用纯同步 `step()` 循环推进，遇到阻塞型边界时返回 `VmYieldEvent` 交由外部驱动器（测试桩或 Web UI）处理：

- **自动连续执行的内部指令**：`#L`、`#data`、`#Flag*`、`#Cmp*`、`#If/#Else/#EndIf`、`#Jump*`、`#BgColor`、`#Img*`、`#Bgm*`、`#Se` 等全部在单次 `step()` 内修改 `SessionState.stage` 并收集副作用队列（`Effect[]`），继续推进下一行。
- **挂起等待外部唤醒的边界指令（Yield Points）**：
  1. `YIELD_DIALOGUE`（遇到 `#MesEnd`）：输出当前说话人、解析后的富文本 AST、语音 ID 及舞台变更列表，等待玩家点击或 Auto 计时完成；
  2. `YIELD_CHOICE`（遇到 `#Select` / `#SelectLimited`）：输出选项列表及每个选项的可用状态（是否缺钥匙锁住），等待外部调用 `vm.choose(optionIndex)`；
  3. `YIELD_WAIT`（遇到 `#Wait`、`#WipeOut`、`#WipeIn`、`#MoveTo`）：输出动画类型与持续帧数（原版基准帧率需核对 `FixedUpdate` 通常为 30fps 或 60fps），Skip 模式下可直接零耗时跳过；
  4. `YIELD_MOVIE`（遇到 `#Movie`）：请求播放 `OP` / `ED` / `LOOP` 视频；
  5. `YIELD_END`（遇到 `#End` / `#Staff`）：通知外层场景管理器切换至结局名单或标题页。

---

## 6. 分阶段执行路线图（Milestones）

### M0：工具链搭建、C# 反编译与资源全量提取
- **任务**：
  1. 初始化 `pnpm` Monorepo（TypeScript 5、Vitest、ESLint）。
  2. 安装或使用 `.NET` 工具 `ilspycmd`（若环境未装可通过 `dotnet tool install -g ilspycmd` 或 Python 脚本）将 `Managed/Assembly-CSharp.dll` 反编译至 `reference_csharp/`（加入 `.gitignore`）。
  3. 编写 `tools/extract_assets.py`：提取 `resources.assets` 中全部 112 个 `TextAsset` 到 `assets_extracted/scripts/`，导出 `audio_manifest.json`（记录全部 21,575 条音频在 `resources.resource` 中的精确字节 `offset`、`size`、`duration`），并在 `assets_extracted/streaming` 下建立指向 Steam `StreamingAssets/` 的符号链接。
- **验收标准**：`assets_extracted/` 下生成完整 `script/`、`script_en/` 文本及 `audio_manifest.json`；`reference_csharp/MainScene.cs`、`SaveData.cs`、`Script.cs`、`ChartSelectScene.cs` 可直接阅读。

### M1：对照 C# 源码完成全套解析器（`@ragingloop/core/parser`）
- **任务**：
  1. 阅读 `reference_csharp/Script.cs` 与 `Message.cs`，确认原版行解析容错逻辑与富文本标记规则。
  2. 实现 `ScenarioParser`（含 58 条 `#` 指令类型化 AST + 4 处脏数据容错）、`RichTextParser`、`ResourceDefParser`、`SoundDefParser`、`ChartParser`（兼容中/英 `keylist` 差异）。
- **验收标准**：编写 Vitest 测试，对 `assets_extracted/scripts/` 下 `script/` 和 `script_en/` **全部 111 个业务文本文件运行全量解析测试，0 报错、0 未知指令、AST 覆盖率 100%**。

### M2：核心虚拟机、双层状态机与流程图引擎（`@ragingloop/core/vm` & `chart`）
- **任务**：
  1. 逐行对照 `reference_csharp/MainScene.cs`（重点是 `Program()` 方法中的所有 `case` 分支）、`SaveData.cs`、`ChartSelectScene.cs`、`ChartDetailScene.cs`。
  2. 实现 `GlobalState`、`SessionState`、`StageSnapshot` 及 JSON 序列化/反序列化（含版本迁移校验）。
  3. 实现 `ScenarioVM` 全部 58 条指令的状态变更语义（特别是 `#Select` / `#SelectLimited` 分支落点计算、`#JumpC` 条件跳转、暴露模式 Flag 判定）。
  4. 实现 `ChartEngine`：节点解锁状态计算、钥匙锁校验、从流程图任意已解锁节点发起跳转时的状态恢复逻辑。
- **验收标准**：
  - 单元测试覆盖所有分支、嵌套 `#If/#Else/#EndIf`、跨文件 `#JumpF`、钥匙锁 `#SelectLimited`；
  - **自动化无人值守通关模糊测试（Fuzz / headless playthrough）**：编写一个自动选择分支并模拟拿齐 20 把钥匙的测试机器人，在纯 Node 环境下数秒内跑通从 `scenario01_start` 到 `scenario07_last` 真结局及全部 `extra01~05` 番外篇，验证无死循环、无悬空标签跳转！

### M3：立绘拼合坐标与资源预读器验证
- **任务**：
  1. 对照 `MainScene.ImgBust` / `ImgFace` / `ImgItem` 及 `ViewController`，明确角色身体、脸色层、眉、眼、嘴、配件在标准虚拟分辨率（如 `1280×720`）下的精确坐标换算公式、缩放中心（Pivot）与 `SpriteStudio` 18 个日期/钥匙动效的处理方案。
  2. 在 `@ragingloop/core` 中实现 `LookaheadPreloader`（给定当前 `scriptName` 与 `lineIndex`，向后扫描 N 步内可能用到的背景、立绘部件、语音 ID 列表，遇到 `#Select` 同时预扫各分支开头资源）。
- **验收标准**：输出结构化的舞台渲染树快照（Scene Graph Snapshot），坐标与原版公式严格一致。

### M4：Web 舞台渲染器与流式音频接入（`@ragingloop/web`）
- **任务**：
  1. Vite 开发服务器配置中间件：直接代理读取 `assets_extracted/streaming` 图片，并支持按 `audio_manifest.json` 的 `(offset, size)` 从原版 `resources.resource` 实时切片剥离 `FSB5` 头返回标准 Ogg Vorbis 音频流（开发期甚至无需把 21,575 个音频解包落盘成碎文件！生产构建再按章节打包 `.pak` + HTTP `Range`）。
  2. 基于 PixiJS v8 实现背景层、转场 Wipe Shader、多层角色立绘合成（含自动眨眼定时器与 Web Audio `AnalyserNode` 实时音量驱动口型张合）、画面震动与缩放动画。
  3. 集成 Web Audio API（配合 `ogg-vorbis-decoder` WASM 兼容 Safari）管理 BGM 淡入淡出、SE 叠加与角色分通道语音音量。

### M5：完整游戏 UI 场景闭环与 IndexedDB 存档系统
- **任务**：
  1. 实现主对话框（支持逐字打印、`%dot` 着重号、Ruby 注音、`%hos` 恐怖抖动字、暴露模式特殊窗口样式）、选项弹窗、Auto/Skip/Hide 控制栏。
  2. 实现交互式 **Scenario Chart（剧情流程图）** 视图（支持拖拽缩放、当前位置高亮、锁图标、点击跳转确认）。
  3. 实现 Backlog（支持点击回放单句语音）、Keylist（钥匙词典）、Gallery（画廊）、Endlist（结局列表）、Extra / Bonus（番外与声优感言）、Option 设置页。
  4. 基于 IndexedDB 实现自动存档、手动多槽位存档及**存档 JSON 一键导入/导出**。

---

## 7. 新对话启动指引（Copy-Paste Prompt）

在新开对话开始执行时，可直接发送以下指令：

> 请阅读工作区内的 `docs/resource_and_script_analysis.md` 和 `docs/web_port_plan.md`。按计划开始执行 **M0（工具链搭建、反编译 `Assembly-CSharp.dll` 与提取剧本/音频清单）** 和 **M1（实现 `@ragingloop/core` 全套解析器并通过全量剧本 100% 覆盖测试）**。注意提取产物与反编译源码需加入 `.gitignore`，不要提交原版游戏资产。
