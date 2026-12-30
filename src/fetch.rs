//! Online reference audio lookup and extraction.
//! Bilibili search uses system `curl.exe` directly with an anonymous session
//! cookie (avoids `yt-dlp`'s bilisearch HTTP 412). Audio download still uses
//! user-installed `yt-dlp` / `ffmpeg`. Never spawns a shell.
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::Read,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_DOWNLOAD_BYTES: u64 = 200 * 1024 * 1024;
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);
static SEARCH_SEQ: AtomicU64 = AtomicU64::new(1);

const BILIBILI_NO_PROXY: [&str; 6] = [
    "bilibili.com",
    ".bilibili.com",
    "b23.tv",
    ".bilivideo.com",
    ".bilivideo.cn",
    ".hdslb.com",
];

#[derive(Debug, Serialize, Clone)]
pub struct SingleToolStatus {
    pub ok: bool,
    pub path: String,
    pub version: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ToolStatus {
    pub ytdlp: SingleToolStatus,
    pub ffmpeg: SingleToolStatus,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct SearchItem {
    pub title: String,
    pub uploader: String,
    pub duration: Option<f64>,
    pub url: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct LrclibItem {
    pub source: String,
    pub track_name: String,
    pub artist_name: String,
    pub album_name: String,
    pub duration: Option<f64>,
    pub synced_lyrics: String,
    pub plain_lyrics: String,
}

#[derive(Debug, Clone)]
struct NeteaseMeta {
    id: u64,
    name: String,
    artist: String,
    album: String,
    duration: Option<f64>,
}

#[derive(Debug, Serialize, Clone)]
pub struct SearchSnapshot {
    pub id: u64,
    pub stage: String,
    pub done: usize,
    pub total: usize,
    pub items: Vec<SearchItem>,
    pub error: String,
}

impl Default for SearchSnapshot {
    fn default() -> Self {
        Self {
            id: 0,
            stage: "idle".into(),
            done: 0,
            total: 0,
            items: Vec::new(),
            error: String::new(),
        }
    }
}

struct SearchControl {
    paused: AtomicBool,
    stopped: AtomicBool,
}

struct SearchState {
    snapshot: SearchSnapshot,
    control: Option<Arc<SearchControl>>,
}

fn search_state() -> &'static Mutex<SearchState> {
    static STATE: OnceLock<Mutex<SearchState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(SearchState {
            snapshot: SearchSnapshot::default(),
            control: None,
        })
    })
}

#[derive(Debug)]
pub struct DownloadedAudio {
    pub filename: String,
    pub mime: &'static str,
    pub data: Vec<u8>,
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn merge_no_proxy(existing: &str) -> String {
    let mut entries: Vec<String> = existing
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    for domain in BILIBILI_NO_PROXY {
        if !entries.iter().any(|e| e.eq_ignore_ascii_case(domain)) {
            entries.push(domain.to_owned());
        }
    }
    entries.join(",")
}

fn apply_bilibili_no_proxy(cmd: &mut Command) {
    let existing = env::var("NO_PROXY")
        .or_else(|_| env::var("no_proxy"))
        .unwrap_or_default();
    let merged = merge_no_proxy(&existing);
    cmd.env("NO_PROXY", &merged).env("no_proxy", &merged);
}

fn find_in_dir(dir: &Path, names: &[&str], depth: u8) -> Option<PathBuf> {
    for name in names {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if depth == 0 {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_in_dir(&path, names, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

fn find_tool(custom: Option<&str>, names: &[&str]) -> Option<PathBuf> {
    if let Some(raw) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(raw);
        if path.is_file() {
            return Some(path);
        }
        return None;
    }
    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local).join("Microsoft/WinGet");
        let winget_links = base.join("Links");
        for name in names {
            let candidate = winget_links.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let packages = base.join("Packages");
        if packages.is_dir() {
            if let Ok(entries) = fs::read_dir(packages) {
                for entry in entries.filter_map(Result::ok) {
                    let pkg_dir = entry.path();
                    if pkg_dir.is_dir() {
                        if let Some(found) = find_in_dir(&pkg_dir, names, 2) {
                            return Some(found);
                        }
                    }
                }
            }
        }
    }
    None
}

fn run_with_timeout(
    mut cmd: Command,
    timeout: Duration,
    cancelled: Option<&AtomicBool>,
) -> Result<(bool, String, String), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| format!("启动子进程失败：{e}"))?;
    let stdout_handle = child.stdout.take().map(|mut out| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.by_ref().take(1024 * 1024).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).into_owned()
        })
    });
    let stderr_handle = child.stderr.take().map(|mut err| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.by_ref().take(64 * 1024).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).into_owned()
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        if cancelled.is_some_and(|c| c.load(Ordering::Relaxed)) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("已停止搜索".into());
        }
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("请求超时，请重试或直接粘贴视频链接".into());
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(format!("等待子进程失败：{e}")),
        }
    };
    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    Ok((status.success(), stdout, stderr))
}

