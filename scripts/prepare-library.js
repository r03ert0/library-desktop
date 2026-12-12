// build-time code
// Copy the client files of the library into src-tauri/resources/library, which
// Tauri bundles as resources and the sidecar serves as static files.
// Only an explicit list is copied (the same one the server allows in
// library.js, `ALLOWED_FILES` and `ALLOWED_DIRS`): never certificates, personal
// book lists, .git, docs or anything else that happens to be in the folder.

const fs = require("fs");
const path = require("path");
const {libraryDir, resourcesDir} = require("./paths.js");

const FILES = [
  "index.html", "list.html", "viewer.html",
  "index.js", "list.js", "viewer.js", "books_vr.js", "room.js", "planes.js",
  "move.js", "teleport.js", "tractor.js", "ARButton.js",
  "panel.js", "keyboard_vr.js", "toolbox.js", "sections_vr.js", "selection.js", "presence_vr.js", "align_vr.js",
  "undo.js", "anchor_vr.js", "preview_vr.js", "preview_pages.js",
  "hosts.html", "hosts.js", "hosts_page.js",
  "style.css", "viewer.css", "viewer-theme.css", "viewer-frame.css"
];
const DIRS = [
  "assets", "viewer-pdf", "viewer-djvu",
  // the folder also holds ~240 MB of sample books and sources of epub.js: only the viewer is needed
  "viewer-epub/index.html", "viewer-epub/reader.js", "viewer-epub/jszip.min.js", "viewer-epub/epub.js/dist",
  "node_modules/three/build", "node_modules/three/examples/jsm"
];

// Never copied, whatever the folder contains
const isPrivate = (name) => (/\.pem$/i).test(name) || name.startsWith(".") || name.startsWith("my_book") || (/^\.env(\.|$)/i).test(name);
const filter = (src) => !isPrivate(path.basename(src));

console.log("Library source:", libraryDir);
if (!fs.existsSync(path.join(libraryDir, "server.js"))) {
  console.error(`No server.js in ${libraryDir}. The submodule is probably still pinned to an old commit: bump it, or set LIBRARY_DIR.`);
  process.exit(1);
}

fs.rmSync(resourcesDir, {recursive: true, force: true});
fs.mkdirSync(resourcesDir, {recursive: true});

let missing = 0;
for (const item of [...FILES, ...DIRS]) {
  const from = path.join(libraryDir, item);
  const to = path.join(resourcesDir, item);
  if (!fs.existsSync(from)) {
    console.error("Missing:", item);
    missing++;
    continue;
  }
  fs.mkdirSync(path.dirname(to), {recursive: true});
  fs.cpSync(from, to, {recursive: true, filter});
}
if (missing) {
  console.error(`${missing} item(s) missing. For node_modules/three, run \`npm install\` in ${libraryDir}.`);
  process.exit(1);
}
console.log("Client files copied to", resourcesDir);
