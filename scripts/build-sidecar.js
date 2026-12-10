// build-time code
// Build the sidecar: a single executable (Node single-executable application)
// with the library server inside. Steps:
//   1. copy server.js and the local files it requires from LIBRARY_DIR into build/
//      (so its dependencies resolve from this project's node_modules, not from the library's)
//   2. bundle them with sidecar/entry.js using esbuild
//   3. inject the bundle into a copy of the node binary (`node --build-sea`)
// Output: src-tauri/binaries/mylibrary-server-<target triple>, the name Tauri's externalBin needs.

const fs = require("fs");
const path = require("path");
const {execFileSync} = require("child_process");
const crypto = require("crypto");
const esbuild = require("esbuild");
const {root, libraryDir, stagingDir, binariesDir} = require("./paths.js");

const TARGET = "aarch64-apple-darwin"; // the old Electron build was darwin/arm64 only
if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error("Only darwin/arm64 is supported.");
  process.exit(1);
}

const srcDir = path.join(stagingDir, "server-src");
fs.rmSync(stagingDir, {recursive: true, force: true});
fs.mkdirSync(srcDir, {recursive: true});
fs.mkdirSync(binariesDir, {recursive: true});

// 1. server.js and the relative requires, recursively
const copied = new Set();
const copyWithDeps = (file) => {
  if (copied.has(file)) {
    return;
  }
  copied.add(file);
  const code = fs.readFileSync(path.join(libraryDir, file), "utf8");
  fs.writeFileSync(path.join(srcDir, file), code);
  for (const m of code.matchAll(/require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g)) {
    copyWithDeps(m[1]);
  }
};
copyWithDeps("server.js");
copyWithDeps("identify_worker.js"); // run by entry.js when the server starts itself as the file reader
fs.copyFileSync(path.join(root, "sidecar", "entry.js"), path.join(srcDir, "entry.js"));
console.log("Server files:", [...copied].join(", "));

// 2. bundle
// live-server reads injected.html from its own folder, which does not exist in a
// single executable: inline the file at bundle time.
const inlineLiveServerAssets = {
  name: "inline-live-server-assets",
  setup(build) {
    build.onLoad({filter: /live-server[\\/]index\.js$/}, (args) => {
      const code = fs.readFileSync(args.path, "utf8");
      const html = fs.readFileSync(path.join(path.dirname(args.path), "injected.html"), "utf8");
      const needle = 'fs.readFileSync(path.join(__dirname, "injected.html"), "utf8")';
      if (!code.includes(needle)) {
        throw new Error("live-server changed: update inlineLiveServerAssets in build-sidecar.js");
      }

      return {contents: code.replace(needle, JSON.stringify(html)), loader: "js", resolveDir: path.dirname(args.path)};
    });
  }
};

const bundle = path.join(stagingDir, "sidecar.cjs");

const bundleIt = () => esbuild.build({
  plugins: [inlineLiveServerAssets],
  entryPoints: [path.join(srcDir, "entry.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  outfile: bundle,
  // optional or unused dependencies of live-server, mongodb and pdfjs-dist (canvas: drawing pages, not needed for text), never loaded at runtime (checked by running the sidecar)
  external: ["fsevents", "canvas", "emitter", "passport", "http-proxy", "kerberos", "@mongodb-js/zstd", "@aws-sdk/credential-providers", "gcp-metadata", "snappy", "socks", "mongodb-client-encryption"],
  logLevel: "warning"
});

// 3. single executable. Needs a node binary built with single-executable support
// and without external libraries. The one from Homebrew is neither (it links to
// Homebrew's libnode.dylib and answers "Single executable application is disabled").
// Use SEA_NODE=/path/to/node, or else the official binary of the same version as
// the node running this script, downloaded once from nodejs.org, checked against
// the published SHA-256 and cached in .cache/.
const getSeaNode = async () => {
  if (process.env.SEA_NODE) {
    return process.env.SEA_NODE;
  }
  const version = process.version;
  const name = `node-${version}-darwin-arm64`;
  const dir = path.join(root, ".cache", name);
  const bin = path.join(dir, name, "bin", "node");
  if (fs.existsSync(bin)) {
    return bin;
  }
  const base = `https://nodejs.org/dist/${version}`;
  console.log(`Downloading ${name} from nodejs.org`);
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const line = sums.split("\n").find((l) => l.endsWith(`${name}.tar.gz`));
  const data = Buffer.from(await (await fetch(`${base}/${name}.tar.gz`)).arrayBuffer());
  if (!line || crypto.createHash("sha256").update(data).digest("hex") !== line.split(/\s+/)[0]) {
    throw new Error(`SHA-256 check failed for ${name}.tar.gz`);
  }
  fs.mkdirSync(dir, {recursive: true});
  const tgz = path.join(dir, `${name}.tar.gz`);
  fs.writeFileSync(tgz, data);
  execFileSync("tar", ["-xzf", tgz, "-C", dir, `${name}/bin/node`]);

  return bin;
};

const main = async () => {
  await bundleIt();
  console.log("Bundle:", bundle, `(${(fs.statSync(bundle).size / 1e6).toFixed(1)} MB)`);
  if (process.argv.includes("--bundle-only")) {
    return;
  }
  const node = await getSeaNode();
  const seaConfig = path.join(stagingDir, "sea-config.json");
  const out = path.join(binariesDir, `mylibrary-server-${TARGET}`);
  fs.rmSync(out, {force: true});
  fs.writeFileSync(seaConfig, JSON.stringify({
    main: bundle,
    output: out,
    disableExperimentalSEAWarning: true,
    useCodeCache: false
  }));
  execFileSync(node, ["--build-sea", seaConfig], {stdio: "inherit"});
  // the injected binary has an invalid signature; arm64 macOS needs at least an ad-hoc one
  execFileSync("codesign", ["--force", "--sign", "-", out], {stdio: "inherit"});
  console.log(`Sidecar: ${out} (${(fs.statSync(out).size / 1e6).toFixed(0)} MB)`);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