fn probe_version(path: &Path, flag: &str) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg(flag);
    let (ok, stdout, _) = run_with_timeout(cmd, Duration::from_secs(6), None).ok()?;
    if !ok {
        return None;
    }
    let line = stdout.lines().next()?.trim();
    if line.is_empty() {
        None
    } else {
        Some(line.chars().take(120).collect())
    }
}

pub fn check_tools(ytdlp_custom: Option<&str>, ffmpeg_custom: Option<&str>) -> ToolStatus {
    let ytdlp = match find_tool(ytdlp_custom, &["yt-dlp.exe", "yt-dlp"]) {
        Some(path) => match probe_version(&path, "--version") {
            Some(version) => SingleToolStatus {
                ok: true,
                path: path.to_string_lossy().into_owned(),
                version,
            },
            None => SingleToolStatus {
                ok: false,
                path: path.to_string_lossy().into_owned(),
                version: String::new(),
            },
        },
        None => SingleToolStatus {
            ok: false,
            path: String::new(),
            version: String::new(),
        },
    };
    let ffmpeg = match find_tool(ffmpeg_custom, &["ffmpeg.exe", "ffmpeg"]) {
        Some(path) => match probe_version(&path, "-version") {
            Some(version) => SingleToolStatus {
                ok: true,
                path: path.to_string_lossy().into_owned(),
                version,
            },
            None => SingleToolStatus {
                ok: false,
                path: path.to_string_lossy().into_owned(),
                version: String::new(),
            },
        },
        None => SingleToolStatus {
            ok: false,
            path: String::new(),
            version: String::new(),
        },
    };
    ToolStatus { ytdlp, ffmpeg }
}

pub fn validate_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("请输入视频链接".into());
    }
    if trimmed.len() > 2048 {
        return Err("链接过长".into());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("链接包含无效控制字符".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("仅支持 http:// 或 https:// 链接".into());
    }
    Ok(trimmed.to_owned())
}

pub fn clean_filename(raw: &str, ext: &str) -> String {
    let stem: String = raw
        .chars()
        .filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c))
        .take(80)
        .collect();
    let trimmed = stem.trim_matches([' ', '.']);
    let base = if trimmed.is_empty() {
        "online-reference"
    } else {
        trimmed
    };
    format!("{base}.{ext}")
}

pub fn guess_mime(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" => "audio/mp4",
        "webm" => "audio/webm",
        "opus" => "audio/opus",
        "ogg" | "oga" => "audio/ogg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        _ => "application/octet-stream",
    }
}

pub fn clean_bili_title(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .trim()
        .to_owned()
}

pub fn parse_bili_duration(val: &serde_json::Value) -> Option<f64> {
    if let Some(n) = val.as_f64() {
        return (n >= 0.0).then_some(n);
    }
    let text = val.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    let mut total = 0.0f64;
    for part in text.split(':') {
        let num: f64 = part.trim().parse().ok()?;
        total = total * 60.0 + num;
    }
    Some(total)
}

