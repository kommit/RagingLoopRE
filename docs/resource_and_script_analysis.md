# 《人狼村之谜》（レイジングループ / Raging Loop）资源与脚本结构分析

## 1. 概览与引擎架构

- **Steam 游戏目录**：`/run/media/kommit/DATA/SteamLibrary/steamapps/common/レイジングループ`
- **引擎版本**：Unity `2018.3.10f1`（32 位 Windows，`StandaloneWindows`）
- **脚本后端**：**Mono**（非 IL2CPP），代码未混淆、资源未加密
- **核心存储模式**：“Unity 序列化资产包（`.assets` / `.resource`）+ `StreamingAssets` 明文散文件”混合架构

### 顶层目录结构

```text
レイジングループ/
├── ragingloop.exe                  # Unity 启动可执行文件
├── UnityPlayer.dll                 # Unity 2018.3.10f1 引擎核心
├── Mono/                           # Mono 运行时环境
└── ragingloop_Data/
    ├── globalgamemanagers          # 全局配置与 ResourceManager 虚拟路径索引表
    ├── resources.assets            # 核心内置资源包（剧本 TextAsset、AudioClip 索引、字体、Prefab）
    ├── resources.assets.resS       # 内置纹理/图集流数据（约 22.98 MB）
    ├── resources.resource          # FMOD FSB5 音频流数据体（约 870.55 MB，含全部语音与 BGM/SE）
    ├── level0 ~ level17            # 18 个 Unity 场景文件（Splash / Title / Main / ChartSelect 等）
    ├── sharedassets0 ~ 17.assets   # 场景共享资产
    ├── Managed/
    │   ├── Assembly-CSharp.dll             # 游戏核心逻辑与剧本解析引擎（约 354 KB）
    │   └── Assembly-CSharp-firstpass.dll   # Steamworks.NET 封装（约 325 KB）
    ├── Plugins/
    │   ├── plugin.dll                      # 原生辅助插件（导出 INIT、executeAPI）
    │   └── steam_api.dll                   # Steam API 动态库
    └── StreamingAssets/            # 外部明文资源（立绘部件、背景 CG、UI、弹窗、OP/ED 视频）
```

---

## 2. 程序与引擎逻辑（C# / Mono）

- **主逻辑程序集**：`ragingloop_Data/Managed/Assembly-CSharp.dll`
  - 包含完整的视觉小说引擎实现：**没有依赖原生 DLL 解析剧本**，剧本指令解析、立绘多层拼合、剧情流程图（Scenario Chart）、“钥匙（Key）”系统、暴露模式判定、存档序列化等均由未混淆的 C# 代码实现。
  - 主要场景类包括：`SplashScene`、`LanguageSelectScene`、`TitleScene`、`MainScene`、`ChartSelectScene`、`ChartDetailScene`、`BacklogScene`、`SaveLoadScene`、`KeylistScene`、`GalleryScene`、`EndlistScene`、`ExtraScene`、`BonusScene`、`SummaryScene`、`OptionScene` 等。
  - 可直接使用 **ILSpy**、**dnSpy** 或 `ilspycmd` 反编译为可读 C# 工程。

---

## 3. 故事脚本与配置数据（`resources.assets` 内置 `TextAsset`）

### 3.1 存储与索引机制

所有剧本与配置表均未存放在外部目录，而是作为 Unity **`TextAsset`（ClassID `49`）** 序列化在 `ragingloop_Data/resources.assets` 中（共 **112 个 `TextAsset`**，合计约 **12.71 MB**）：

- **路径映射**：`ragingloop_Data/globalgamemanagers` 中的 `ResourceManager`（ClassID `147`）维护了虚拟路径到 `(fileID=5, pathID)` 的映射关系，运行时通过 `Resources.Load<TextAsset>(...)` 加载。
- **多语言目录**：
  - `script/`（41 个文件）：原版日文槽位（注：若安装了汉化补丁，该槽位下的文本会被替换为 **UTF-8 简体中文**）。
  - `script_en/`（70 个文件）：英文槽位，除与 `script/` 对应的 41 个文件外，额外包含通关后声优感言字幕 `bonus01` ~ `bonus30`（缺 `bonus18`，共 29 个）。
- **文本编码**：纯文本 **UTF-8**（`CRLF` 换行，无加密、无压缩）。

### 3.2 脚本与数据文件清单

