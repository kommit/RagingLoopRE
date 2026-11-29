# RagingLoopRev

《人狼村之谜》（Raging Loop）的非官方 Web 和 Nintendo 3DS 移植项目。Web 版使用 TypeScript 剧本引擎和 React、PixiJS 前端。3DS 版使用 C++ 剧本引擎，并用 TypeScript 版录制的路线做逐步对照测试。

运行游戏需要从自己的 Steam 安装中提取数据。剧本、图片、音频和字体等原作资源由本地工具生成，保存在 Git 忽略的目录中。

## 启动 Web 版

准备 Node.js 22.18 或更新版本、pnpm 和 Python 3。将 `GAME_DATA_DIR` 指向 Steam 安装中的 `ragingloop_Data`，然后在仓库根目录运行下面的命令。已经提取过资源时可以跳过第一行。

```sh
GAME_DATA_DIR="/path/to/ragingloop_Data" python3 web/tools/extract_assets.py
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

打开 Vite 输出的地址，默认是 `http://localhost:5173`。运行 Web 测试用 `pnpm --dir web test:all`。音频测试会读取提取时记录的 `resources.resource` 路径。如果 Steam 安装已移动，请用新路径重新提取。

## 构建和运行 3DS 版

先完成上面的资源提取与 pnpm 依赖安装。构建需要 devkitARM、libctru、citro2d 和 citro3d。资源转换所需的工具和库见 [3DS 构建与运行指南](3ds/README.md)。在仓库根目录按需执行以下目标。

```sh
make -C 3ds package        # 构建样段包
make -C 3ds package-full   # 构建全量资源测试包
make -C 3ds test-full      # 单独运行全剧本桌面对照
```

- 样段包位于 `3ds/local/RagingLoopSample-SD.zip`，用来验证 KEY/02、坏结局和流程图回跳。
- 全量包位于 `3ds/local/full/RagingLoopFull-SD.zip`，从内置检查点启动，可继续游玩或从菜单选择「开端」。全量版支持双屏对白和日志、自动存档及九个手动档。
- 真机上将 ZIP 解压到 SD 卡根目录，从 Homebrew Launcher 打开对应程序。模拟器中将 ZIP 解压到 Azahar 的虚拟 SD 卡根目录，再打开对应的 `.3dsx`。两种环境的 DSP 配置见 [3DS 构建与运行指南](3ds/README.md)。

C++ 核心已完成从零钥匙到真结局及五篇番外的桌面对照。样段和全量包的多人转场、BGM 与对白并播已通过真机验收。全量前端的最新存档界面已在 Azahar 验证，仍待真机复测，OP、ED 和 LOOP 视频播放也待实现。验收记录见 [3DS 移植计划](web/docs/3ds_port_plan.md)。

## 目录与文档

- [`web/packages/core/`](web/packages/core) 包含剧本解析、虚拟机、状态管理和流程图逻辑。
- [`web/packages/web/`](web/packages/web) 包含浏览器前端和本地资源服务。开发里程碑见 [Web 移植计划](web/docs/web_port_plan.md)。
- [`3ds/`](3ds) 包含 C++ 剧本引擎、掌机前端、桌面回放、交叉构建和打包工具。
- [资源与脚本分析](web/docs/resource_and_script_analysis.md) 记录原作的资源格式、剧本结构和演出机制。