pub fn parse_bilibili_search_api(raw: &str) -> Result<Vec<SearchItem>, String> {
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| "B站返回了非 JSON 数据（可能触发临时风控）")?;
    let code = val.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
    if code != 0 {
        let msg = val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("请求被拒绝");
        return Err(format!("B站搜索接口异常（{code}）：{msg}"));
    }
    let Some(arr) = val
        .get("data")
        .and_then(|d| d.get("result"))
        .and_then(|r| r.as_array())
    else {
        return Ok(Vec::new());
    };
    let mut items = Vec::new();
    for entry in arr {
        let bvid = entry
            .get("bvid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let aid = entry
            .get("aid")
            .and_then(|v| v.as_u64())
            .map(|n| n.to_string())
            .unwrap_or_default();
        let url = if !bvid.is_empty() {
            format!("https://www.bilibili.com/video/{bvid}")
        } else if !aid.is_empty() {
            format!("https://www.bilibili.com/video/av{aid}")
        } else {
            continue;
        };
        let raw_title = entry.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let title = clean_bili_title(raw_title);
        if title.is_empty() {
            continue;
        }
        let uploader = entry
            .get("author")
            .or_else(|| entry.get("up_name"))
            .and_then(|v| v.as_str())
            .unwrap_or("未知 UP 主")
            .trim()
            .to_owned();
        let duration = entry.get("duration").and_then(parse_bili_duration);
        items.push(SearchItem {
            title,
            uploader,
            duration,
            url,
        });
    }
    Ok(items)
}

fn update_snapshot(id: u64, f: impl FnOnce(&mut SearchSnapshot)) {
    let mut st = search_state().lock().unwrap();
    if st.snapshot.id == id {
        f(&mut st.snapshot);
    }
}

