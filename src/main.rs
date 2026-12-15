#![cfg_attr(all(windows, not(feature = "smoke")), windows_subsystem = "windows")]

#[cfg(not(windows))]
fn main() {
    eprintln!(
        "The desktop UI currently targets Windows. Run cargo test --lib to test the DSP engine."
    );
}

#[cfg(windows)]
mod desktop {
    use std::{
        env,
        path::PathBuf,
        sync::{
            atomic::{AtomicBool, AtomicU32, Ordering},
            Arc, Mutex,
        },
        thread,
    };
    use tao::{
        dpi::LogicalSize,
        event::{Event, WindowEvent},
        event_loop::{ControlFlow, EventLoopBuilder},
        platform::windows::{IconExtWindows, WindowBuilderExtWindows},
        window::{Icon, Theme, WindowBuilder},
    };
    use wry::{
        http::{Request, Response},
        RequestAsyncResponder, WebContext, WebViewBuilder, WebViewBuilderExtWindows,
    };
    const PAGE: &str = include_str!("../Phonalyze.html");
    const ORIGIN: &str = "https://phonalyze.localhost/";

    struct Job {
        id: u64,
        done: AtomicU32,
        cancelled: AtomicBool,
    }
    type Active = Arc<Mutex<Option<Arc<Job>>>>;

