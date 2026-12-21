//! Online reference audio lookup and extraction via user-installed yt-dlp / ffmpeg.
//! Never spawns a shell; all arguments are passed directly with `--` separation.
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs,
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
const SEARCH_TIMEOUT: Duration = Duration::from_secs(20);
const VIEW_TIMEOUT_SECS: &str = "6";
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);
static SEARCH_SEQ: AtomicU64 = AtomicU64::new(1);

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
            let _ = out.by_ref().take(512 * 1024).read_to_end(&mut buf);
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

pub fn parse_flat_ids(stdout: &str, limit: usize) -> Vec<String> {
    let mut ids = Vec::new();
    for line in stdout.lines() {
        let id = line.trim();
        if id.is_empty() {
            continue;
        }
        let valid = id.starts_with("BV") && id.chars().all(|c| c.is_ascii_alphanumeric())
            || id.chars().all(|c| c.is_ascii_digit());
        if !valid {
            continue;
        }
        if !ids.iter().any(|x: &String| x == id) {
            ids.push(id.to_owned());
            if ids.len() >= limit {
                break;
            }
        }
    }
    ids
}

fn fallback_item(id: &str) -> SearchItem {
    let url = if id.starts_with("BV") {
        format!("https://www.bilibili.com/video/{id}")
    } else {
        format!("https://www.bilibili.com/video/av{id}")
    };
    SearchItem {
        title: format!("B站视频 {id}"),
        uploader: "未知 UP 主".into(),
        duration: None,
        url,
    }
}

