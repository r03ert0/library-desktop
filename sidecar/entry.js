// sidecar/entry.js
// server-side code
// Entry point of the sidecar: the library server for the desktop app.
// Started by the Tauri shell (src-tauri/src/lib.rs), which sets:
//   HOST, PORT   address to listen on (plain http, loopback)
//   LIBRARY_ROOT folder with the client files (a Tauri resource)
//   MONGO_URL, MONGO_DB_NAME (optional, as for library-vr)
// Host mode: HUB_URL, HOST_NAME, HOST_LISTED from the environment, or else from the
// settings file ~/.library/config.json (LIBRARY_CONFIG overrides the path):
//   {"hubUrl": "https://library.example.org", "hostName": "My laptop", "hostListed": false}
// An app opened from Finder has no environment, so the file is what makes it a host.
// The server itself is library-vr's server.js, copied here at build time.

// identify.js starts this executable again to read one book file (ISBNs, DOIs) in a separate, limited process
if (process.env.LIBRARY_ROLE === "identify-worker") {
  require("./identify_worker.js");
} else {
  startSidecar();
}

/**
 * Read the host settings of the desktop app. Environment variables win over the file.
 * A missing file means a purely local library; a broken one is logged and ignored.
 * @returns {object} {hubUrl} (undefined when not a host); sets HOST_NAME and HOST_LISTED for host.js
 */
function readConfig() {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const file = process.env.LIBRARY_CONFIG || path.join(os.homedir(), ".library", "config.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("not a JSON object");
    }
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.log(`config: ignoring ${file}: ${err.message}`);
    }
    config = {};
  }

  let hubUrl = process.env.HUB_URL || config.hubUrl;
  if (hubUrl) {
    try {
      const url = new URL(hubUrl);
      if (!["https:", "http:", "wss:", "ws:"].includes(url.protocol)) {
        throw new Error("not an http(s) or ws(s) address");
      }
    } catch (err) {
      console.log(`config: hubUrl ${JSON.stringify(hubUrl)} is not valid (${err.message}): not connecting to a hub`);
      hubUrl = undefined;
    }
  }
  if (!process.env.HOST_NAME && typeof config.hostName === "string" && config.hostName.trim()) {
    process.env.HOST_NAME = config.hostName.trim();
  }
  if (process.env.HOST_LISTED === undefined && config.hostListed === true) {
    process.env.HOST_LISTED = "1";
  }
  console.log(hubUrl ? `config: host of ${hubUrl}` : "config: local library only (no hubUrl)");

  return {hubUrl: hubUrl || undefined};
}

function startSidecar() {
  const {startServer} = require("./server.js");
  const {hubUrl} = readConfig();

  startServer({
    host: process.env.HOST || "127.0.0.1",
    port: Number(process.env.PORT),
    root: process.env.LIBRARY_ROOT,
    hubUrl,
    noBrowser: true
  });

  // The shell keeps our stdin open. If it closes, the shell is gone (it may have
  // crashed): do not stay behind holding the port.
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("error", () => process.exit(0));
  process.stdin.resume();
}
