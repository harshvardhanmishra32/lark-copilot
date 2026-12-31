<p align="center"><img src="build/icon.png" width="96" alt="Lark Copilot"></p>
<h1 align="center">Lark Copilot</h1>
<p align="center">Practice interviews, follow live conversations and review your answers on macOS.</p>
<p align="center"><a href="https://github.com/harshvardhanmishra32/lark-copilot/releases"><strong>Download for Apple silicon</strong></a> · <a href="#first-session">First session</a> · <a href="#privacy">Privacy</a> · <a href="#development">Build from source</a></p>

![A live session showing a question about payment retries and a sample answer about idempotency](docs/screenshots/live.png)

Lark puts the transcript and suggested answers side by side. Ask a typed question, request an answer from the transcript, or enable automatic answers. Switch to the compact overlay when you need more room for your work.

## Install on Mac

1. Open [Releases](https://github.com/harshvardhanmishra32/lark-copilot/releases) and download **Lark-Copilot-arm64.dmg** for an Apple silicon Mac. The source archives contain code only.
2. Open the disk image, drag **Lark Copilot** to **Applications**, then eject the image.
3. Launch the app and open **Settings → AI**. You supply your own API keys. Providers may charge for requests.

> This community build is ad-hoc signed and has no Apple notarization. Gatekeeper may block it. If that happens, review the source and build locally. Keep macOS security protections enabled.

To check the download, save the matching .sha256 file next to the DMG and run `shasum -a 256 -c Lark-Copilot-arm64.dmg.sha256` in that folder.

## First session

**Choose your model.** Under **Providers / API Keys and Models**, save a key and check the active answer provider and model. Choose from Google Gemini, NVIDIA, OpenRouter, OpenAI, Anthropic, Grok (xAI) and Groq. Model access depends on your account. Existing sessions keep their provider, so start a new session after switching.

![Settings with the NVIDIA model selector and an empty API key field](docs/screenshots/providers.png)

**Try a typed question first.** Choose **Create**, enter a role and start a session with both audio sources off. Try “How would you prevent a retry from charging a customer twice?” Look for the model name above the answer. Responses stream when supported.

**Add audio when needed.** Gemini Live transcription requires its own Gemini key and consent when using another answer provider. In macOS **System Settings → Privacy & Security**, allow **Microphone** for your voice and **Screen & System Audio Recording** for meeting audio or screenshots. Quit and reopen Lark after changing permissions.

## Mock interviews

Choose a target role, difficulty and question count. Practice behavioral, technical, system design or coding questions, then review follow-ups and feedback. Add a résumé or job description in **Documents** for context. Revisit saved sessions in **History**.

![Mock interview setup with a senior engineering role and five questions](docs/screenshots/mock.png)

_All screenshots show the desktop app with synthetic examples. The sample answer was staged for illustration._

## Privacy

- Sessions are stored locally. Saved API keys use Electron safeStorage backed by the macOS Keychain. Never share keys, local profiles or .env files.
- AI processing uses network services. The answer provider can receive questions, recent conversation and written context. Gemini can process audio, screenshots and document context. Review your document library before starting, as Gemini can use library content even without a specific selection.
- Obtain permission before capturing conversations or screens. Follow meeting and interview rules. Test screen sharing independently, as overlay protection varies by capture method.
- Verify important answers. Model accuracy, latency and availability vary. The Swift speech experiments in this repository are separate from the desktop provider menu.

## Development

Use macOS, Node.js 24 and npm. The desktop app uses Electron, React, TypeScript and Vite.

```sh
git clone https://github.com/harshvardhanmishra32/lark-copilot.git
cd lark-copilot
npm ci
node node_modules/electron/install.js
npm run dev:desktop
```

Run type checks and unit tests, then create a local Apple silicon build with Xcode Command Line Tools installed.

```sh
npm run typecheck
npm test
CSC_IDENTITY_AUTO_DISCOVERY=false LARK_LOCAL_ADHOC=1 npm run build:mac -- dir --arm64 --publish never
node scripts/verify-mac.cjs
```

The app appears in `release-final/mac-arm64/`. See [the release workflow](.github/workflows/mac.yml) for disk image creation and checksums.

| Directory | Contents |
| --- | --- |
| [electron](electron) | Desktop windows, permissions, local storage and IPC |
| [src](src) | Session views, audio handling and AI integrations |
| [tests](tests) | Regression tests |
| [scripts](scripts) | Packaging checks, experiments and desktop test utilities |

[Report a problem](https://github.com/harshvardhanmishra32/lark-copilot/issues) with the app version, macOS version, provider, model and steps to reproduce. Remove personal information and credentials first.
