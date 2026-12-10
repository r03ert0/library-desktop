# Library VR, desktop

The desktop version of `library`, using [Tauri](https://tauri.app) (v2). The app is a window around the library server: at startup it runs the server as a sidecar process on a free port of `127.0.0.1` (plain http, no certificate), waits until it answers, and shows `list.html`. If the server does not start, the window shows its last log lines. The sidecar is stopped when the app quits, and also if the app crashes.

There is one implementation of the server, `server.js` of `library-vr`. This repo only has the shell:

- `src-tauri/`: the Tauri app (Rust, `src/lib.rs`), its configuration and placeholder icons.
- `sidecar/entry.js`: entry point of the sidecar, it calls `startServer` from `server.js`.
- `scripts/prepare-library.js`: copies the client files of the library (only those the server allows in `library.js`) to `src-tauri/resources/library`.
- `scripts/build-sidecar.js`: bundles the server with esbuild and makes a single executable with Node's SEA (`node --build-sea`) in `src-tauri/binaries/`.
- `ui/index.html`: the page shown while the server starts, or if it fails.

The library code is the git submodule `src/library`. The build needs a version that has `server.js`: **bump the submodule** to a commit of `library-vr` that includes it. Until then, build from another checkout with `LIBRARY_DIR`, a path relative to this folder or absolute (default: `src/library`):

    LIBRARY_DIR=../library-vr npm run build

## Requirements

- macOS on Apple silicon (arm64), Node, Rust (`cargo`) and Xcode command line tools.
- MongoDB running at `127.0.0.1:27017`, database `library`. It is not bundled. `MONGO_URL` and `MONGO_DB_NAME` are passed on to the server if set when the app starts.
- `npm install` in this folder (build tools and the server's dependencies) and in the library folder (`three`, served to the client: `cd src/library && npm install`, or `npm install` in `LIBRARY_DIR`).
- The first `npm run build` downloads the official Node binary from nodejs.org (same version as the local node, SHA-256 checked, cached in `.cache/`), because Homebrew's node cannot be made into a single executable. To use another binary: `SEA_NODE=/path/to/node`.

## Run and build

    npm install
    npm run dev       # builds the sidecar and client files, then `tauri dev`
    npm run build     # same, then the release app

The app is `src-tauri/target/release/bundle/macos/mylibrary.app`. The sidecar and the client files are generated and not tracked (`build/`, `src-tauri/binaries/`, `src-tauri/resources/`). `npm run prepare:all` only regenerates those.

Books opened from the list (`window.open`) open in a new window of the app. Links to other sites open in the system browser.

The identifier `io.github.r03ert0.library` and the icons are placeholders. The app is not signed or notarized.

## Adding books by drag and drop

Book files dropped on the window are added by reference (the list page sends their paths to the local server; nothing is copied). The page is a remote page (the sidecar's `http://127.0.0.1:<port>`), so it needs the Tauri event API: `app.withGlobalTauri` is `true` in `tauri.conf.json`, and `capabilities/default.json` gives the `main` window `core:event:allow-listen` and `core:event:allow-unlisten` for `http://127.0.0.1:*`. The window keeps Tauri's default `dragDropEnabled`, which delivers the file paths in `tauri://drag-drop`. Not tested in the built app. The **Add books** button works without any of this.

## Sharing the library from the app (host mode)

The sidecar is the same `server.js` as `library-vr`, so the app can be the **host** of a hub (see `library-vr/Readme.md`: hub, host and tokens). To make the app a host, write `~/.library/config.json`:

    {"hubUrl": "https://library.example.org", "hostName": "My laptop", "hostListed": false}

Only `hubUrl` is required. `hostName` defaults to the computer's name, `hostListed: true` lists the host on the hub's `/hosts` page. The file is read when the app starts, so quit and reopen the app after changing it. Without the file (or without `hubUrl`) the app is a purely local library. The environment variables `HUB_URL`, `HOST_NAME` and `HOST_LISTED` win over the file (e.g. `open -n --env HUB_URL=... mylibrary.app`), and `LIBRARY_CONFIG` points to another file. The file is read by the app only, not by `library-vr`'s `npm start`: do not run both as hosts at the same time, they share the host key and would keep replacing each other's connection on the hub.

- Books are managed on the app's side only (list page for editing and removing, `import_tsv.js` for importing). The hub cannot add, edit or remove books.
- The host key is created in `~/.library/host-key.json` on first use, and the invitation tokens are made with `node tokens-cli.js` from the library folder (`src/library`), with the same `MONGO_URL` and `MONGO_DB_NAME` as the app.
- The books are visible on the hub only while the app is running.

`package-lock.json` is the valid lockfile (`yarn.lock` is from the Electron setup and is not used).