pub fn start_bilibili_search(
    query: &str,
    limit: usize,
    _ytdlp_custom: Option<&str>,
) -> Result<u64, String> {
    let query = query.trim().to_owned();
    if query.is_empty() {
        return Err("请输入歌名或关键词".into());
    }
    if query.chars().any(char::is_control) {
        return Err("搜索词包含无效字符".into());
    }
    let curl = env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32/curl.exe"))
        .filter(|p| p.is_file())
        .ok_or("未找到系统 curl.exe，无法搜索 B站")?;
    let limit = limit.clamp(1, 30);
    let id = SEARCH_SEQ.fetch_add(1, Ordering::Relaxed);
    let control = Arc::new(SearchControl {
        paused: AtomicBool::new(false),
        stopped: AtomicBool::new(false),
    });
    {
        let mut st = search_state().lock().unwrap();
        if let Some(prev) = st.control.take() {
            prev.stopped.store(true, Ordering::Relaxed);
        }
        st.snapshot = SearchSnapshot {
            id,
            stage: "listing".into(),
            done: 0,
            total: limit,
            items: Vec::new(),
            error: String::new(),
        };
        st.control = Some(control.clone());
    }

    thread::spawn(move || {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let jar = env::temp_dir().join(format!(
            "phonalyze-bili-cookie-{}-{seq}.txt",
            std::process::id()
        ));
        let _jar_guard = TempFileGuard(jar.clone());

        // Step 1: establish an anonymous Bilibili session cookie directly (bypasses proxy 412).
        let mut init_cmd = Command::new(&curl);
        init_cmd.args(["-q", "--silent", "--max-time", "6", "--noproxy", "*", "-c"]);
        init_cmd
            .arg(&jar)
            .args(["-A", BROWSER_UA, "https://www.bilibili.com/", "-o", "NUL"]);
        if run_with_timeout(init_cmd, Duration::from_secs(8), Some(&control.stopped)).is_err() {
            update_snapshot(id, |s| {
                if control.stopped.load(Ordering::Relaxed) {
                    s.stage = "stopped".into();
                } else {
                    s.stage = "error".into();
                    s.error = "连接 B站失败，请检查网络连接".into();
                }
            });
            return;
        }
        if control.stopped.load(Ordering::Relaxed) {
            update_snapshot(id, |s| s.stage = "stopped".into());
            return;
        }

        update_snapshot(id, |s| {
            s.stage = "fetching".into();
            s.total = limit;
            s.done = 0;
        });

        // Step 2: fetch pages of 5 results incrementally with pause/stop support.
        let page_size = 5usize;
        let max_pages = limit.div_ceil(page_size);
        let encoded_kw = percent_encode(&query);
        let mut seen: Vec<String> = Vec::new();

        for page in 1..=max_pages {
            while control.paused.load(Ordering::Relaxed) {
                if control.stopped.load(Ordering::Relaxed) {
                    update_snapshot(id, |s| s.stage = "stopped".into());
                    return;
                }
                update_snapshot(id, |s| {
                    if s.stage != "stopped" {
                        s.stage = "paused".into();
                    }
                });
                thread::sleep(Duration::from_millis(100));
            }
            if control.stopped.load(Ordering::Relaxed) {
                update_snapshot(id, |s| s.stage = "stopped".into());
                return;
            }
            update_snapshot(id, |s| {
                if s.stage == "paused" {
                    s.stage = "fetching".into();
                }
            });

            let url = format!(
                "https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword={encoded_kw}&page={page}&page_size={page_size}"
            );
            let mut cmd = Command::new(&curl);
            cmd.args(["-q", "--silent", "--max-time", "8", "--noproxy", "*", "-b"]);
            cmd.arg(&jar)
                .args(["-A", BROWSER_UA, "-e", "https://search.bilibili.com/", &url]);
            let (ok, stdout, _) =
                match run_with_timeout(cmd, Duration::from_secs(10), Some(&control.stopped)) {
                    Ok(res) => res,
                    Err(err) => {
                        update_snapshot(id, |s| {
                            if control.stopped.load(Ordering::Relaxed) {
                                s.stage = "stopped".into();
                            } else if s.items.is_empty() {
                                s.stage = "error".into();
                                s.error = err;
                            } else {
                                s.stage = "done".into();
                                s.total = s.items.len();
                            }
                        });
                        return;
                    }
                };
            if control.stopped.load(Ordering::Relaxed) {
                update_snapshot(id, |s| s.stage = "stopped".into());
                return;
            }
            if !ok {
                update_snapshot(id, |s| {
                    if s.items.is_empty() {
                        s.stage = "error".into();
                        s.error = "B站搜索请求失败，请稍后重试或直接粘贴视频链接".into();
                    } else {
                        s.stage = "done".into();
                        s.total = s.items.len();
                    }
                });
                return;
            }
            let page_items = match parse_bilibili_search_api(&stdout) {
                Ok(list) => list,
                Err(msg) => {
                    update_snapshot(id, |s| {
                        if s.items.is_empty() {
                            s.stage = "error".into();
                            s.error = msg;
                        } else {
                            s.stage = "done".into();
                            s.total = s.items.len();
                        }
                    });
                    return;
                }
            };
            if page_items.is_empty() {
                break;
            }
            let mut added = 0usize;
            update_snapshot(id, |s| {
                for item in page_items {
                    if s.items.len() >= limit {
                        break;
                    }
                    if !seen.contains(&item.url) {
                        seen.push(item.url.clone());
                        s.items.push(item);
                        added += 1;
                    }
                }
                s.done = s.items.len();
            });
            if added == 0 || seen.len() >= limit {
                break;
            }
        }

        update_snapshot(id, |s| {
            if control.stopped.load(Ordering::Relaxed) {
                s.stage = "stopped".into();
            } else {
                s.stage = "done".into();
                s.total = s.items.len();
                s.done = s.items.len();
            }
        });
    });

    Ok(id)
}

pub fn search_status(id: u64) -> SearchSnapshot {
    let st = search_state().lock().unwrap();
    if st.snapshot.id == id {
        st.snapshot.clone()
    } else {
        SearchSnapshot {
            id,
            stage: "stopped".into(),
            ..Default::default()
        }
    }
}

pub fn set_search_paused(id: u64, paused: bool) -> SearchSnapshot {
    let mut st = search_state().lock().unwrap();
    if st.snapshot.id == id {
        if let Some(ctrl) = &st.control {
            ctrl.paused.store(paused, Ordering::Relaxed);
        }
        if matches!(st.snapshot.stage.as_str(), "fetching" | "paused") {
            st.snapshot.stage = if paused { "paused" } else { "fetching" }.into();
        }
        return st.snapshot.clone();
    }
    SearchSnapshot {
        id,
        stage: "stopped".into(),
        ..Default::default()
    }
}

pub fn stop_search(id: u64) {
    let mut st = search_state().lock().unwrap();
    if st.snapshot.id == id {
        if let Some(ctrl) = &st.control {
            ctrl.stopped.store(true, Ordering::Relaxed);
        }
        if matches!(
            st.snapshot.stage.as_str(),
            "listing" | "fetching" | "paused"
        ) {
            st.snapshot.stage = "stopped".into();
        }
    }
}

