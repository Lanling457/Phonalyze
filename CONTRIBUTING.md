# 参与 Phonalyze

欢迎先开 Issue 聊聊使用场景，特别是会改变分析结果、引入联网请求或增加新工作区的功能。建议每个 PR 尽量聚焦于一个独立功能，避免混入无关改动。

## 开发与提交

1. 从最新的 `main` 开始。构建环境和模型配置见 [README](README.md#开发与构建)。
2. 界面改动请参考[设计规范](DESIGN.md)。复用组件和语义颜色，检查浅色与深色主题。平台专属功能注意 Windows 和 macOS 的条件编译与回退路径。
3. 修改前端后运行 `node build.cjs`，把更新后的 `Phonalyze.html` 和源码一起提交。请勿提交私有歌曲、导出物、模型、密钥或个人路径。
4. 在 PR 中简要说明改动、验证结果和未覆盖的平台。界面改动欢迎附上浅色、深色截图。分析算法改动可以用合成音频测试来说明问题。

## 检查

```sh
node --test tests/*.test.cjs
cargo fmt --check
cargo test --release --locked
cargo clippy --release --locked --all-targets -- -D warnings
```

`tests/theme.test.cjs` 会检查颜色引用、缺失的变量、主要文字对比度和封面取色回退。桌面端端到端测试见 [README](README.md#测试)。

### 可选的浏览器布局检查

需要已安装的 Google Chrome。下面的测试工具只装在本地忽略目录，应用运行和常规测试无需 npm 依赖。

```sh
node build.cjs
npm install --prefix .tools/qa --ignore-scripts --no-audit --no-fund playwright-core@1.56.1
node tests/theme-layout.cjs
```

脚本使用独立的临时浏览器配置，在 860×640、1280×720（150% 像素密度）和 1440×900 下验证控件是否可达、主题切换、频谱缓存、偏好恢复、视频独立配色及横竖屏预览。截图保存在 `.tools/theme-screens/`，可对照检查图例、文字、音高线和频谱的辨识度。