| 虚拟路径模式 | 数量（单语言） | 格式 | 作用说明 |
| :--- | :---: | :--- | :--- |
| `scenario01_start` ~ `scenario08_bad` | 8 | `#指令` DSL | 正篇全部主线与分支剧情脚本（单文件最大约 1.5 MB） |
| `extra01_haruchie` ~ `extra05_mitsuji` | 5 | `#指令` DSL | 通关后解锁的 5 篇番外短篇故事 |
| `gameover`、`gameover_sp` | 2 | `#指令` DSL | 坏结局演出、“绵羊小课堂”提示与特殊坏结局剧本 |
| `chart_unlock`、`test` | 2 | `#指令` DSL | 剧情树解锁引导脚本、测试脚本 |
| `c00_01` ~ `c07_01` | 8 | `\|` 与 `,` 分隔表 | 剧情流程图（Scenario Chart）节点拓扑连接关系、所属剧本与标签名 |
| `clist00` ~ `clist07` | 8 | TSV（制表符分隔） | 各大章包含的流程图场景标签清单（`剧本名\t标签名`） |
| `arasuji` | 1 | CSV | 故事梗概（Summary）章节状态与解锁条件配置 |
| `keylist` | 1 | CSV | “钥匙（Key）”词条编号、标题与说明文本（`@n` 表示换行） |
| `save_whitelist` | 1 | CSV | 允许存档的章节与标签白名单 |
| `resourcedef` | 1 | 分段键值表 | 将剧本中的数字资源 ID 映射为 `StreamingAssets` 相对路径 |
| `sounddef` | 1 | CSV | 将 BGM / SE 名称映射为内部编号（如 `BGM,EXTERNAL,BGM001,1`） |
| `gallery` | 1 | CSV | 画廊 CG 解锁 Flag ID 与图片编号映射 |
| `credit`、`download` | 2 | 自定义文本 / CSV | 制作人员名单（`%r` 控制排版）、移动端遗留资源校验表 |
| `script_en/bonus01` ~ `bonus30` | 29 | 纯文本 | 角色声优与歌手通关特典语音字幕（仅存在于 `script_en/` 下） |

### 3.3 演出剧本 DSL 语法解析

剧本采用 Kemco 自研的 `#指令名(参数列表)` 行式脚本语言，非 `#` 开头的行即为当前对话框正文内容。典型片段（摘自 `script/scenario02_victim`）：

```text
#L(放弃唤醒记忆)
#data(-1d)
#FlagCON(141)
#Analytics(RL_progress,gain,chapter001,1)
#Trophy(1)
#BgColor(0,0,0)
#ImgBackOff()
#BgmStop()
#MesName()
#MesSta()
我下意识地忍住唤醒记忆的冲动
#MesEnd()
#CmpC(1025)
#If(==,1)
#MesWin(1)
#MesName()
#MesSta()
……现在想起那件事，还是火冒三丈
#MesEnd()
#MesWin(0)
#EndIf()
#WipeOut(0,10)
#ImgBack(22)
#WipeIn(0,10)
#ImgBustAdv(9,1,-113,446,0,0,0)
#ImgScale(9,83)
#ImgFaceAdv(9,1,1,5,0,-1)
#ImgItem(9,2,1)
#MesName(房石@s阳明)
#SoundEffect(Voice,-1)
#MesSta(00001_01,1)
「……啊，烦死了……」
#MesEnd()
```

常用核心指令说明：
- **流程与分支控制**：
  - `#L(标签名)`：定义剧情锚点标签，供流程图（`c00_01` ~ `c07_01`）及跳转指令定位。
  - `#FlagCON(id)` / `#FlagSON(id)`：置位剧情 Flag / 系统全局 Flag。
  - `#CmpC(id)` / `#CmpS(id)` / `#CmpP()` + `#If(运算符,值)` ... `#EndIf()`：条件判断（例如用于控制“暴露模式”下 `#MesWin(1)` 追加的内心吐槽或角色视角独白）。
  - `#Select(数量,选项1,选项2,...)`：弹出玩家分支选择项。
  - `#Trophy(id)`：触发 Steam 成就解锁。
- **画面与立绘控制**：
  - `#BgColor(R,G,B)` / `#ImgBack(bgId)` / `#ImgBackOff()`：纯色背景与背景图切换（`bgId` 对应 `resourcedef` 中的 `@@BACKGROUND` 条目）。
  - `#WipeOut(type,time)` / `#WipeIn(type,time)`：画面淡出/转场遮罩。
  - `#ImgBustAdv(slot, charId, x, y, ...)` / `#ImgBustOffAdv(...)` / `#ImgScale(slot, scale)`：在指定槽位显示/隐藏/缩放角色立绘身体底图。
  - `#ImgFaceAdv(slot, charId, brow, eye, mouth, ...)`：切换角色眉、眼、嘴表情部件。
  - `#ImgItem(slot, itemSlot, acceId)`：挂载角色饰品/手部差分图层（对应 `acce_*.png`）。
  - `#SpriteStudioOff(...)`：控制 SpriteStudio 动效层。