pub fn download_audio(
    url: &str,
    title_hint: Option<&str>,
    ytdlp_custom: Option<&str>,
    ffmpeg_custom: Option<&str>,
    cancelled: &AtomicBool,
) -> Result<DownloadedAudio, String> {
    let url = validate_url(url)?;
    let ytdlp = find_tool(ytdlp_custom, &["yt-dlp.exe", "yt-dlp"])
        .ok_or("未检测到 yt-dlp，请先安装或在工具设置中指定路径")?;
    let ffmpeg = find_tool(ffmpeg_custom, &["ffmpeg.exe", "ffmpeg"]);

    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = env::temp_dir().join(format!("phonalyze-fetch-{}-{seq}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| format!("创建临时目录失败：{e}"))?;
    let _guard = TempDirGuard(dir.clone());

    let out_tmpl = dir.join("audio.%(ext)s");
    let mut cmd = Command::new(&ytdlp);
    apply_bilibili_no_proxy(&mut cmd);
    cmd.args(["--no-playlist", "--no-warnings"]);
    if let Some(ff) = ffmpeg {
        cmd.args([
            "-f",
            "bestaudio/best",
            "-x",
            "--audio-format",
            "mp3",
            "--audio-quality",
            "0",
        ]);
        if let Some(parent) = ff.parent() {
            cmd.arg("--ffmpeg-location").arg(parent);
        }
    } else {
        cmd.args([
            "-f",
            "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
        ]);
    }
    cmd.arg("-o").arg(&out_tmpl).arg("--").arg(&url);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("启动 yt-dlp 失败：{e}"))?;
    let stderr_handle = child.stderr.take().map(|err| {
        thread::spawn(move || {
            let mut buf = String::new();
            let _ = err.take(8192).read_to_string(&mut buf);
            buf
        })
    });

    let status = loop {
        if cancelled.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("已取消提取".into());
        }
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(format!("等待 yt-dlp 结束失败：{e}")),
        }
    };

    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if !status.success() {
        let detail = stderr
            .lines()
            .last()
            .unwrap_or("请确认链接可访问且工具正常");
        return Err(format!("提取音轨失败：{detail}"));
    }

    let entry = fs::read_dir(&dir)
        .map_err(|e| format!("读取临时文件失败：{e}"))?
        .filter_map(Result::ok)
        .find(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .ok_or("未找到提取出的音频文件")?;
    let path = entry.path();
    let meta = fs::metadata(&path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if meta.len() > MAX_DOWNLOAD_BYTES {
        return Err("提取的音频超过 200 MB，请换更短的片段".into());
    }
    let data = fs::read(&path).map_err(|e| format!("读取音频数据失败：{e}"))?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("m4a")
        .to_ascii_lowercase();
    let hint = title_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("online-reference");
    Ok(DownloadedAudio {
        filename: clean_filename(hint, &ext),
        mime: guess_mime(&ext),
        data,
    })
}

pub fn parse_lrclib_json(raw: &str, limit: usize) -> Vec<LrclibItem> {
    let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
        return Vec::new();
    };
    let mut items: Vec<LrclibItem> = arr
        .into_iter()
        .filter_map(|v| {
            let track_name = v.get("trackName")?.as_str()?.trim().to_owned();
            if track_name.is_empty() {
                return None;
            }
            let artist_name = v
                .get("artistName")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let album_name = v
                .get("albumName")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let duration = v.get("duration").and_then(|x| x.as_f64());
            let synced_lyrics = v
                .get("syncedLyrics")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let plain_lyrics = v
                .get("plainLyrics")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            if synced_lyrics.is_empty() && plain_lyrics.is_empty() {
                return None;
            }
            Some(LrclibItem {
                source: "LRCLIB".into(),
                track_name,
                artist_name,
                album_name,
                duration,
                synced_lyrics,
                plain_lyrics,
            })
        })
        .collect();
    items.sort_by_key(|item| item.synced_lyrics.is_empty());
    items.truncate(limit.clamp(1, 15));
    items
}

