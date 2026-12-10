// sidecar/entry.js
// server-side code
// Entry point of the sidecar: the library server for the desktop app.
// Started by the Tauri shell (src-tauri/src/lib.rs), which sets:
//   HOST, PORT   address to listen on (plain http, loopback)
//   LIBRARY_ROOT folder with the client files (a Tauri resource)
//   MONGO_URL, MONGO_DB_NAME (optional, as for library-vr)
// The server itself is library-vr's server.js, copied here at build time.

// identify.js starts this executable again to read one book file (ISBNs, DOIs) in a separate, limited process
if (process.env.LIBRARY_ROLE === "identify-worker") {
  require("./identify_worker.js");
} else {
  startSidecar();
}

function startSidecar() {
  const {startServer} = require("./server.js");

  startServer({
    host: process.env.HOST || "127.0.0.1",
    port: Number(process.env.PORT),
    root: process.env.LIBRARY_ROOT,
    noBrowser: true
  });

  // The shell keeps our stdin open. If it closes, the shell is gone (it may have
  // crashed): do not stay behind holding the port.
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("error", () => process.exit(0));
  process.stdin.resume();
}
