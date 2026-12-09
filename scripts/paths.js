// build-time code
// Paths shared by the build scripts

const path = require("path");

const root = path.join(__dirname, "..");

// The library source (a checkout of library-vr). Default: the git submodule.
// To build against another checkout: LIBRARY_DIR=../library-vr npm run build
const libraryDir = path.resolve(root, process.env.LIBRARY_DIR || "src/library");

module.exports = {
  root,
  libraryDir,
  // generated, not tracked (see .gitignore)
  stagingDir: path.join(root, "build"),
  resourcesDir: path.join(root, "src-tauri", "resources", "library"),
  binariesDir: path.join(root, "src-tauri", "binaries")
};