fn parse_netease_search_ids(raw: &str, limit: usize) -> Vec<NeteaseMeta> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let Some(songs) = val
        .get("result")
        .and_then(|r| r.get("songs"))
        .and_then(|s| s.as_array())
    else {
        return Vec::new();
    };
    songs
        .iter()
        .filter_map(|s| {
            let id = s.get("id")?.as_u64()?;
            let name = s.get("name")?.as_str()?.trim().to_owned();
            if name.is_empty() {
                return None;
            }
            let artist = s
                .get("artists")
                .and_then(|a| a.as_array())
                .and_then(|a| a.first())
                .and_then(|x| x.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let album = s
                .get("album")
                .and_then(|a| a.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let duration = s
                .get("duration")
                .and_then(|v| v.as_f64())
                .map(|ms| ms / 1000.0);
            Some(NeteaseMeta {
                id,
                name,
                artist,
                album,
                duration,
            })
        })
        .take(limit.clamp(1, 8))
        .collect()
}

fn parse_netease_lyric_json(raw: &str) -> String {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| {
            v.get("lrc")
                .and_then(|l| l.get("lyric"))
                .and_then(|t| t.as_str())
                .map(|s| s.trim().to_owned())
        })
        .unwrap_or_default()
}

fn has_lrc_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    for i in 0..bytes.len().saturating_sub(6) {
        if bytes[i] == b'['
            && bytes[i + 1].is_ascii_digit()
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3] == b':'
            && bytes[i + 4].is_ascii_digit()
            && bytes[i + 5].is_ascii_digit()
        {
            return true;
        }
    }
    false
}

