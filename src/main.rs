#![cfg_attr(all(windows, not(feature = "smoke")), windows_subsystem = "windows")]

#[cfg(not(any(windows, target_os = "macos")))]
fn main() {
    eprintln!(
        "The desktop UI currently targets Windows and macOS. Run cargo test --lib to test the DSP engine."
    );
}

#[cfg(any(windows, target_os = "macos"))]
mod aac;
#[cfg(windows)]
mod duet_sep;
#[cfg(any(windows, target_os = "macos"))]
mod export;
#[cfg(windows)]
mod fetch;
#[cfg(any(windows, target_os = "macos"))]
mod movie;
#[cfg(any(windows, target_os = "macos"))]
mod platform;

#[cfg(any(windows, target_os = "macos"))]
const MAX_CHUNK: usize = 16 * 1024 * 1024;

#[cfg(any(windows, target_os = "macos"))]
mod desktop {
    use crate::platform::{self, AppPaths};
    use std::{
        collections::HashMap,
        path::PathBuf,
        sync::{
            atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
            Arc, Mutex,
        },
        thread,
    };
    #[cfg(windows)]
    use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows};
    #[cfg(windows)]
    use tao::window::Icon;
    use tao::{
        dpi::LogicalSize,
        event::{Event, WindowEvent},
        event_loop::{ControlFlow, EventLoopBuilder},
        window::{Theme, WindowBuilder},
    };
    use wry::{
        http::{Request, Response},
        RequestAsyncResponder, WebViewBuilder,
    };
    #[cfg(windows)]
    use wry::{WebContext, WebViewBuilderExtWindows};

    const PAGE: &str = include_str!("../Phonalyze.html");
    const ORIGIN: &str = "https://phonalyze.localhost/";
    const MAX_ANALYZE_BYTES: usize = 512 * 1024 * 1024;
    const WORKLET_JS: &str = include_str!("../worklet.js");

    struct Job {
        id: u64,
        done: AtomicU32,
        cancelled: AtomicBool,
    }

    struct Upload {
        id: u64,
        mode: String,
        rate: u32,
        channels: usize,
        expected: usize,
        sequence: usize,
        bytes: Vec<u8>,
    }

    #[derive(Default)]
    struct Shared {
        #[cfg(windows)]
        draft_dir: PathBuf,
        export_dir: Mutex<Option<PathBuf>>,
        active: Mutex<Option<Arc<Job>>>,
        upload: Mutex<Option<Upload>>,
        #[cfg(windows)]
        duet_active: Mutex<Option<Arc<crate::duet_sep::DuetJob>>>,
        #[cfg(windows)]
        duet_upload: Mutex<Option<crate::duet_sep::DuetUpload>>,
        exports: Mutex<HashMap<u64, crate::export::ExportFile>>,
    }

    impl Shared {
        fn shutdown(&self) {
            let _upload = self.upload.lock().unwrap().take();
            #[cfg(windows)]
            {
                let _duet_upload = self.duet_upload.lock().unwrap().take();
                if let Some(job) = self.duet_active.lock().unwrap().as_ref() {
                    job.cancel();
                }
            }
            self.exports.lock().unwrap().clear();
            phonalyze::mdx::release_session();
        }

        fn take_upload(&self, id: u64) -> Option<Upload> {
            self.upload
                .lock()
                .unwrap()
                .take_if(|upload| upload.id == id)
        }

        fn append_upload(
            &self,
            id: u64,
            seq: usize,
            data: &[u8],
        ) -> Result<(), (u16, &'static str)> {
            let mut upload = self.upload.lock().unwrap();
            let state = upload.as_mut().ok_or((422, "分析任务已取消或结束"))?;
            if state.id != id {
                return Err((409, "分析任务不匹配"));
            }
            if seq != state.sequence
                || data.is_empty()
                || data.len() > crate::MAX_CHUNK
                || state.bytes.len().saturating_add(data.len()) > state.expected
            {
                let discarded = upload.take();
                drop(upload);
                drop(discarded);
                return Err((422, "音频传输分片不完整或超出大小限制"));
            }
            state.bytes.extend_from_slice(data);
            state.sequence += 1;
            Ok(())
        }
    }

    fn reply(
        res: RequestAsyncResponder,
        status: u16,
        content_type: &str,
        data: impl Into<Vec<u8>>,
    ) {
        let resp = Response::builder()
            .status(status)
            .header("Content-Type", content_type)
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .header(
                "Content-Security-Policy",
                "default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline'; worker-src blob:; connect-src 'self'; img-src data: blob:; media-src blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
            )
            .body(data.into())
            .unwrap();
        res.respond(resp);
    }

    #[cfg(windows)]
    fn reply_download(
        res: RequestAsyncResponder,
        content_type: &str,
        filename: &str,
        data: Vec<u8>,
    ) {
        let resp = Response::builder()
            .status(200)
            .header("Content-Type", content_type)
            .header("X-Fetch-Filename", crate::fetch::percent_encode(filename))
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .body(data)
            .unwrap();
        res.respond(resp);
    }

    fn start_analysis(
        resp: RequestAsyncResponder,
        shared: Arc<Shared>,
        home: PathBuf,
        task: Upload,
    ) {
        let plain = "text/plain; charset=utf-8";
        let job = Arc::new(Job {
            id: task.id,
            done: AtomicU32::new(0),
            cancelled: AtomicBool::new(false),
        });
        let busy = {
            let mut state = shared.active.lock().unwrap();
            if state.is_some() {
                true
            } else {
                *state = Some(job.clone());
                false
            }
        };
        if busy {
            return reply(resp, 409, plain, "已有分析任务运行中");
        }
        thread::spawn(move || {
            let output = std::panic::catch_unwind(|| {
                phonalyze::process(
                    &home,
                    &task.mode,
                    task.rate,
                    task.channels,
                    task.bytes,
                    &mut |v| {
                        job.done.store((v * 1000.) as u32, Ordering::Relaxed);
                        !job.cancelled.load(Ordering::Relaxed)
                    },
                )
            })
            .unwrap_or_else(|_| Err("本地分析引擎异常，请检查运行库或切换到快速分离".to_string()));
            shared.active.lock().unwrap().take();
            match output {
                Ok(data) => reply(resp, 200, "application/octet-stream", data),
                Err(e) => reply(resp, 422, plain, e),
            }
        });
    }

    fn handle(
        req: Request<Vec<u8>>,
        resp: RequestAsyncResponder,
        shared: Arc<Shared>,
        paths: AppPaths,
    ) {
        let path = req.uri().path();
        let plain = "text/plain; charset=utf-8";
        if path == "/" && req.method() == "GET" {
            return reply(resp, 200, "text/html; charset=utf-8", PAGE);
        }
        if path == "/engine/worklet.js" && req.method() == "GET" {
            return reply(resp, 200, "text/javascript; charset=utf-8", WORKLET_JS);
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
        let home = paths.exe_dir().to_owned();
        match parts.get(2).copied() {
            #[cfg(local_demo)]
            Some("demo") if req.method() == "GET" => {
                let (mime, bytes): (&str, &'static [u8]) = match parts.get(3).copied() {
                    Some("song") => (
                        "audio/mpeg",
                        include_bytes!(concat!(env!("PHONALYZE_DEMO_DIR"), "/song.mp3")),
                    ),
                    Some("analysis") => (
                        "application/octet-stream",
                        include_bytes!(concat!(env!("PHONALYZE_DEMO_DIR"), "/analysis.bin")),
                    ),
                    _ => return reply(resp, 404, plain, "Not found"),
                };
                thread::spawn(move || reply(resp, 200, mime, bytes));
            }
            #[cfg(windows)]
            Some("movie") if req.method() == "POST" && path == "/engine/movie/drafts-folder" => {
                thread::spawn(move || {
                    let dir = &shared.draft_dir;
                    if !dir.is_dir() {
                        return reply(resp, 404, plain, "尚未创建草稿目录，请先保存草稿");
                    }
                    match platform::open_directory(dir) {
                        Ok(()) => reply(resp, 200, plain, "ok"),
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            Some("movie") if req.method() == "POST" && path == "/engine/movie/reveal" => {
                thread::spawn(move || match crate::movie::show_folder() {
                    Ok(()) => reply(resp, 200, plain, "ok"),
                    Err(e) => reply(resp, 422, plain, e),
                });
            }
            #[cfg(target_os = "macos")]
            Some("movie")
                if req.method() == "POST" && parts.len() == 6 && parts[4].starts_with("aac-") =>
            {
                let cmd = parts[4].to_owned();
                let n = parts[5].parse().unwrap_or(usize::MAX);
                let data = req.into_body();
                thread::spawn(
                    move || match crate::movie::aac_request(id, &cmd, n, &data) {
                        Ok((mime, body)) => reply(resp, 200, mime, body),
                        Err(e) => reply(resp, 422, plain, e),
                    },
                );
            }
            Some("movie") if req.method() == "POST" && parts.len() == 6 => {
                let cmd = parts[4].to_owned();
                let n = parts[5].parse().unwrap_or(usize::MAX);
                let data = req.into_body();
                let custom = shared.export_dir.lock().unwrap().clone();
                let roots = paths.active_export_roots(custom.as_deref(), cfg!(feature = "smoke"));
                thread::spawn(
                    move || match crate::movie::request(id, &cmd, n, &data, roots) {
                        Ok(path) => reply(resp, 200, plain, path),
                        Err(e) => reply(resp, 422, plain, e),
                    },
                );
            }
            #[cfg(feature = "smoke")]
            Some("video-test") if req.method() == "GET" => {
                if let Some(file) = std::env::var_os("PHONALYZE_VIDEO_TEST") {
                    if let Ok(data) = std::fs::read(file) {
                        return reply(resp, 200, "audio/mpeg", data);
                    }
                }
                reply(resp, 404, plain, "No test audio")
            }
            Some("export") if req.method() == "GET" && path == "/engine/export/dir" => {
                let custom = shared.export_dir.lock().unwrap().clone();
                let default = paths
                    .export_roots(cfg!(feature = "smoke"))
                    .into_iter()
                    .next();
                let effective = paths
                    .active_export_roots(custom.as_deref(), cfg!(feature = "smoke"))
                    .into_iter()
                    .next();
                let body = serde_json::json!({
                    "custom": custom.map(|p| p.to_string_lossy().into_owned()),
                    "default": default.map(|p| p.to_string_lossy().into_owned()),
                    "effective": effective.map(|p| p.to_string_lossy().into_owned()),
                });
                reply(
                    resp,
                    200,
                    "application/json; charset=utf-8",
                    body.to_string(),
                );
            }
            Some("export") if req.method() == "POST" && path == "/engine/export/dir" => {
                let body = req.into_body();
                let parsed = serde_json::from_slice::<serde_json::Value>(&body).ok();
                let raw = parsed
                    .as_ref()
                    .and_then(|v| v.get("path"))
                    .and_then(|p| p.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let next = raw.map(PathBuf::from);
                if let Some(dir) = next.as_deref() {
                    if !dir.is_absolute() {
                        return reply(resp, 422, plain, "导出目录必须是完整路径");
                    }
                    if let Err(e) = std::fs::create_dir_all(dir) {
                        return reply(resp, 422, plain, format!("无法创建导出目录：{e}"));
                    }
                }
                if let Err(e) = paths.save_export_dir(next.as_deref()) {
                    return reply(resp, 422, plain, e);
                }
                *shared.export_dir.lock().unwrap() = next.clone();
                let default = paths
                    .export_roots(cfg!(feature = "smoke"))
                    .into_iter()
                    .next();
                let effective = paths
                    .active_export_roots(next.as_deref(), cfg!(feature = "smoke"))
                    .into_iter()
                    .next();
                let out = serde_json::json!({
                    "custom": next.map(|p| p.to_string_lossy().into_owned()),
                    "default": default.map(|p| p.to_string_lossy().into_owned()),
                    "effective": effective.map(|p| p.to_string_lossy().into_owned()),
                });
                reply(
                    resp,
                    200,
                    "application/json; charset=utf-8",
                    out.to_string(),
                );
            }
            Some("export") if req.method() == "POST" && path == "/engine/export/pick" => {
                let shared_pick = shared.clone();
                let paths_pick = paths.clone();
                thread::spawn(move || {
                    let initial = {
                        let custom = shared_pick.export_dir.lock().unwrap().clone();
                        custom.or_else(|| {
                            paths_pick
                                .export_roots(cfg!(feature = "smoke"))
                                .into_iter()
                                .find(|p| p.is_dir())
                        })
                    };
                    match platform::pick_directory(initial.as_deref()) {
                        Ok(Some(chosen)) => {
                            if let Err(e) = paths_pick.save_export_dir(Some(&chosen)) {
                                return reply(resp, 422, plain, e);
                            }
                            *shared_pick.export_dir.lock().unwrap() = Some(chosen.clone());
                            let default = paths_pick
                                .export_roots(cfg!(feature = "smoke"))
                                .into_iter()
                                .next();
                            let out = serde_json::json!({
                                "cancelled": false,
                                "custom": chosen.to_string_lossy().into_owned(),
                                "default": default.map(|p| p.to_string_lossy().into_owned()),
                                "effective": chosen.to_string_lossy().into_owned(),
                            });
                            reply(
                                resp,
                                200,
                                "application/json; charset=utf-8",
                                out.to_string(),
                            );
                        }
                        Ok(None) => {
                            let custom = shared_pick.export_dir.lock().unwrap().clone();
                            let default = paths_pick
                                .export_roots(cfg!(feature = "smoke"))
                                .into_iter()
                                .next();
                            let effective = paths_pick
                                .active_export_roots(custom.as_deref(), cfg!(feature = "smoke"))
                                .into_iter()
                                .next();
                            let out = serde_json::json!({
                                "cancelled": true,
                                "custom": custom.map(|p| p.to_string_lossy().into_owned()),
                                "default": default.map(|p| p.to_string_lossy().into_owned()),
                                "effective": effective.map(|p| p.to_string_lossy().into_owned()),
                            });
                            reply(
                                resp,
                                200,
                                "application/json; charset=utf-8",
                                out.to_string(),
                            );
                        }
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            Some("export") if req.method() == "POST" && path == "/engine/export/open" => {
                let custom = shared.export_dir.lock().unwrap().clone();
                let target = paths
                    .active_export_roots(custom.as_deref(), cfg!(feature = "smoke"))
                    .into_iter()
                    .next();
                thread::spawn(move || {
                    let Some(dir) = target else {
                        return reply(resp, 422, plain, "未找到可用的导出目录");
                    };
                    if let Err(e) = std::fs::create_dir_all(&dir) {
                        return reply(resp, 422, plain, format!("无法创建导出目录：{e}"));
                    }
                    match platform::open_directory(&dir) {
                        Ok(()) => reply(resp, 200, plain, "ok"),
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            Some("export") if req.method() == "POST" && parts.len() == 6 => {
                let cmd = parts[4].to_owned();
                let n = parts[5].parse().unwrap_or(usize::MAX);
                let data = req.into_body();
                let custom = shared.export_dir.lock().unwrap().clone();
                let roots = paths.active_export_roots(custom.as_deref(), cfg!(feature = "smoke"));
                thread::spawn(move || {
                    let result = crate::export::request(
                        &mut shared.exports.lock().unwrap(),
                        id,
                        &cmd,
                        n,
                        &data,
                        roots,
                    );
                    match result {
                        Ok(path) => reply(resp, 200, plain, path),
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            #[cfg(windows)]
            Some("fetch") => {
                static FETCH_BUSY: AtomicBool = AtomicBool::new(false);
                static FETCH_CANCEL: AtomicBool = AtomicBool::new(false);
                let action = parts.get(3).copied();
                let sub = parts.get(4).copied();
                let sid = parts
                    .get(5)
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                match (req.method().as_str(), action, sub) {
                    ("POST", Some("check"), None) => {
                        let body = req.into_body();
                        thread::spawn(move || {
                            let val: serde_json::Value =
                                serde_json::from_slice(&body).unwrap_or_default();
                            let status = crate::fetch::check_tools(
                                val.get("ytdlp").and_then(|v| v.as_str()),
                                val.get("ffmpeg").and_then(|v| v.as_str()),
                            );
                            let json =
                                serde_json::to_vec(&status).unwrap_or_else(|_| b"{}".to_vec());
                            reply(resp, 200, "application/json; charset=utf-8", json);
                        });
                    }
                    ("POST", Some("lyrics"), None) => {
                        let body = req.into_body();
                        thread::spawn(move || {
                            let val: serde_json::Value =
                                serde_json::from_slice(&body).unwrap_or_default();
                            let query = val.get("query").and_then(|v| v.as_str()).unwrap_or("");
                            let source =
                                val.get("source").and_then(|v| v.as_str()).unwrap_or("both");
                            match crate::fetch::search_lyrics_online(query, source) {
                                Ok(items) => {
                                    let json =
                                        serde_json::to_vec(&serde_json::json!({ "items": items }))
                                            .unwrap_or_else(|_| b"{\"items\":[]}".to_vec());
                                    reply(resp, 200, "application/json; charset=utf-8", json);
                                }
                                Err(e) => reply(resp, 422, plain, e),
                            }
                        });
                    }
                    ("POST", Some("search"), Some("start")) => {
                        let body = req.into_body();
                        let val: serde_json::Value =
                            serde_json::from_slice(&body).unwrap_or_default();
                        let query = val.get("query").and_then(|v| v.as_str()).unwrap_or("");
                        let limit =
                            val.get("limit").and_then(|v| v.as_u64()).unwrap_or(20) as usize;
                        let ytdlp = val.get("ytdlp").and_then(|v| v.as_str());
                        match crate::fetch::start_bilibili_search(query, limit, ytdlp) {
                            Ok(search_id) => {
                                let json =
                                    serde_json::to_vec(&serde_json::json!({ "id": search_id }))
                                        .unwrap_or_else(|_| b"{}".to_vec());
                                reply(resp, 200, "application/json; charset=utf-8", json);
                            }
                            Err(e) => reply(resp, 422, plain, e),
                        }
                    }
                    ("GET", Some("search"), Some("status")) => {
                        let snap = crate::fetch::search_status(sid);
                        let json = serde_json::to_vec(&snap).unwrap_or_else(|_| b"{}".to_vec());
                        reply(resp, 200, "application/json; charset=utf-8", json);
                    }
                    ("POST", Some("search"), Some("pause")) => {
                        let body = req.into_body();
                        let val: serde_json::Value =
                            serde_json::from_slice(&body).unwrap_or_default();
                        let paused = val.get("paused").and_then(|v| v.as_bool()).unwrap_or(true);
                        let snap = crate::fetch::set_search_paused(sid, paused);
                        let json = serde_json::to_vec(&snap).unwrap_or_else(|_| b"{}".to_vec());
                        reply(resp, 200, "application/json; charset=utf-8", json);
                    }
                    ("POST", Some("search"), Some("stop")) => {
                        crate::fetch::stop_search(sid);
                        reply(resp, 200, plain, "ok");
                    }
                    ("POST", Some("cancel"), None) => {
                        FETCH_CANCEL.store(true, Ordering::Relaxed);
                        reply(resp, 200, plain, "ok");
                    }
                    ("POST", Some("download"), None) => {
                        if FETCH_BUSY.swap(true, Ordering::AcqRel) {
                            return reply(resp, 409, plain, "已有在线提取任务运行中");
                        }
                        FETCH_CANCEL.store(false, Ordering::Relaxed);
                        let body = req.into_body();
                        thread::spawn(move || {
                            let val: serde_json::Value =
                                serde_json::from_slice(&body).unwrap_or_default();
                            let url = val.get("url").and_then(|v| v.as_str()).unwrap_or("");
                            let title = val.get("title").and_then(|v| v.as_str());
                            let ytdlp = val.get("ytdlp").and_then(|v| v.as_str());
                            let ffmpeg = val.get("ffmpeg").and_then(|v| v.as_str());
                            let result = crate::fetch::download_audio(
                                url,
                                title,
                                ytdlp,
                                ffmpeg,
                                &FETCH_CANCEL,
                            );
                            FETCH_BUSY.store(false, Ordering::Release);
                            match result {
                                Ok(audio) => {
                                    reply_download(resp, audio.mime, &audio.filename, audio.data)
                                }
                                Err(e) => reply(resp, 422, plain, e),
                            }
                        });
                    }
                    _ => reply(resp, 404, plain, "Not found"),
                }
            }
            #[cfg(windows)]
            Some("duet") => {
                let action = parts.get(3).copied();
                let did = parts
                    .get(4)
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                match (req.method().as_str(), action) {
                    ("POST", Some("check")) => {
                        let body = req.into_body();
                        thread::spawn(move || {
                            let val: serde_json::Value =
                                serde_json::from_slice(&body).unwrap_or_default();
                            let custom = val.get("dir").and_then(|v| v.as_str());
                            let status = crate::duet_sep::check_env(&home, custom);
                            let json =
                                serde_json::to_vec(&status).unwrap_or_else(|_| b"{}".to_vec());
                            reply(resp, 200, "application/json; charset=utf-8", json);
                        });
                    }
                    ("POST", Some("begin")) => {
                        let rate = parts
                            .get(5)
                            .and_then(|v| v.parse::<u32>().ok())
                            .unwrap_or(0);
                        let expected = parts
                            .get(6)
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(0);
                        if did == 0
                            || !(8000..=96000).contains(&rate)
                            || expected == 0
                            || !expected.is_multiple_of(4)
                            || expected > crate::duet_sep::MAX_DUET_BYTES
                        {
                            return reply(resp, 422, plain, "人声分轨参数无效或超出大小限制");
                        }
                        if shared.duet_active.lock().unwrap().is_some() {
                            return reply(resp, 409, plain, "已有男女声分离任务运行中");
                        }
                        let mut up = shared.duet_upload.lock().unwrap();
                        if up.is_some() {
                            return reply(resp, 409, plain, "已有男女声传输任务进行中");
                        }
                        *up = Some(crate::duet_sep::DuetUpload {
                            id: did,
                            rate,
                            expected,
                            sequence: 0,
                            bytes: Vec::with_capacity(expected.min(16 * 1024 * 1024)),
                        });
                        reply(resp, 200, plain, "ok");
                    }
                    ("POST", Some("append")) => {
                        let seq = parts
                            .get(5)
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(usize::MAX);
                        let data = req.into_body();
                        let mut up = shared.duet_upload.lock().unwrap();
                        let Some(state) = up.as_mut() else {
                            return reply(resp, 422, plain, "男女声分离任务已取消或结束");
                        };
                        if state.id != did {
                            return reply(resp, 409, plain, "男女声分离任务不匹配");
                        }
                        if seq != state.sequence
                            || data.is_empty()
                            || data.len() > crate::MAX_CHUNK
                            || state.bytes.len().saturating_add(data.len()) > state.expected
                        {
                            let _ = up.take();
                            return reply(resp, 422, plain, "人声分片传输不完整或超出限制");
                        }
                        state.bytes.extend_from_slice(&data);
                        state.sequence += 1;
                        reply(resp, 200, plain, "ok");
                    }
                    ("POST", Some("run")) => {
                        let upload = shared.duet_upload.lock().unwrap().take_if(|u| u.id == did);
                        let Some(upload) = upload else {
                            return reply(resp, 422, plain, "男女声分离任务未初始化或已取消");
                        };
                        if upload.bytes.len() != upload.expected {
                            return reply(resp, 422, plain, "人声数据尚未传输完成");
                        }
                        let body = req.into_body();
                        let val: serde_json::Value =
                            serde_json::from_slice(&body).unwrap_or_default();
                        let auto_check = val
                            .get("auto_check")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        let custom_dir =
                            val.get("dir").and_then(|v| v.as_str()).map(str::to_string);
                        let overlap =
                            val.get("overlap").and_then(|v| v.as_u64()).unwrap_or(2) as u32;
                        let job = Arc::new(crate::duet_sep::DuetJob::new(did));
                        {
                            let mut active = shared.duet_active.lock().unwrap();
                            if active.is_some() {
                                return reply(resp, 409, plain, "已有男女声分离任务运行中");
                            }
                            *active = Some(job.clone());
                        }
                        let shared_run = shared.clone();
                        thread::spawn(move || {
                            let output = crate::duet_sep::run_separation(
                                &home,
                                upload,
                                auto_check,
                                custom_dir.as_deref(),
                                overlap,
                                job,
                            );
                            shared_run.duet_active.lock().unwrap().take();
                            match output {
                                Ok(data) => reply(resp, 200, "application/octet-stream", data),
                                Err(e) => reply(resp, 422, plain, e),
                            }
                        });
                    }
                    ("GET", Some("status")) => {
                        let snap = shared
                            .duet_active
                            .lock()
                            .unwrap()
                            .as_ref()
                            .filter(|j| j.id == did)
                            .map(|j| j.snapshot())
                            .unwrap_or_else(|| crate::duet_sep::DuetProgress {
                                stage: "idle".to_string(),
                                progress: 0.0,
                                message: String::new(),
                            });
                        let json = serde_json::to_vec(&snap).unwrap_or_else(|_| b"{}".to_vec());
                        reply(resp, 200, "application/json; charset=utf-8", json);
                    }
                    ("POST", Some("cancel")) => {
                        let _ = shared.duet_upload.lock().unwrap().take_if(|u| u.id == did);
                        if let Some(job) = shared
                            .duet_active
                            .lock()
                            .unwrap()
                            .as_ref()
                            .filter(|j| j.id == did)
                        {
                            job.cancel();
                        }
                        reply(resp, 200, plain, "ok");
                    }
                    _ => reply(resp, 404, plain, "Not found"),
                }
            }
            Some("mdx") if req.method() == "GET" && path == "/engine/mdx/devices" => {
                let body = serde_json::json!({
                    "pref": phonalyze::mdx::device_pref(),
                    "backend": phonalyze::mdx::last_backend(),
                    "gpus": phonalyze::mdx::list_gpus(),
                    "directml": cfg!(windows),
                });
                reply(
                    resp,
                    200,
                    "application/json; charset=utf-8",
                    body.to_string(),
                );
            }
            Some("mdx") if req.method() == "POST" && path == "/engine/mdx/config" => {
                let body = req.into_body();
                let parsed = serde_json::from_slice::<serde_json::Value>(&body).ok();
                let pref = parsed
                    .as_ref()
                    .and_then(|v| v.get("pref").and_then(|p| p.as_i64()))
                    .map(|p| p as i32)
                    .or_else(|| {
                        parsed
                            .as_ref()
                            .and_then(|v| v.get("gpu").and_then(|g| g.as_bool()))
                            .map(|on| if on { -2 } else { -1 })
                    });
                if let Some(p) = pref {
                    phonalyze::mdx::set_device_pref(p);
                }
                let out = serde_json::json!({ "pref": phonalyze::mdx::device_pref() });
                reply(
                    resp,
                    200,
                    "application/json; charset=utf-8",
                    out.to_string(),
                );
            }
            Some("install") => {
                static BUSY: AtomicBool = AtomicBool::new(false);
                static INSTALL_STAGE: AtomicU32 = AtomicU32::new(0);
                static INSTALL_DONE: AtomicU64 = AtomicU64::new(0);
                static INSTALL_TOTAL: AtomicU64 = AtomicU64::new(66_762_490);
                if req.method() == "GET" && parts.get(3).copied() == Some("status") {
                    let json = serde_json::json!({
                        "stage": INSTALL_STAGE.load(Ordering::Relaxed),
                        "downloaded": INSTALL_DONE.load(Ordering::Relaxed),
                        "total": INSTALL_TOTAL.load(Ordering::Relaxed),
                    });
                    return reply(
                        resp,
                        200,
                        "application/json; charset=utf-8",
                        json.to_string(),
                    );
                }
                if req.method() != "POST" {
                    return reply(resp, 404, plain, "Not found");
                }
                if BUSY.swap(true, Ordering::AcqRel) {
                    return reply(resp, 409, plain, "正在下载模型");
                }
                INSTALL_STAGE.store(1, Ordering::Relaxed);
                INSTALL_DONE.store(0, Ordering::Relaxed);
                thread::spawn(move || {
                    let result =
                        phonalyze::mdx::install_with_progress(&home, |downloaded, total, stage| {
                            INSTALL_DONE.store(downloaded, Ordering::Relaxed);
                            INSTALL_TOTAL.store(total.max(1), Ordering::Relaxed);
                            INSTALL_STAGE.store(u32::from(stage), Ordering::Relaxed);
                        });
                    INSTALL_STAGE.store(0, Ordering::Relaxed);
                    BUSY.store(false, Ordering::Release);
                    match result {
                        Ok(()) => reply(resp, 200, plain, "ok"),
                        Err(e) => reply(resp, 422, plain, e),
                    }
                });
            }
            Some("status") | Some("cancel") => {
                if parts[2] == "cancel" {
                    shared.take_upload(id);
                }
                let progress = {
                    let state = shared.active.lock().unwrap();
                    if let Some(job) = state.as_ref().filter(|job| job.id == id) {
                        if parts[2] == "cancel" {
                            job.cancelled.store(true, Ordering::Relaxed);
                        }
                        job.done.load(Ordering::Relaxed).to_string()
                    } else {
                        "0".to_owned()
                    }
                };
                reply(resp, 200, plain, progress);
            }
            Some("analyze-begin") if parts.len() == 8 && id != 0 && req.method() == "POST" => {
                let mode = parts[4].to_owned();
                let rate = parts[5].parse::<u32>().unwrap_or(0);
                let channels = parts[6].parse::<usize>().unwrap_or(0);
                let expected = parts[7].parse::<usize>().unwrap_or(0);
                let planes = channels.saturating_add(usize::from(mode == "stem"));
                if !matches!(mode.as_str(), "dsp" | "stem" | "mdx" | "dry")
                    || !(1..=2).contains(&channels)
                    || !(8000..=96000).contains(&rate)
                    || expected == 0
                    || expected > MAX_ANALYZE_BYTES
                    || !expected.is_multiple_of(4 * planes)
                {
                    return reply(
                        resp,
                        422,
                        plain,
                        "音频为空、格式无效或解码后的音频过长，请分段导入",
                    );
                }
                let result: Result<(), (u16, &'static str)> = (|| {
                    if shared.active.lock().unwrap().is_some() {
                        return Err((409, "已有分析任务运行中"));
                    }
                    let mut upload = shared.upload.lock().unwrap();
                    if upload.is_some() {
                        return Err((409, "已有分析任务运行中"));
                    }
                    let mut bytes = Vec::new();
                    if bytes.try_reserve_exact(expected).is_err() {
                        return Err((422, "可用内存不足，请分段导入较短的音频"));
                    }
                    *upload = Some(Upload {
                        id,
                        mode,
                        rate,
                        channels,
                        expected,
                        sequence: 0,
                        bytes,
                    });
                    Ok(())
                })();
                match result {
                    Ok(()) => reply(resp, 200, plain, "ok"),
                    Err((status, msg)) => reply(resp, status, plain, msg),
                }
            }
            Some("analyze-append") if parts.len() == 5 && id != 0 && req.method() == "POST" => {
                let seq = parts[4].parse::<usize>().unwrap_or(usize::MAX);
                let data = req.into_body();
                thread::spawn(move || match shared.append_upload(id, seq, &data) {
                    Ok(()) => reply(resp, 200, plain, "ok"),
                    Err((status, msg)) => reply(resp, status, plain, msg),
                });
            }
            Some("analyze-run") if parts.len() == 4 && id != 0 && req.method() == "POST" => {
                let Some(task) = shared.take_upload(id) else {
                    return reply(resp, 422, plain, "分析任务已取消或结束");
                };
                if task.bytes.len() != task.expected {
                    return reply(resp, 422, plain, "音频数据未完整传输");
                }
                start_analysis(resp, shared, home, task);
            }
            _ => reply(resp, 404, plain, "Not found"),
        }
    }

    #[cfg(windows)]
    fn caption_colors(window: &tao::window::Window, background: &str, text: &str) -> bool {
        use tao::platform::windows::WindowExtWindows;
        #[link(name = "dwmapi")]
        extern "system" {
            fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const u32, size: u32) -> i32;
        }
        // Windows 11 caption and text COLORREFs. Unsupported attributes return E_INVALIDARG.
        for (attr, hex) in [(35, background), (36, text)] {
            if hex.len() != 7 || !hex.starts_with('#') {
                continue;
            }
            if let Ok(rgb) = u32::from_str_radix(&hex[1..], 16) {
                let color = rgb.swap_bytes() >> 8;
                // SAFETY: the live window owns the handle and DWM copies the DWORD synchronously.
                if unsafe { DwmSetWindowAttribute(window.hwnd(), attr, &color, 4) } < 0 {
                    return false;
                }
            }
        }
        true
    }

    pub fn run() -> Result<(), Box<dyn std::error::Error>> {
        let paths = AppPaths::current()?;
        #[cfg(windows)]
        let (mut context, draft_dir) = {
            let home = paths.exe_dir();
            let data = PathBuf::from(
                std::env::var_os("LOCALAPPDATA")
                    .unwrap_or_else(|| std::env::temp_dir().into_os_string()),
            )
            .join("Phonalyze");
            // A portable build can isolate WebView2 from a blocked system profile.
            // Only opt in explicitly, never silently switch an existing library.
            let portable = home.join("portable.ini").is_file() && !cfg!(feature = "smoke");
            // WebView2 starts helper processes during construction. Give them a
            // writable temp path independent of the shell's TEMP/TMP settings.
            // Do this before starting any threads, leaving the profile untouched.
            let local_temp = home.join("RuntimeTemp");
            let temp = if portable && std::fs::create_dir_all(&local_temp).is_ok() {
                local_temp
            } else {
                data.join("Temp")
            };
            if !cfg!(feature = "smoke") {
                std::fs::create_dir_all(&temp)?;
                std::env::set_var("TEMP", &temp);
                std::env::set_var("TMP", &temp);
            }
            let profile = if cfg!(feature = "smoke") {
                std::env::temp_dir().join(format!("Phonalyze-test-{}", std::process::id()))
            } else if portable {
                home.join("UserData")
            } else {
                data.join("WebView")
            };
            let dir = profile.join("EBWebView").join("Default").join("IndexedDB");
            (WebContext::new(Some(profile)), dir)
        };

        let threads = thread::available_parallelism()
            .map_or(2, usize::from)
            .saturating_sub(1)
            .clamp(1, 8);
        let _ = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .build_global();
        let event_loop = EventLoopBuilder::<String>::with_user_event().build();
        #[cfg(target_os = "macos")]
        platform::install_macos_menu();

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
        let win_builder = WindowBuilder::new()
            .with_title("Phonalyze  ·  音高工作台")
            .with_inner_size(initial)
            .with_min_inner_size(minimum)
            .with_visible(false);
        #[cfg(windows)]
        let win_builder = {
            let icon = Icon::from_resource(1, None).ok();
            win_builder
                .with_window_icon(icon.clone())
                .with_taskbar_icon(icon)
        };
        let window = win_builder.build(&event_loop)?;

        let shared = Arc::new(Shared {
            #[cfg(windows)]
            draft_dir,
            export_dir: Mutex::new(paths.load_export_dir()),
            ..Shared::default()
        });
        #[cfg(windows)]
        let draft_location = serde_json::to_string(&shared.draft_dir.to_string_lossy())?;
        #[cfg(not(windows))]
        let draft_location = "null";
        let shared_protocol = shared.clone();
        let paths_protocol = paths.clone();
        let init = format!(
            "window.phonalyzeDesktop=Object.freeze({{draftDir:{draft_location},version:'{}',platform:'{}',mdx:{},threads:{},localDemo:{},aacFallback:{}}});",
            env!("CARGO_PKG_VERSION"),
            platform::platform_name(),
            phonalyze::mdx::available(paths.exe_dir()),
            threads,
            cfg!(local_demo),
            cfg!(target_os = "macos"),
        );

        #[cfg(windows)]
        let builder = {
            let builder =
                WebViewBuilder::new_with_web_context(&mut context).with_https_scheme(true);
            if caption_colors(&window, "#0e111d", "#f5f7ff") {
                builder
            } else {
                window.set_decorations(false);
                builder.with_initialization_script("window.phonalyzeCaption=true;")
            }
        };
        #[cfg(target_os = "macos")]
        let builder = {
            let b = WebViewBuilder::new();
            #[cfg(feature = "smoke")]
            let b = {
                use wry::WebViewBuilderExtDarwin;
                if !objc2::available!(macos = 14.0) {
                    return Err("测试需要 macOS 14 或更高版本以隔离曲库".into());
                }
                // WebKit's private store cannot save audio files in IndexedDB.
                // Reset only the dedicated smoke profile before the app opens its library.
                b.with_data_store_identifier(*b"Phonalyze-Smoke1")
                    .with_initialization_script(
                        "localStorage.clear(); indexedDB.deleteDatabase('phonalyze-studio');",
                    )
            };
            b
        };
        let builder = builder
            .with_background_color((5, 6, 13, 255))
            .with_initialization_script(init)
            .with_url("phonalyze://localhost/")
            .with_navigation_handler(|url| url == ORIGIN || url == "phonalyze://localhost/")
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .with_autoplay(true)
            .with_asynchronous_custom_protocol("phonalyze".into(), move |_, req, resp| {
                handle(req, resp, shared_protocol.clone(), paths_protocol.clone())
            });

        #[cfg(feature = "smoke")]
        let builder = {
            let proxy = event_loop.create_proxy();
            let timer = proxy.clone();
            let song = std::env::var_os("PHONALYZE_VIDEO_TEST").map(PathBuf::from);
            let timeout = if song.is_some() { 7200 } else { 300 };
            let name = song
                .as_deref()
                .and_then(|p| p.file_name())
                .map(|p| p.to_string_lossy());
            let clip = std::env::var("PHONALYZE_VIDEO_CLIP")
                .ok()
                .and_then(|v| serde_json::from_str::<[f64; 2]>(&v).ok());
            let test = format!(
                "window.videoTestSong={};window.videoTestClip={};",
                serde_json::to_string(&name).unwrap(),
                serde_json::to_string(&clip).unwrap()
            );
            thread::spawn(move || {
                thread::sleep(std::time::Duration::from_secs(timeout));
                let _ = timer.send_event("FAIL timeout".into());
            });
            builder
                .with_initialization_script(test)
                .with_initialization_script(include_str!("../tests/webview-smoke.js"))
                .with_ipc_handler(move |msg| {
                    let _ = proxy.send_event(msg.into_body());
                })
        };
        #[cfg(not(feature = "smoke"))]
        let builder = {
            let proxy = event_loop.create_proxy();
            let ready = Arc::new(AtomicBool::new(false));
            let check = ready.clone();
            thread::spawn(move || {
                thread::sleep(std::time::Duration::from_secs(30));
                if !check.load(Ordering::Acquire) {
                    platform::startup_error(&std::io::Error::other(
                        "等待工作台加载超时。请关闭其他 Phonalyze 窗口后重启。",
                    ));
                    std::process::exit(1);
                }
            });
            builder.with_ipc_handler(move |msg| {
                let body = msg.body();
                if body == "workspace-ready" {
                    ready.store(true, Ordering::Release);
                    let _ = proxy.send_event(msg.into_body());
                } else if body.starts_with("zoom:")
                    || body.starts_with("window-theme:")
                    || body.starts_with("caption:")
                {
                    let _ = proxy.send_event(msg.into_body());
                }
            })
        };
        let webview = builder.build(&window)?;
        event_loop.run(move |event, _, flow| {
            *flow = ControlFlow::Wait;
            match event {
                Event::WindowEvent {
                    event: WindowEvent::CloseRequested,
                    ..
                } => {
                    shared.shutdown();
                    crate::movie::shutdown();
                    #[cfg(feature = "smoke")]
                    std::process::exit(1);
                    #[cfg(not(feature = "smoke"))]
                    {
                        *flow = ControlFlow::Exit;
                    }
                }
                #[cfg(windows)]
                Event::UserEvent(msg) if msg.starts_with("caption:") => {
                    use tao::window::ResizeDirection::*;
                    match &msg[8..] {
                        "min" => window.set_minimized(true),
                        "max" => window.set_maximized(!window.is_maximized()),
                        "close" => {
                            shared.shutdown();
                            crate::movie::shutdown();
                            *flow = ControlFlow::Exit;
                        }
                        "move" => {
                            let _ = window.drag_window();
                        }
                        edge if !window.is_maximized() => {
                            let direction = match edge {
                                "n" => North,
                                "s" => South,
                                "e" => East,
                                "w" => West,
                                "ne" => NorthEast,
                                "nw" => NorthWest,
                                "se" => SouthEast,
                                "sw" => SouthWest,
                                _ => return,
                            };
                            let _ = window.drag_resize_window(direction);
                        }
                        _ => {}
                    }
                }
                Event::UserEvent(msg) if msg.starts_with("window-theme:") => {
                    let mut fields = msg.split(':').skip(1);
                    let theme = match fields.next() {
                        Some("light") => Theme::Light,
                        Some("dark") => Theme::Dark,
                        _ => return,
                    };
                    window.set_theme(Some(theme));
                    #[cfg(windows)]
                    if let (Some(bg), Some(fg)) = (fields.next(), fields.next()) {
                        caption_colors(&window, bg, fg);
                    }
                }
                Event::LoopDestroyed => {
                    shared.shutdown();
                    crate::movie::shutdown();
                }
                #[cfg(any(target_os = "macos", not(feature = "smoke")))]
                Event::UserEvent(msg) if msg.starts_with("zoom:") => {
                    if let Some(raw) = msg.strip_prefix("zoom:") {
                        if let Ok(factor) = raw.parse::<f64>() {
                            let _ = webview.zoom(factor.clamp(0.65, 1.35));
                        }
                    }
                }
                // Keep WebKit's timers and animation frames active during macOS smoke tests.
                #[cfg(any(target_os = "macos", not(feature = "smoke")))]
                Event::UserEvent(msg) if msg == "workspace-ready" => {
                    window.set_visible(true);
                    window.set_focus();
                }
                #[cfg(feature = "smoke")]
                Event::UserEvent(msg) => {
                    println!("{msg}");
                    if msg.starts_with("FAIL") {
                        shared.shutdown();
                        crate::movie::shutdown();
                        std::process::exit(1);
                    }
                    if msg == "OK" {
                        shared.shutdown();
                        crate::movie::shutdown();
                        *flow = ControlFlow::Exit;
                    }
                }
                _ => (),
            }
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn upload_append_releases_lock_on_every_outcome() {
            let shared = Shared::default();
            assert_eq!(
                shared.append_upload(1, 0, &[1, 2, 3, 4]).unwrap_err().0,
                422
            );
            assert!(shared.upload.try_lock().is_ok());

            *shared.upload.lock().unwrap() = Some(Upload {
                id: 7,
                mode: "dry".into(),
                rate: 44100,
                channels: 1,
                expected: 8,
                sequence: 0,
                bytes: Vec::with_capacity(8),
            });
            assert!(shared.take_upload(9).is_none());
            assert_eq!(
                shared.append_upload(9, 0, &[1, 2, 3, 4]).unwrap_err().0,
                409
            );
            assert!(shared.upload.try_lock().is_ok());

            assert!(shared.append_upload(7, 0, &[1, 2, 3, 4]).is_ok());
            assert!(shared.upload.try_lock().is_ok());
            assert_eq!(shared.upload.lock().unwrap().as_ref().unwrap().sequence, 1);

            assert_eq!(
                shared.append_upload(7, 9, &[5, 6, 7, 8]).unwrap_err().0,
                422
            );
            assert!(shared.upload.try_lock().is_ok());
            assert!(shared.upload.lock().unwrap().is_none());
        }
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn main() {
    if let Err(e) = desktop::run() {
        #[cfg(feature = "smoke")]
        eprintln!("Phonalyze: {e}");
        #[cfg(not(feature = "smoke"))]
        platform::startup_error(e.as_ref());
        std::process::exit(1);
    }
}
