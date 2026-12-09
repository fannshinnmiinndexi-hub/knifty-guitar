# Knifty Guitar

[English](README.md) | 中文

<p>
  <a href="https://github.com/fannshinnmiinndexi-hub/knifty-guitar/releases/latest"><img alt="版本 1.5.0" src="https://img.shields.io/badge/version-1.5.0-d97757?style=flat-square"></a>
  <img alt="VST3，Windows x64" src="https://img.shields.io/badge/VST3-Windows%20x64-3b82c4?style=flat-square">
  <img alt="可在浏览器中演奏" src="https://img.shields.io/badge/browser-Chrome%20%7C%20Edge-3a9f6b?style=flat-square">
  <img alt="免版税采样" src="https://img.shields.io/badge/samples-royalty--free-3a9f6b?style=flat-square">
  <a href="https://claude.com/claude-code"><img alt="用 Claude Code 构建" src="https://img.shields.io/badge/built%20with-Claude%20Code-d97757?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/license-MIT-7a7870?style=flat-square"></a>
</p>

四把采样吉他，浏览器和 Cubase 都能用，共用同一个引擎：两把原声吉他，两把直录的电吉他。采样的组织方式参照 Ample Guitar；引擎和页面由 Claude 编写。姊妹项目 [Knifty Harmonies](https://github.com/fannshinnmiinndexi-hub/knifty-harmonies) 用你自己的声音唱出你按住的和弦，[Knifty Drums](https://github.com/fannshinnmiinndexi-hub/knifty-drums) 用推子和一个随机种子生成每一件鼓。

<img alt="页面上的钢弦吉他：琴颈上按着一个 G 和弦，下方是 C 大调的和弦打击垫" src="docs/images/hero.png">

## 试听

点击即可在浏览器中播放。Am、F、C、G，90 BPM，扫弦节奏为下、下、上、上、下、上，最后落在 C。由页面自己的引擎渲染，所有设置都是默认值，之后没有任何加工。

| 吉他 | |
|---|---|
| Steel | [strum-steel.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-steel.mp3) |
| Nylon | [strum-nylon.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-nylon.mp3) |
| Strat，中间 + 琴颈拾音器，干声 | [strum-strat.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-strat.mp3) |
| Emily，干声 | [strum-emily.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-emily.mp3) |

同样的节奏也做成了给插件用的 MIDI 文件：`examples/guitar-example.mid`。

## 获取

- **Cubase 插件**（VST3，Windows 64 位）：从[最新版本](https://github.com/fannshinnmiinndexi-hub/knifty-guitar/releases/latest)下载 `KniftyGuitar-v1.5.0-win64.zip`，解压后把 `KniftyGuitar.vst3` 放进你的 VST3 文件夹。详见 [`vst3/README.md`](vst3/README.md)（英文）。
- **在浏览器中**：克隆这个仓库，然后按下面的「演奏」操作。

## 演奏

双击 `play.cmd`，或运行 `node tools/serve.mjs` 后打开 http://127.0.0.1:8830/。

页面需要这个服务器：浏览器不会从 `file://` 加载采样。
在页面顶部选择吉他。在地址后加 `?bank=emily` 可以直接打开某一把；页面会记住上次用的那把。

## 四把吉他

| 吉他 | 音色库 | 采样内容 | 来源 |
|---|---|---|---|
| Steel | `bank/steel` | 6 根弦 × 21 个把位 × 3 种触弦，共 375 个录音 | Meta Steel Guitar，CC0 |
| Nylon | `bank/nylon` | 6 根弦 × 20 个把位 × 3 种力度，共 339 个录音 | University of Iowa MIS，可自由用于任何用途 |
| Strat | `bank/strat-*` | 6 根弦 × 23 个把位，一种触弦，五个拾音器位置各一套，每套 137 或 138 个录音 | EGFxSet 清音，CC BY 4.0 |
| Emily | `bank/emily` | 每隔小三度 × 4 种力度 × 3 次演奏，共 204 个录音，不按弦区分 | Karoryfer Emilyguitar，CC0 |

<table>
<tr><td><img alt="Nylon：在 Any chord 框中输入 Am9，并摆到琴颈上" src="docs/images/nylon.png"></td><td><img alt="Strat 使用琴桥拾音器，显示五个拾音器位置，琴颈上是 E7#9" src="docs/images/strat.png"></td></tr>
<tr><td align="center">Nylon：Am9</td><td align="center">Strat，琴桥拾音器：E7#9</td></tr>
<tr><td><img alt="Emily，琴颈上是 D/F#" src="docs/images/emily.png"></td><td></td></tr>
<tr><td align="center">Emily：D/F#</td><td></td></tr>
</table>

两把电吉他是干声：拾音器信号原样录进声卡。引擎不给它们加房间感、共鸣或立体声扩展，还把安全限幅器从它们的信号路径中拿掉了：自测会检查音量减半时信号是否恰好减半。箱头和效果交给后面的处理。

每把吉他需要知道的：

- **Nylon。**原始录音比标准音高低 15 到 35 音分，60 Hz 以下有隆隆声，音与音之间是数字静音。每个音都按测量结果调准，并在它自己的基频下方做了滤波。有 14 个弱音噪声太大，改由相邻的音来演奏；原始素材中缺了一个音。
- **Strat。**每个音只有一个录音，所以力度只改变响度，不改变音色。原始文件在最后两秒淡出；这个淡出被尽量还原，音符最长持续 4.7 秒。琴颈拾音器那套里有一个文件的实际音高和文件名不符，已经排除。
- **Emily。**有四种力度和三次真实演奏，但这套素材没有标明每个音是在哪根弦上弹的。所以同一个录音会用在琴颈上该音高出现的任何位置，最多移调一个半音。音符持续 4.2 秒。它的释音和闷音采样暂时还没用上。

## 采样系统

| Ample Guitar | 这里 |
|---|---|
| 每根弦的每个品都有采样 | Steel、Nylon 和 Strat：每根弦的每个品都有。Emily：按音高 |
| 带阈值的力度分层 | 一到四层，在音色库指定的位置分层；跨越分层时响度随力度平滑变化 |
| 采样轮换（Each、Round Robin、Random） | 有多次真实演奏时轮流使用；没有时用该品自己的录音和移调后的两个相邻录音 |
| 乐器模式：每根弦一个音 | 每根弦一个声部；新的拨弦会止住旧的音 |
| Capo Logic：由手决定指法 | `js/fingering.js`：手位跨五个品，第一把位用空弦，手只在必要时移动，并且移得尽量少 |
| 复音连奏、自动击弦和滑音 | 同一根弦上重叠的音会变成击弦、勾弦或滑音 |
| 用不同采样做双吉他叠录 | 第二把吉他放在另一侧，绝不用第一把正在用的录音；两把各降 3 dB，叠录变宽而不变响 |
| 共鸣、释音、变调夹、扫弦器 | 空弦的共鸣（原声音色库）、释音时间、变调夹、逐弦计时的扫弦 |
| 起始时间（音符前的拨片声） | 每次拨弦前保留 8 毫秒拨片声 |

采样的只有延音。由引擎生成的：闷音、死音、击弦、勾弦、滑音、叠录，以及原声吉他的共鸣和房间感。

还没有的：自然泛音、滑入滑出、品丝和释音噪声、扫弦节奏音序器、切换演奏法的键位开关。

## 任意和弦，以及扫弦键

Chords 模式下，左手按住一个和弦，右手扫弦。选择和弦有三种方式：

- 十个打击垫，对应当前调的各个和弦；
- **Any chord** 框：输入和弦名（`Cmaj9`、`F#m11`、`D/F#`、`Bb13`、`E7#9`）后按 Enter；
- MIDI 键盘，或发送到页面的 MIDI 轨。键盘以中央 C（音符 60；Cubase 里叫 C3）为界分成两半。中央 C 以下，按住的音就是和弦，最低的那个是低音。和弦一直保持到下一个和弦。

中央 C 及以上的键用来扫弦：

<img alt="MIDI 键盘：C3 以下按住和弦；C3 到 B3 扫弦（下扫、上扫、只扫高音三弦、闷音、止弦；黑键上是手掌闷音、低音弦和相邻的弦）；C4 到 A4 依次拨 6 弦到 1 弦" src="docs/images/midi-keys.svg">

| 键 | 作用 |
|---|---|
| C、D | 下扫、上扫 |
| E、F | 只在高音三弦上下扫、上扫 |
| G、A | 闷音下扫、上扫 |
| B | 止住琴弦 |
| C♯、D♯ | 手掌闷音下扫、上扫 |
| F♯、G♯ | 低音弦、它上面那根弦 |
| 再高一个八度，C 到 A | 6 弦到 1 弦，一次一根 |

力度就是弹得多重。按住键时扫弦一直响，所以在钢琴卷帘里，音符的长度就是和弦的长度；延音踏板可以让它继续响。Melody 模式下，同一个键盘弹单音。

`js/fingering.js` 负责找出按法。吉他手熟记于心的和弦保留常用的按法。其他和弦则尝试在四个品之内把和弦音放到六根弦上的所有方式，选最容易的完整按法：手指少、把位低、低音在最低的弦上、低音弦之间没有浑浊的二度。`tools/test-fingering.mjs` 用这种方式检查了 888 个有名称的和弦。

**从 DAW 中使用。**最好的方式是 `vst3/` 里的插件（Knifty Guitar）：同样的吉他、同样的分区、同样的扫弦键，声音直接进工程。见 `vst3/README.md`（英文）。

页面也可以从 DAW 演奏。它会监听浏览器能看到的所有 MIDI 输入。借助虚拟 MIDI 线（Windows 上的 loopMIDI 就是一种），Cubase 里的 MIDI 轨就能演奏页面：把轨道发送到这根虚拟线，再在页面上点 Connect MIDI。声音从浏览器出来，不进工程，所以这只适合试奏，不适合混音。这一点这里还没有实际试过。分区和扫弦键的布局也打算用作插件的布局。

## 音色库格式，以及哪些能直接用到插件里

一个音色库就是一个装着音频文件和一个 `bank.json`（格式 2）的文件夹。里面没有任何东西是浏览器专用的：

- `samples`：每个录音一条：文件、它是哪个音（`n`）、拨弦在什么位置（`on`）、调到音色库统一电平的增益（`g`）、偏离十二平均律的音分（`c`），以及它的响度随时间的变化（`env`）。
- `strings`：每根弦、每个品、每一层，可以演奏这个位置的录音列表。引擎按该位置与录音音高之差来移调。
- `layers`、`splits`：力度分层及其分界。
- `defaults`：这个音色库需要的房间感、共鸣和扩展（干声音色库全为零）。`headroom`：最响的音的电平，设定为六根弦一起重扫时仍然干净。
- `name`、`variant`、`kind`、`dry`、`pickups`、`tagline`、`about`、`credit`：供页面使用。

`vst3/` 里的 VST3 插件直接读取同样的音色库。能直接移植的：音色库本身、`js/engine.js` 里的发声规则（分层选择、演奏轮换、每弦一个声部、连奏、扫弦计时、叠录），以及整个 `js/fingering.js`，因为它不涉及音频。需要重写的：采样播放和包络（这里由 Web Audio 完成），以及原声音色库的共鸣器和房间。`tools/` 里的检查针对的是音色库而不是浏览器，所以可以保留。

## 文件

- `index.html`、`style.css`、`js/main.js`：页面
- `js/engine.js`：吉他本身。`js/fingering.js`：手放在哪里、和弦按法。`js/resonance-worklet.js`：共鸣的琴弦
- `bank/<id>/`：构建好的采样和 `bank.json`。`bank/banks.json`：页面提供的音色库列表
- `source/`：构建音色库所用的下载素材。不在仓库中（2.3 GB），只有重建音色库时才需要。请从下面「采样与署名」中的链接下载每套素材，放进 `tools/build-bank.mjs` 指定的文件夹（`source/meta-steel-guitar/wav`、`source/iowa-mis-guitar/aif`、`source/egfxset-clean/wav/Clean`、`source/karoryfer-emilyguitar/repo/karoryfer.emilyguitar-master`）
- `tools/`：构建和检查
- `vst3/`：Cubase 插件

## 重建和检查

```
node tools/build-bank.mjs steel           # 一个音色库：steel、nylon、emily、strat（五个拾音器全部），或 all
node tools/build-bank.mjs steel --codec opus   # 小文件，用于放到网上
node tools/check-bank.mjs bank/steel      # 按 bank.json 检查每个文件
node tools/test-fingering.mjs             # 和弦按法和指法
node tools/headless.mjs selftest emily    # 离线渲染这把吉他并测量
```

需要 Node 和 ffmpeg。检查会测量音高、电平和时间，但没法判断好不好听；那要靠耳朵。

## 采样与署名

- **Steel**：Meta Steel Guitar，来自 [Meta open sound](https://github.com/facebookincubator/Meta-open-sound)，CC0 1.0。
- **Nylon**：[University of Iowa Musical Instrument Samples](https://theremin.music.uiowa.edu/MISguitar.html)，吉他（Raimundo 118）。可无限制地用于任何项目。
- **Strat**：EGFxSet（清音），作者 Hegel Pedroza、Gerardo Meza 和 Iran R. Roman，[doi:10.5281/zenodo.7044411](https://doi.org/10.5281/zenodo.7044411)，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。这里做过的改动：裁剪、部分还原淡出、按测量结果统一电平和调音、转成 FLAC。无论 Strat 音色库用在哪里，包括插件里，都必须保留这条署名。
- **Emily**：[Karoryfer Emilyguitar](https://github.com/sfzinstruments/karoryfer.emilyguitar)，由 D. Smolken 演奏，CC0 1.0。

## 许可

代码（页面、引擎、工具和 `vst3/` 里的插件）使用 MIT 许可，见 `LICENSE`。`bank/` 里的采样保留各自的许可，见上方列表；它们都不要求支付版税。用 Knifty Guitar 做的音乐归你所有，无需支付任何费用；使用 Strat 时，凡是列出署名的地方，请注明 EGFxSet。

`vst3/` 中来自他人的部分：David Reid 的 dr_flac（公有领域或 MIT-0），在 `third_party/` 中；构建时还用到 Steinberg 的 VST3 SDK（MIT）和微软的 WebView2 SDK（BSD），两者不包含在本仓库中。VST 是 Steinberg Media Technologies GmbH 的注册商标。