fn search_lyrics_netease(query: &str, limit: usize) -> Result<Vec<LrclibItem>, String> {
    let curl = env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32/curl.exe"))
        .filter(|p| p.is_file())
        .ok_or("未找到系统 curl.exe")?;
    let search_url = format!(
        "https://music.163.com/api/search/get?s={}&type=1&limit={}",
        percent_encode(query),
        limit.clamp(1, 6)
    );
    let mut cmd = Command::new(&curl);
    cmd.args([
        "-q",
        "--silent",
        "--max-time",
        "6",
        "--noproxy",
        "*",
        "-A",
        "Mozilla/5.0",
        "-e",
        "https://music.163.com/",
        &search_url,
    ]);
    let (ok, stdout, _) = run_with_timeout(cmd, Duration::from_secs(8), None)?;
    if !ok {
        return Err("网易云歌词库请求失败".into());
    }
    let metas = parse_netease_search_ids(&stdout, limit);
    if metas.is_empty() {
        return Ok(Vec::new());
    }
    let items: Vec<Option<LrclibItem>> = thread::scope(|scope| {
        let handles: Vec<_> = metas
            .iter()
            .map(|meta| {
                let curl_ref = &curl;
                scope.spawn(move || {
                    let url = format!(
                        "https://music.163.com/api/song/lyric?id={}&lv=1&tv=-1",
                        meta.id
                    );
                    let mut c = Command::new(curl_ref);
                    c.args([
                        "-q",
                        "--silent",
                        "--max-time",
                        "5",
                        "--noproxy",
                        "*",
                        "-A",
                        "Mozilla/5.0",
                        "-e",
                        "https://music.163.com/",
                        &url,
                    ]);
                    let (lok, lout, _) = run_with_timeout(c, Duration::from_secs(7), None).ok()?;
                    if !lok {
                        return None;
                    }
                    let text = parse_netease_lyric_json(&lout);
                    if text.is_empty() {
                        return None;
                    }
                    let is_synced = has_lrc_timestamp(&text);
                    Some(LrclibItem {
                        source: "网易云".into(),
                        track_name: meta.name.clone(),
                        artist_name: meta.artist.clone(),
                        album_name: meta.album.clone(),
                        duration: meta.duration,
                        synced_lyrics: if is_synced {
                            text.clone()
                        } else {
                            String::new()
                        },
                        plain_lyrics: if is_synced { String::new() } else { text },
                    })
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });
    Ok(items.into_iter().flatten().collect())
}

pub fn search_lyrics_online(query: &str, source: &str) -> Result<Vec<LrclibItem>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("请输入歌名或歌手关键词".into());
    }
    if query.chars().any(char::is_control) {
        return Err("搜索词包含无效字符".into());
    }
    let mode = source.trim().to_ascii_lowercase();
    let (ne_res, lrc_res) = match mode.as_str() {
        "netease" => (Some(search_lyrics_netease(query, 8)), None),
        "lrclib" => (None, Some(search_lyrics_lrclib(query))),
        _ => {
            let (a, b) = thread::scope(|scope| {
                let h1 = scope.spawn(|| search_lyrics_netease(query, 5));
                let h2 = scope.spawn(|| search_lyrics_lrclib(query));
                (
                    h1.join().unwrap_or_else(|_| Err("网易云查询异常".into())),
                    h2.join().unwrap_or_else(|_| Err("LRCLIB 查询异常".into())),
                )
            });
            (Some(a), Some(b))
        }
    };
    let mut merged = Vec::new();
    let mut any_ok = false;
    if let Some(Ok(list)) = ne_res {
        any_ok = true;
        merged.extend(list);
    }
    if let Some(Ok(list)) = lrc_res {
        any_ok = true;
        merged.extend(list);
    }
    if !any_ok {
        return Err("歌词库暂时无法连接，请检查网络或代理设置".into());
    }
    // Prefer synced lyrics, deduplicate identical track+artist+source+duration.
    let mut dedup: Vec<LrclibItem> = Vec::new();
    for item in merged {
        let key_dur = item.duration.map(|d| d.round() as i64).unwrap_or(-1);
        let dup = dedup.iter().any(|x| {
            x.source == item.source
                && x.track_name == item.track_name
                && x.artist_name == item.artist_name
                && x.duration.map(|d| d.round() as i64).unwrap_or(-1) == key_dur
        });
        if !dup {
            dedup.push(item);
        }
    }
    dedup.sort_by_key(|item| (item.synced_lyrics.is_empty(), item.source != "网易云"));
    dedup.truncate(10);
    Ok(dedup)
}

pub fn search_lyrics_lrclib(query: &str) -> Result<Vec<LrclibItem>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("请输入歌名或歌手关键词".into());
    }
    if query.chars().any(char::is_control) {
        return Err("搜索词包含无效字符".into());
    }
    let curl = env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32/curl.exe"))
        .filter(|p| p.is_file())
        .ok_or("未找到系统 curl.exe，无法在线搜歌词")?;
    let url = format!("https://lrclib.net/api/search?q={}", percent_encode(query));
    let mut cmd = Command::new(&curl);
    cmd.args([
        "-q",
        "--fail",
        "--silent",
        "--location",
        "--max-time",
        "10",
        "-A",
        "Phonalyze/1.4 (https://github.com/lululu0515/Phonalyze)",
    ]);
    if let Some(proxy) = phonalyze::mdx::detect_windows_proxy() {
        cmd.args(["--proxy", &proxy]);
    }
    cmd.arg(&url);
    let (ok, stdout, _) = run_with_timeout(cmd, Duration::from_secs(12), None)?;
    if !ok {
        return Err("歌词库连接失败，请检查网络或代理设置".into());
    }
    Ok(parse_lrclib_json(&stdout, 8))
}