    fn reply(
        res: RequestAsyncResponder,
        status: u16,
        content_type: &str,
        data: impl Into<Vec<u8>>,
    ) {
        let resp=Response::builder().status(status)
        .header("Content-Type",content_type).header("Cache-Control","no-store")
        .header("X-Content-Type-Options","nosniff")
        .header("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:; connect-src 'self'; img-src data: blob:; media-src blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        .body(data.into()).unwrap();
        res.respond(resp);
    }
    fn handle(req: Request<Vec<u8>>, resp: RequestAsyncResponder, active: Active, home: PathBuf) {
        let path = req.uri().path();
        let plain = "text/plain; charset=utf-8";
        if path == "/" && req.method() == "GET" {
            return reply(resp, 200, "text/html; charset=utf-8", PAGE);
        }
        // Wry intercepts requests inside this one WebView. No listening TCP port.
        let parts: Vec<_> = path.split('/').collect();
        if parts.get(1) != Some(&"engine") || req.headers().get("x-phonalyze").is_none() {
            return reply(resp, 404, plain, "Not found");
        }
        let id = parts
            .get(3)
            .and_then(|val| val.parse::<u64>().ok())
            .unwrap_or(0);
        match parts.get(2).copied() {
            Some("install") if req.method() == "POST" => {
                static BUSY: AtomicBool = AtomicBool::new(false);
                if BUSY.swap(true, Ordering::AcqRel) {
                    return reply(resp, 409, plain, "正在下载模型");
                }
                thread::spawn(move || {
                    let result = phonalyze::mdx::install(&home);
                    BUSY.store(false, Ordering::Release);
                    match result {
                        Ok(()) => reply(resp, 200, plain, "ok"),
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            Some("status") | Some("cancel") => {
                let state = active.lock().unwrap();
                if let Some(job) = state.as_ref().filter(|job| job.id == id) {
                    if parts[2] == "cancel" {
                        job.cancelled.store(true, Ordering::Relaxed);
                    }
                    reply(
                        resp,
                        200,
                        plain,
                        job.done.load(Ordering::Relaxed).to_string(),
                    )
                } else {
                    reply(resp, 200, plain, "0")
                }
            }
            Some("analyze") if parts.len() == 7 && id != 0 && req.method() == "POST" => {
                let job = Arc::new(Job {
                    id,
                    done: AtomicU32::new(0),
                    cancelled: AtomicBool::new(false),
                });
                {
                    let mut state = active.lock().unwrap();
                    if state.is_some() {
                        return reply(resp, 409, plain, "已有分析任务运行中");
                    }
                    *state = Some(job.clone());
                }
                let mode = parts[4].to_owned();
                let rate = parts[5].parse().unwrap_or(0);
                let channels = parts[6].parse().unwrap_or(0);
                let body = req.into_body();
                thread::spawn(move || {
                    let output = std::panic::catch_unwind(|| {
                        phonalyze::process(&home, &mode, rate, channels, body, &mut |v| {
                            job.done.store((v * 1000.) as u32, Ordering::Relaxed);
                            !job.cancelled.load(Ordering::Relaxed)
                        })
                    })
                    .unwrap_or_else(|_| {
                        Err("本地分析引擎异常，请检查运行库或切换到快速分离".to_string())
                    });
                    active.lock().unwrap().take();
                    match output {
                        Ok(data) => reply(resp, 200, "application/octet-stream", data),
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            _ => reply(resp, 404, plain, "Not found"),
        }
    }
    pub fn run() -> Result<(), Box<dyn std::error::Error>> {
        let home = env::current_exe()?.parent().unwrap().to_owned();
        let data = PathBuf::from(
            env::var_os("LOCALAPPDATA").unwrap_or_else(|| env::temp_dir().into_os_string()),
        )
        .join("Phonalyze");
        let profile = if cfg!(feature = "smoke") {
            env::temp_dir().join(format!("Phonalyze-test-{}", std::process::id()))
        } else {
            data.join("WebView")
        };
        #[cfg(feature = "smoke")]
        let csv = profile.join("analysis.csv");
        let mut context = WebContext::new(Some(profile));
        let threads = thread::available_parallelism()
            .map_or(2, usize::from)
            .saturating_sub(1)
            .clamp(1, 8);
        let _ = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .build_global();
        let event_loop = EventLoopBuilder::<String>::with_user_event().build();
        let icon = Icon::from_resource(1, None).ok();
        let minimum = LogicalSize::new(860u32, 640u32);
        let normal = LogicalSize::new(1440u32, 860u32);
        let initial = event_loop.primary_monitor().map_or(normal, |monitor| {
            // Convert before clamping: at 150% scaling a 1920 px display has
            // 1280 logical pixels. Leave room for borders, title bar and taskbar.
            let screen = monitor.size().to_logical::<u32>(monitor.scale_factor());
            LogicalSize::new(
                screen
                    .width
                    .saturating_sub(64)
                    .clamp(minimum.width, normal.width),
                screen
                    .height
                    .saturating_sub(96)
                    .clamp(minimum.height, normal.height),
            )
        });
        let window = WindowBuilder::new()
            .with_title("Phonalyze  ·  音高工作台")
            .with_theme(Some(Theme::Dark))
            .with_window_icon(icon.clone())
            .with_taskbar_icon(icon)
            .with_inner_size(initial)
            .with_min_inner_size(minimum)
            .with_visible(!cfg!(feature = "smoke"))
            .build(&event_loop)?;
        let state: Active = Default::default();
        let init = format!(
            "window.phonalyzeDesktop=Object.freeze({{version:'{}',mdx:{},threads:{}}});",
            env!("CARGO_PKG_VERSION"),
            phonalyze::mdx::available(&home),
            threads
        );
        let builder = WebViewBuilder::new_with_web_context(&mut context)
            .with_https_scheme(true)
            .with_background_color((16, 17, 22, 255))
            .with_initialization_script(init)
            .with_url("phonalyze://localhost/")
            .with_navigation_handler(|url| url == ORIGIN || url == "phonalyze://localhost/")
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .with_autoplay(true)
            .with_asynchronous_custom_protocol("phonalyze".into(), move |_, req, resp| {
                handle(req, resp, state.clone(), home.clone())
            });
        #[cfg(feature = "smoke")]
        let builder = {
            let proxy = event_loop.create_proxy();
            let timer = proxy.clone();
            let downloads = proxy.clone();
            thread::spawn(move || {
                thread::sleep(std::time::Duration::from_secs(150));
                let _ = timer.send_event("FAIL timeout".into());
            });
            builder
                .with_initialization_script(include_str!("../tests/webview-smoke.js"))
                .with_download_started_handler(move |_, destination| {
                    destination.clone_from(&csv);
                    true
                })
                .with_download_completed_handler(move |_, path, success| {
                    let valid = success
                        && path
                            .and_then(|p| std::fs::read_to_string(p).ok())
                            .is_some_and(|s| s.contains("基频(Hz)") && s.contains("A4"));
                    let result = if valid {
                        "CSV saved"
                    } else {
                        "FAIL CSV export"
                    };
                    let _ = downloads.send_event(result.into());
                })
                .with_ipc_handler(move |msg| {
                    let _ = proxy.send_event(msg.into_body());
                })
        };
        let _webview = builder.build(&window)?;
        #[cfg(feature = "smoke")]
        let mut checks = (false, false);
        event_loop.run(move |event, _, flow| {
            *flow = ControlFlow::Wait;
            match event {
                Event::WindowEvent {
                    event: WindowEvent::CloseRequested,
                    ..
                } => *flow = ControlFlow::Exit,
                #[cfg(feature = "smoke")]
                Event::UserEvent(msg) => {
                    println!("{msg}");
                    if msg.starts_with("FAIL") {
                        std::process::exit(1);
                    }
                    checks.0 |= msg == "OK";
                    checks.1 |= msg == "CSV saved";
                    if checks.0 && checks.1 {
                        *flow = ControlFlow::Exit;
                    }
                }
                _ => (),
            }
        })
    }
}
#[cfg(all(windows, not(feature = "smoke")))]
fn startup_error(error: &dyn std::error::Error) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            owner: *mut std::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            style: u32,
        ) -> i32;
    }
    const MB_ICONERROR: u32 = 0x10;
    let message = format!(
        "请检查 Microsoft Edge WebView2 运行时是否已安装，必要时修复或重新安装后重试。\n\n{error}"
    );
    let text: Vec<_> = message.encode_utf16().chain([0]).collect();
    let title: Vec<_> = "Phonalyze 无法启动".encode_utf16().chain([0]).collect();
    // SAFETY: Both UTF-16 buffers are NUL-terminated and remain alive
    // through this synchronous call. A parentless message box is valid.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_ICONERROR,
        );
    }
}

#[cfg(windows)]
fn main() {
    if let Err(e) = desktop::run() {
        #[cfg(feature = "smoke")]
        eprintln!("Phonalyze: {e}");
        #[cfg(not(feature = "smoke"))]
        startup_error(e.as_ref());
        std::process::exit(1);
    }
}
