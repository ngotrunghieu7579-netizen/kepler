# Memento desktop

The product is Memento. Keep the existing Kepler data folder, Electron profile, app ID, kepler command and KEPLER_* variables for compatibility.

Use the existing checkout for development, builds, tests and previews. Preserve unrelated edits before switching branches. Keep development data and agent profiles isolated from the installed app. Check the actual pull request head before building.

Follow [AGENT.md](./AGENT.md) for the 99% Linear visual similarity target and review checklist.

Use [AGENT.md](AGENT.md) for workspace behaviour, compatibility, verification and release checks. The current desktop opens on All projects. See [Appearance](docs/specs/2026-12-20-appearance-design.md) for theme and zoom behaviour.

Optional: for caller and impact questions you may use [Graphify](https://github.com/Graphify-Labs/graphify) if the `graphify` command is installed (`graphify callers NAME`, `graphify tests NAME`). Build its local graph with `graphify extract . --code-only`. Searching and reading files directly is just as good.