pub fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_urls() {
        assert!(validate_url("https://www.bilibili.com/video/BV1xx411c7mD").is_ok());
        assert!(validate_url("http://example.com/a.mp3").is_ok());
        assert!(validate_url("").is_err());
        assert!(validate_url("file:///C:/Windows/System32").is_err());
        assert!(validate_url("https://example.com/\nbad").is_err());
    }

    #[test]
    fn cleans_bili_title_and_duration() {
        assert_eq!(
            clean_bili_title("【HiRes】《<em class=\"keyword\">银河少年</em>》&amp;纯享"),
            "【HiRes】《银河少年》&纯享"
        );
        assert_eq!(parse_bili_duration(&serde_json::json!("4:20")), Some(260.0));
        assert_eq!(
            parse_bili_duration(&serde_json::json!("108:4")),
            Some(6484.0)
        );
        assert_eq!(
            parse_bili_duration(&serde_json::json!("1:02:15")),
            Some(3735.0)
        );
        assert_eq!(parse_bili_duration(&serde_json::json!(293)), Some(293.0));
    }

    #[test]
    fn parses_bilibili_search_api_json() {
        let raw = r#"{"code":0,"data":{"result":[
            {"bvid":"BV11J4m1473i","title":"《<em class=\"keyword\">银河少年</em>》","author":"怪诞音乐","duration":"4:20"}
        ]}}"#;
        let items = parse_bilibili_search_api(raw).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "《银河少年》");
        assert_eq!(items[0].uploader, "怪诞音乐");
        assert_eq!(items[0].duration, Some(260.0));
        assert_eq!(items[0].url, "https://www.bilibili.com/video/BV11J4m1473i");
    }

    #[test]
    fn pause_and_stop_search_transitions() {
        let id = SEARCH_SEQ.fetch_add(1, Ordering::Relaxed);
        let ctrl = Arc::new(SearchControl {
            paused: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
        });
        {
            let mut st = search_state().lock().unwrap();
            st.snapshot = SearchSnapshot {
                id,
                stage: "fetching".into(),
                done: 1,
                total: 5,
                items: Vec::new(),
                error: String::new(),
            };
            st.control = Some(ctrl.clone());
        }
        let s1 = set_search_paused(id, true);
        assert_eq!(s1.stage, "paused");
        assert!(ctrl.paused.load(Ordering::Relaxed));
        let s2 = set_search_paused(id, false);
        assert_eq!(s2.stage, "fetching");
        assert!(!ctrl.paused.load(Ordering::Relaxed));
        stop_search(id);
        assert_eq!(search_status(id).stage, "stopped");
        assert!(ctrl.stopped.load(Ordering::Relaxed));
    }

    #[test]
    fn merges_no_proxy_entries() {
        let merged = merge_no_proxy("localhost,127.0.0.1,bilibili.com");
        assert!(merged.contains("localhost"));
        assert!(merged.contains("127.0.0.1"));
        assert!(merged.contains(".bilibili.com"));
        assert!(merged.contains("b23.tv"));
        assert_eq!(merged.matches("bilibili.com").count(), 2);
    }

    #[test]
    fn parses_lrclib_response() {
        let raw = r#"[
            {"trackName":"晴天","artistName":"周杰伦","albumName":"叶惠美","duration":269.0,"syncedLyrics":"","plainLyrics":"故事的小黄花"},
            {"trackName":"晴天","artistName":"周杰伦","albumName":"叶惠美","duration":270.0,"syncedLyrics":"[00:28.50]故事的小黄花","plainLyrics":"故事的小黄花"},
            {"trackName":"空词跳过","artistName":"测试","syncedLyrics":"","plainLyrics":""}
        ]"#;
        let items = parse_lrclib_json(raw, 8);
        assert_eq!(items.len(), 2);
        assert!(!items[0].synced_lyrics.is_empty());
        assert_eq!(items[0].duration, Some(270.0));
        assert!(items[1].synced_lyrics.is_empty());
    }

    #[test]
    fn parses_netease_search_and_lyric() {
        let sraw = r#"{"result":{"songs":[{"id":2013452462,"name":"银河少年","artists":[{"name":"王啸坤"}],"album":{"name":"银河少年"},"duration":260727}]}}"#;
        let metas = parse_netease_search_ids(sraw, 5);
        assert_eq!(metas.len(), 1);
        assert_eq!(metas[0].id, 2013452462);
        assert_eq!(metas[0].artist, "王啸坤");
        let lraw = r#"{"lrc":{"lyric":"[00:17.30]针变成了雨滴"}}"#;
        let lrc = parse_netease_lyric_json(lraw);
        assert!(has_lrc_timestamp(&lrc));
        assert!(!has_lrc_timestamp("纯文本歌词"));
    }

    #[test]
    fn cleans_filename_and_guesses_mime() {
        assert_eq!(
            clean_filename("爱我/还是他: MV?", "mp3"),
            "爱我还是他 MV.mp3"
        );
        assert_eq!(clean_filename("   ...  ", "m4a"), "online-reference.m4a");
        assert_eq!(guess_mime("mp3"), "audio/mpeg");
        assert_eq!(guess_mime("M4A"), "audio/mp4");
        assert_eq!(guess_mime("webm"), "audio/webm");
    }
}