- **文本与音频控制**：
  - `#MesWin(mode)`：切换文本框样式（普通文本框 / 暴露模式特殊文本框）。
  - `#MesName(名称)`：设置说话人姓名栏（无参表示旁白，`@s` 表示姓名间的半角/特定间距）。
  - `#MesSta(voiceId, ...)` ... `#MesEnd()`：开启一段台词文本块；若带有 `voiceId`（如 `00001_01`），则同步播放 `voice/00001_01` 角色语音。
  - `#BgmStop()` / `#SoundEffect(...)`：控制背景音乐与音效。

---

## 4. 美术、UI、动画与视频资源

### 4.1 `StreamingAssets` 明文外部资源

位于 `ragingloop_Data/StreamingAssets/`，全部采用标准图片/视频格式直接存放，无需解包：

1. **角色立绘与表情差分（`01/` ~ `32/`，缺 `26/`，共 31 个目录）**
   - 格式：透明背景 `.png`。
   - 采用**运行时多层部件合成机制**：
     - 身体底图：`body_01.png`、`body_02.png`
     - 分离五官（主要角色，如 `01/` ~ `12/`、`16/`、`20/`、`31/`）：`*_brow.png`（眉毛）、`*_eye.png`（眼睛，支持眨眼帧）、`*_mouth.png`（嘴型，支持口型同步）
     - 整脸差分（次要/特殊角色，如 `13/` ~ `15/`、`17/`、`21/`、`24/`、`25/`）：`*_face.png`
     - 附加配件/手臂姿势：`acce_01.png` ~ `acce_05.png`
2. **背景与事件 CG（`background/`）**
   - 共 **207 张 `.jpg`**（约 57.23 MB），命名为 `bg_001.jpg` ~ `bg_xxx.jpg`，由 `resourcedef` 统一映射编号。
3. **道具弹窗与章节标题图（`popup/`）**
   - 共 **84 张 `.png`**（约 13.79 MB），包含章节标题卡 `ftitle01.png` ~ `ftitle05.png` 与关键道具特写 `item_001.png` 等。
4. **UI 贴图与缩略图（`ui/`、`thumb/`、`EN/`）**
   - `ui/`：**502 张 `.png`/`.jpg`**（约 8.35 MB），涵盖按钮、状态图标、流程图元素等。
   - `thumb/`：**82 张 `.png`/`.jpg`**（约 3.10 MB），包含画廊缩略图 `albumTmb_*` 与结局列表缩略图 `endTmb_*`。
   - `EN/`：英文版专用覆盖资源（含 `EN/ui` 204 张、`EN/popup` 5 张、`EN/Movies` 3 个视频等）。
5. **过场视频（`Movies/` 与 `EN/Movies/`）**
   - 标准 `.mp4` 视频文件：`OP.mp4`（片头曲）、`ED.mp4`（片尾曲）、`LOOP.mp4`（轮回转场动画）。

### 4.2 内置动画与字体（`resources.assets`）

- **UI 骨骼/序列帧动画**：使用 **OPTPiX SpriteStudio 5** 制作，`ResourceManager` 中 `ss/` 路径下共有 244 个动画与控制 Prefab 资源（纹理数据位于 `resources.assets.resS`）。
- **内置字体**（ClassID `128`）：
  - `mgenplus-1p-regular`（约 7.31 MB，主衬线/黑体字库）
  - `neythal-regular`（约 0.16 MB，西文字库）

---

## 5. 语音、BGM 与音效（FMOD `FSB5`）

- **音频流容器**：`ragingloop_Data/resources.resource`（约 **870.55 MB**）
  - 文件头魔数为 `FSB5`（FMOD SoundBank v5 格式）。
- **索引与分类**：`ragingloop_Data/resources.assets` 中包含 **21,575 个 `AudioClip`（ClassID `83`）** 元数据对象，记录了每条音频的名称、采样参数以及在 `resources.resource` 中的字节偏移量和长度：
  - `voice/`：**21,499 条**全剧情角色语音（如 `voice/00001_01`）。
  - `sound/`：**76 条**背景音乐、主题曲与环境/系统音效（如 `sound/bgm001`、`sound/24_op`、`sound/25_ed`）。

---

## 6. 常用逆向与提取工具建议

| 目标内容 | 推荐工具 / 方案 |
| :--- | :--- |
| **反编译 C# 游戏逻辑** | `ILSpy`、`dnSpy`（直接打开 `ragingloop_Data/Managed/Assembly-CSharp.dll`） |
| **批量提取剧本 `TextAsset`** | Python `UnityPy` 库，或直接按 Unity SerializedFile v17 格式解析 `globalgamemanagers` + `resources.assets` |
| **解包语音与 BGM (`FSB5`)** | `AssetStudio`、`UnityPy`、`vgmstream` 或 `fsbext` |
| **查看立绘 / 背景 / 视频** | 直接浏览 `ragingloop_Data/StreamingAssets/` 目录下的 `.png` / `.jpg` / `.mp4` |