pub fn parse_bilibili_view_json(raw: &str, id: &str) -> Option<SearchItem> {
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    if val.get("code").and_then(|v| v.as_i64()) != Some(0) {
        return None;
    }
    let data = val.get("data")?;
    let title = data.get("title")?.as_str()?.trim();
    if title.is_empty() {
        return None;
    }
    let uploader = data
        .get("owner")
        .and_then(|o| o.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("未知 UP 主")
        .trim()
        .to_owned();
    let duration = data.get("duration").and_then(|v| v.as_f64());
    let bvid = data.get("bvid").and_then(|v| v.as_str()).unwrap_or("");
    let url = if !bvid.is_empty() {
        format!("https://www.bilibili.com/video/{bvid}")
    } else if id.starts_with("BV") {
        format!("https://www.bilibili.com/video/{id}")
    } else {
        format!("https://www.bilibili.com/video/av{id}")
    };
    Some(SearchItem {
        title: title.to_owned(),
        uploader,
        duration,
        url,
    })
}

const BILIBILI_NO_PROXY: [&str; 6] = [
    "bilibili.com",
    ".bilibili.com",
    "b23.tv",
    ".bilivideo.com",
    ".bilivideo.cn",
    ".hdslb.com",
];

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

fn fetch_bilibili_view(curl: &Path, id: &str, cancelled: &AtomicBool) -> Option<SearchItem> {
    let api_url = if id.starts_with("BV") {
        format!("https://api.bilibili.com/x/web-interface/view?bvid={id}")
    } else {
        format!("https://api.bilibili.com/x/web-interface/view?aid={id}")
    };
    let mut cmd = Command::new(curl);
    apply_bilibili_no_proxy(&mut cmd);
    cmd.args([
        "-q",
        "--silent",
        "--max-time",
        VIEW_TIMEOUT_SECS,
        "-A",
        "Mozilla/5.0",
        &api_url,
    ]);
    match run_with_timeout(cmd, Duration::from_secs(7), Some(cancelled)) {
        Ok((true, stdout, _)) => {
            Some(parse_bilibili_view_json(&stdout, id).unwrap_or_else(|| fallback_item(id)))
        }
        Err(_) if cancelled.load(Ordering::Relaxed) => None,
        _ => Some(fallback_item(id)),
    }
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
    ytdlp_custom: Option<&str>,
) -> Result<u64, String> {
    let query = query.trim().to_owned();
    if query.is_empty() {
        return Err("请输入歌名或关键词".into());
    }
    if query.chars().any(char::is_control) {
        return Err("搜索词包含无效字符".into());
    }
    let ytdlp = find_tool(ytdlp_custom, &["yt-dlp.exe", "yt-dlp"])
        .ok_or("未检测到 yt-dlp，请先安装或在工具设置中指定路径")?;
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
            total: 0,
            items: Vec::new(),
            error: String::new(),
        };
        st.control = Some(control.clone());
    }

    thread::spawn(move || {
        let target = format!("bilisearch{limit}:{query}");
        let mut cmd = Command::new(&ytdlp);
        apply_bilibili_no_proxy(&mut cmd);
        cmd.args([
            "--flat-playlist",
            "--print",
            "%(id)s",
            "--no-warnings",
            "--encoding",
            "utf-8",
            "--",
            &target,
        ]);
        let (ok, stdout, stderr) =
            match run_with_timeout(cmd, SEARCH_TIMEOUT, Some(&control.stopped)) {
                Ok(res) => res,
                Err(err) => {
                    update_snapshot(id, |s| {
                        if control.stopped.load(Ordering::Relaxed) {
                            s.stage = "stopped".into();
                        } else {
                            s.stage = "error".into();
                            s.error = err;
                        }
                    });
                    return;
                }
            };
        if control.stopped.load(Ordering::Relaxed) {
            update_snapshot(id, |s| s.stage = "stopped".into());
            return;
        }
        let ids = parse_flat_ids(&stdout, limit);
        if !ok && ids.is_empty() {
            let detail = stderr
                .lines()
                .last()
                .unwrap_or("请检查网络或 yt-dlp 版本")
                .to_owned();
            update_snapshot(id, |s| {
                s.stage = "error".into();
                s.error = format!("B站搜索失败：{detail}");
            });
            return;
        }
        if ids.is_empty() {
            update_snapshot(id, |s| {
                s.stage = "done".into();
                s.total = 0;
                s.done = 0;
            });
            return;
        }

        update_snapshot(id, |s| {
            s.stage = "fetching".into();
            s.total = ids.len();
            s.done = 0;
        });

        let curl = env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join("System32/curl.exe"))
            .filter(|p| p.is_file());

        for vid in ids {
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

            let item = match curl.as_deref() {
                Some(c) => match fetch_bilibili_view(c, &vid, &control.stopped) {
                    Some(i) => i,
                    None => {
                        update_snapshot(id, |s| s.stage = "stopped".into());
                        return;
                    }
                },
                None => fallback_item(&vid),
            };
            update_snapshot(id, |s| {
                s.items.push(item);
                s.done = s.items.len();
            });
        }

        update_snapshot(id, |s| {
            if !control.stopped.load(Ordering::Relaxed) {
                s.stage = "done".into();
            } else {
                s.stage = "stopped".into();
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
        if matches!(st.snapshot.stage.as_str(), "listing" | "fetching" | "paused") {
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
    fn parses_flat_ids() {
        let raw = "114912554719208\nBV11J4m1473i\n114912554719208\nbad-id!\n\n55185686\n";
        let ids = parse_flat_ids(raw, 5);
        assert_eq!(ids, vec!["114912554719208", "BV11J4m1473i", "55185686"]);
    }

    #[test]
    fn parses_bilibili_view_json() {
        let ok = r#"{"code":0,"data":{"bvid":"BV11J4m1473i","title":"爱我还是他","owner":{"name":"JLRS-LeoFM"},"duration":293}}"#;
        let item = parse_bilibili_view_json(ok, "1250313610").unwrap();
        assert_eq!(item.title, "爱我还是他");
        assert_eq!(item.uploader, "JLRS-LeoFM");
        assert_eq!(item.duration, Some(293.0));
        assert_eq!(item.url, "https://www.bilibili.com/video/BV11J4m1473i");

        let fail = r#"{"code":-404,"message":"啥都木有"}"#;
        assert!(parse_bilibili_view_json(fail, "123").is_none());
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
        assert_eq!(merged.matches("bilibili.com").count(), 2); // bilibili.com + .bilibili.com
    }

    #[test]
    fn cleans_filename_and_guesses_mime() {
        assert_eq!(clean_filename("爱我/还是他: MV?", "mp3"), "爱我还是他 MV.mp3");
        assert_eq!(clean_filename("   ...  ", "m4a"), "online-reference.m4a");
        assert_eq!(guess_mime("mp3"), "audio/mpeg");
        assert_eq!(guess_mime("M4A"), "audio/mp4");
        assert_eq!(guess_mime("webm"), "audio/webm");
    }
}
