# Photon MJCF Visualizer

Inspect MuJoCo XML models in a VS Code side panel. Move joints, compare visual and collision geometry, inspect contacts and measure distances. The extension works independently of Photon.

[Download the latest VSIX](https://github.com/MATH-286-Pro/photon-mjcf-visualizer/releases/latest) · [Try the example](examples/arm.xml) · [中文说明](#中文说明)

![A four-joint arm in the MJCF viewer with controls for each joint](docs/preview.png)

## Install

1. Download the **.vsix** file from the release assets. In desktop VS Code, open **Extensions → … → Install from VSIX…** and select the file.
2. Use a Python environment with `mujoco` and `numpy`. The extension looks for a workspace `.venv` and then the system Python. To use a specific environment, set **photonMJCF.pythonPath** in User Settings to its absolute Python executable path.
3. Open a trusted MJCF file and click the eye icon, or run **Photon: Preview MJCF XML**. Try [arm.xml](examples/arm.xml) for a standalone model with no external meshes. Save the XML to refresh the preview.

Requires VS Code 1.85+, WebGL 2 and Python 3.10+ with compatible MuJoCo and NumPy packages. Tested on Linux with Python 3.12 and MuJoCo 4.1.0. The VSIX includes the renderer. You do not need Node.js to use the extension. Python and MuJoCo are installed separately.

### New Python environment

Run these in the workspace directory if you need a new environment.

**Linux / macOS**

```sh
python3 -m venv .venv
.venv/bin/python -m pip install mujoco numpy
```

**Windows PowerShell**

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install mujoco numpy
```

## Controls

| Action | Control |
| --- | --- |
| Orbit, pan, zoom or fit | Left drag, right drag, wheel or **F** |
| Restore the default view | **Iso** looks from (+X, +Y, +Z), with +X down-left and +Z up, matching URDF Visualizer. |
| Toggle visual geometry or colliders | **V** or **C** |
| Inspect inertias and frames | **Display → Inertia boxes** or **Axes** |
| Inspect contact points and penetration | **Contacts** and the contact list |
| Move a joint | Drag a movable body or use a slider in degrees or millimetres |
| Measure a path | **Measure**, click surface points, **Esc** to clear |
| Show the side panel in a narrow window | **☰** |
| Change language | **EN / 中文** in the top right. English is the default. |

The viewer reads saved local files using a Python worker. Open only trusted models. Reload manually after changing a mesh. Keep referenced resources in their expected relative locations.

The viewer runs forward kinematics. It supports hinge and slide controls and polynomial joint coupling. Free and ball joints stay at their initial poses. Dynamics, closed-loop projection, native plugins, height fields, textures and Photon YAML interactions are outside this version. Contact results reflect MuJoCo collision settings at the displayed pose.

## 中文说明

1. 在 [GitHub Releases](https://github.com/MATH-286-Pro/photon-mjcf-visualizer/releases/latest) 的 **Assets** 中下载后缀为 `.vsix` 的安装包。在 VS Code 扩展面板点击 **… → 从 VSIX 安装**。
2. 需要一个已安装 `mujoco` 和 `numpy` 的 Python 环境。创建环境的命令见上方。可以在用户设置中搜索 `photonMJCF.pythonPath`，填写 Python 可执行文件的绝对路径。无需安装 Photon 或 Node.js。
3. 打开可信的本地 MJCF XML，点击编辑器右上角的眼睛图标。可用 [四关节机械臂示例](examples/arm.xml) 验证安装。右上角 **EN / 中文** 可以切换语言，重新打开后会保留选择。

默认视角与 URDF Visualizer 一致，+X 指向左下，+Y 指向右下，+Z 向上。点击「等轴」可恢复这个视角。按 **C** 切换碰撞体，按 **V** 切换外观，按 **F** 适配视图。窄窗口下点击 ☰ 打开侧栏。碰撞体和惯量盒可以独立开关。滑块使用度和毫米。点击「接触」检查当前姿态的接触点和穿透深度。点选「测距」后可在表面连续取点，按 Esc 清除。

预览按保存的 XML 进行正向运动学计算，支持关节联动。自由根和球关节保持初始姿态。预览不做动力学步进或闭环投影。更换网格后请点 ↻ 刷新。

## Build and test

With Node.js 18+, npm, Python 3 and the Python packages above, run the following on Linux or macOS.

```sh
npm ci
npm test
npm run package
```

The portable build excludes interpreter paths. For the optional browser test, set `CHROME` and `MJCF_PYTHON` to absolute executable paths, then run `npm run test:ui`. It uses the included example. Setting `MJCF_DATA` additionally enables integration tests with the external Photon v3 library, which is not distributed here.

The distributed viewer bundles Three.js. Its MIT license is included as `THREE-LICENSE.txt` in the VSIX.
