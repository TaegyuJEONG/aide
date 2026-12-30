# Aide

[![Watch the Aide demo](https://img.youtube.com/vi/quUyk3iAiGg/hqdefault.jpg)](https://youtu.be/quUyk3iAiGg)

[Watch the demo](https://youtu.be/quUyk3iAiGg) · [aide.surf](https://aide.surf)

Aide is a voice partner for your Mac. Hold the right Command key, talk, and Aide sees your screen, remembers your
work, and does it through Claude Code.

- **Talk:** hold the right Command key. Your words show live, Aide answers out loud, and its circle shows what it is doing.
- **Work in sessions:** each piece of work is a Claude Code session with a one-line journal entry, so "continue" picks up where you left off. Each project keeps its own memory.
- **See and act:** Aide reads your screen and does web work in background tabs of its own Chrome, not in yours.
- **Safe by default:** nothing is sent, posted or submitted without your plain "yes", and Aide never pays for anything.
- **Command Center:** a local page with your work as cards. Settings holds your memory, projects, skills and data sources.

This version is English only.

## What you need

- A Mac with Apple Silicon (M1 or newer)
- [Claude Code](https://claude.com/claude-code), signed in once: either the terminal version or the one in the
  Claude desktop app (its Code tab). The installer finds either.
- Apple's command line tools (they come with `git`; if missing: `xcode-select --install`)
- An internet connection: the installer downloads about 2 GB (its own Node and Python, and a speech model)
- About 5 GB of free disk space
- Google Chrome is optional: without it Aide still reads web pages, but does not open them in its own Chrome

The installer checks all of this first, before it downloads anything, and lists every problem at once.

## Install

### From the Claude desktop app

Open the Code tab, start a new session (No folder is fine), and paste this:

```text
Install Aide for me: run `git clone https://github.com/TaegyuJEONG/aide.git ~/aide && bash ~/aide/install/install.sh` in the terminal. If the installer lists problems, tell me each one in plain words and what I should do, then stop. Do not change anything else on my Mac.
```

### From a terminal

```sh
git clone https://github.com/TaegyuJEONG/aide.git aide
cd aide
bash install/install.sh
```

Command Center opens at the welcome page when it is done. There Aide asks your name and the permissions it needs, shows
how it works on a made-up example (nothing is sent, and nothing of the example stays), and then you pick your first
project. Aide comes with no project of its own.

Your Mac may show notices about python and Node.js running in the background. They are parts of Aide. You can turn them off in Login Items, but Aide needs them to work.

On first use macOS asks for the microphone, speech recognition, screen recording and accessibility, for the app named Aide.

## Where things live

- The code is the folder you cloned. Aide never writes to its tracked files, so `git pull` never clashes.
- Your data lives in `~/.aide`: journal, memory, history, screenshots, settings and Aide's own Chrome profile.
  `~/.aide/VERSION` records the layout of that folder.
- Aide's own Node, Python and speech model live in `.runtime/` inside the code folder (ignored by git).

## Update

```sh
cd aide
git pull
bash install/install.sh
```

## Remove

```sh
bash install/uninstall.sh
```

This removes the background services, the Aide app and the talk-key mapping. Your data in `~/.aide` and the cloned
folder stay; delete them yourself if you want them gone. The certificate the installer made to sign the app stays too, so a
later install keeps the same macOS switches; it is in `~/Library/Application Support/AideSigning`.

## License

[FSL-1.1-ALv2](LICENSE.md): you can use, change and share Aide, but not sell a competing product with it. Each
version becomes Apache 2.0 two years after its release.
