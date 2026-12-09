// A window around the library server.
//
// The server is library-vr's `server.js`, packaged as a sidecar executable (see
// scripts/build-sidecar.js). This code starts it on a free loopback port, waits
// until it answers, and then points the window at it. If it does not start, the
// window shows its last log lines instead. The sidecar is stopped on exit. If this
// process dies without exiting cleanly, the sidecar notices that its stdin
// (a pipe held by this process) was closed and exits by itself.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const HOST: &str = "127.0.0.1";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const LOG_LINES: usize = 40;

struct Sidecar {
    child: Mutex<Option<Child>>,
}

fn free_port() -> std::io::Result<u16> {
    // bind to port 0, let the system choose, and release it for the sidecar
    Ok(TcpListener::bind((HOST, 0))?.local_addr()?.port())
}

// true if the server answers 200 to GET /list.html
fn server_ready(port: u16) -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(
        &format!("{HOST}:{port}").parse().unwrap(),
        Duration::from_millis(500),
    ) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = format!("GET /list.html HTTP/1.0\r\nHost: {HOST}:{port}\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 12];
    stream.read_exact(&mut head).is_ok() && (&head == b"HTTP/1.1 200" || &head == b"HTTP/1.0 200")
}

// Keep the last lines of a stream of the sidecar, and echo them to our stderr
fn collect_log<R: Read + Send + 'static>(stream: R, log: Arc<Mutex<VecDeque<String>>>) {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
            eprintln!("[server] {line}");
            let mut log = log.lock().unwrap();
            if log.len() == LOG_LINES {
                log.pop_front();
            }
            log.push_back(line);
        }
    });
}

fn show_error(window: &WebviewWindow, reason: &str, log: &Mutex<VecDeque<String>>) {
    let text = log.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
    // the loading page may not have finished loading yet: retry until it has
    let script = format!(
        "(function f() {{ if (window.showError) {{ showError({}, {}); }} else {{ setTimeout(f, 100); }} }})()",
        serde_json::to_string(reason).unwrap(),
        serde_json::to_string(&text).unwrap()
    );
    let _ = window.eval(&script);
}

// Folder with the client files: a Tauri resource (in a development run, it is
// copied next to the executable, and as a last resort it is the source folder)
fn library_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates = vec![];
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("library"));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())) {
        candidates.push(dir.join("library"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("library"));
    candidates.into_iter().find(|p| p.join("list.html").exists())
}

// Start the sidecar. Returns the port, or the reason why it did not start.
fn start_sidecar(
    app: &tauri::AppHandle,
    log: &Arc<Mutex<VecDeque<String>>>,
) -> Result<u16, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let sidecar = exe.parent().ok_or("no executable folder")?.join("mylibrary-server");
    let root = library_root(app).ok_or("The client files (resource folder `library`) were not found")?;
    let port = free_port().map_err(|e| format!("No free port: {e}"))?;

    let mut child = Command::new(&sidecar)
        .env("HOST", HOST)
        .env("PORT", port.to_string())
        .env("LIBRARY_ROOT", &root)
        // piped and kept open: closing it tells the sidecar to exit
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", sidecar.display()))?;
    collect_log(child.stdout.take().unwrap(), log.clone());
    collect_log(child.stderr.take().unwrap(), log.clone());
    app.state::<Sidecar>().child.lock().unwrap().replace(child);

    let start = Instant::now();
    loop {
        if server_ready(port) {
            return Ok(port);
        }
        if let Some(child) = app.state::<Sidecar>().child.lock().unwrap().as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                // let the log readers catch the last lines
                thread::sleep(Duration::from_millis(200));
                return Err(format!("The server exited at startup ({status})"));
            }
        }
        if start.elapsed() > STARTUP_TIMEOUT {
            return Err(format!("The server did not answer on port {port} within {} s", STARTUP_TIMEOUT.as_secs()));
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn stop_sidecar(app: &tauri::AppHandle) {
    if let Some(mut child) = app.state::<Sidecar>().child.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

// Open a url in the system browser (only http and https)
fn open_in_browser(url: &str) {
    if url.starts_with("http://") || url.starts_with("https://") {
        let _ = Command::new("open").arg(url).spawn();
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(Sidecar { child: Mutex::new(None) })
        .setup(|app| {
            let port = Arc::new(AtomicU16::new(0));
            let counter = Arc::new(AtomicUsize::new(0));
            // address of a book -> label of the window showing it, so a book is opened once
            let open_books: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
            let handle = app.handle().clone();
            let port_for_windows = port.clone();

            // The library opens books with window.open (list.js): make that a new
            // window of the app when it is the library's own page, and anything
            // else (a link to another site) is opened in the system browser.
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("mylibrary")
                .inner_size(1400.0, 700.0)
                .on_new_window(move |url, features| {
                    let ours = url.host_str() == Some(HOST)
                        && url.port() == Some(port_for_windows.load(Ordering::SeqCst));
                    if !ours {
                        open_in_browser(url.as_str());
                        return NewWindowResponse::Deny;
                    }
                    // the same book again: bring its window forward instead of opening a second one
                    let mut books = open_books.lock().unwrap();
                    if let Some(existing) = books.get(url.as_str()).and_then(|l| handle.get_webview_window(l)) {
                        let _ = existing.unminimize();
                        let _ = existing.show();
                        let _ = existing.set_focus();
                        return NewWindowResponse::Deny;
                    }
                    let n = counter.fetch_add(1, Ordering::SeqCst);
                    let label = format!("viewer-{n}");
                    let mut builder = WebviewWindowBuilder::new(&handle, label.clone(), WebviewUrl::External("about:blank".parse().unwrap()))
                        .window_features(features)
                        .title("Opening book")
                        .inner_size(900.0, 760.0)
                        .min_inner_size(560.0, 480.0)
                        // the reader's paper colour, so there is no white flash while it loads
                        .background_color(tauri::window::Color(228, 233, 237, 255))
                        // the window carries the title of the book, which the reader sets as the page title
                        .on_document_title_changed(|window, title| {
                            let _ = window.set_title(&title);
                        });
                    // cascade from the main window, so stacked windows do not hide each other
                    let shift = 40.0 + (n % 8) as f64 * 24.0;
                    builder = match handle.get_webview_window("main").and_then(|m| {
                        let scale = m.scale_factor().ok()?;
                        let pos = m.outer_position().ok()?;
                        Some((pos.x as f64 / scale + shift, pos.y as f64 / scale + shift))
                    }) {
                        Some((x, y)) => builder.position(x, y),
                        None => builder.center(),
                    };
                    let built = builder.build();
                    match built {
                        Ok(window) => {
                            books.insert(url.as_str().to_string(), label);
                            NewWindowResponse::Create { window }
                        }
                        Err(err) => {
                            eprintln!("Could not open a window: {err}");
                            NewWindowResponse::Deny
                        }
                    }
                })
                .build()?;

            let handle = app.handle().clone();
            thread::spawn(move || {
                let log = Arc::new(Mutex::new(VecDeque::new()));
                match start_sidecar(&handle, &log) {
                    Ok(p) => {
                        port.store(p, Ordering::SeqCst);
                        let url = format!("http://{HOST}:{p}/list.html");
                        eprintln!("Library at {url}");
                        let _ = window.eval(&format!("location.replace({})", serde_json::to_string(&url).unwrap()));
                    }
                    Err(reason) => {
                        eprintln!("{reason}");
                        stop_sidecar(&handle);
                        show_error(&window, &reason, &log);
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_sidecar(handle);
        }
    });
}
