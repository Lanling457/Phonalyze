//! Online reference audio lookup and extraction via user-installed yt-dlp / ffmpeg.
//! Never spawns a shell; all arguments are passed directly with `--` separation.
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    thread,
    time::Duration,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_DOWNLOAD_BYTES: u64 = 200 * 1024 * 1024;
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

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

fn find_tool(custom: Option<&str>, names: &[&str]) -> Option<PathBuf> {
    if let Some(raw) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(raw);
        if path.is_file() {
            return Some(path);
        }
        return None;
    }
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn probe_version(path: &Path, flag: &str) -> Option<String> {
    let output = Command::new(path)
        .arg(flag)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().next()?.trim();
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

pub fn parse_search_output(stdout: &str) -> Vec<SearchItem> {
    let mut items = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let title = val
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        if title.is_empty() {
            continue;
        }
        let uploader = val
            .get("uploader")
            .or_else(|| val.get("channel"))
            .or_else(|| val.get("creator"))
            .and_then(|v| v.as_str())
            .unwrap_or("未知 UP 主")
            .trim()
            .to_owned();
        let duration = val.get("duration").and_then(|v| v.as_f64());
        let url = val
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .or_else(|| {
                val.get("webpage_url")
                    .and_then(|v| v.as_str())
                    .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            })
            .map(str::to_owned)
            .or_else(|| {
                val.get("id").and_then(|v| v.as_str()).map(|id| {
                    if id.starts_with("BV") || id.starts_with("av") {
                        format!("https://www.bilibili.com/video/{id}")
                    } else {
                        String::new()
                    }
                })
            })
            .unwrap_or_default();
        if url.is_empty() {
            continue;
        }
        items.push(SearchItem {
            title,
            uploader,
            duration,
            url,
        });
    }
    items
}

pub fn search_bilibili(
    query: &str,
    limit: usize,
    ytdlp_custom: Option<&str>,
) -> Result<Vec<SearchItem>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("请输入歌名或关键词".into());
    }
    if query.chars().any(char::is_control) {
        return Err("搜索词包含无效字符".into());
    }
    let ytdlp = find_tool(ytdlp_custom, &["yt-dlp.exe", "yt-dlp"])
        .ok_or("未检测到 yt-dlp，请先安装或在工具设置中指定路径")?;
    let limit = limit.clamp(1, 8);
    let target = format!("bilisearch{limit}:{query}");
    let output = Command::new(&ytdlp)
        .args([
            "--dump-json",
            "--flat-playlist",
            "--no-warnings",
            "--encoding",
            "utf-8",
            "--",
            &target,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 yt-dlp 失败：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.lines().last().unwrap_or("请检查网络或 yt-dlp 版本");
        return Err(format!("B站搜索失败：{detail}"));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_search_output(&stdout))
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
    cmd.args(["--no-playlist", "--no-warnings"]);
    if let Some(ff) = ffmpeg {
        cmd.args(["-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0"]);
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
            use std::io::Read;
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
        let detail = stderr.lines().last().unwrap_or("请确认链接可访问且工具正常");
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
    fn parses_bilibili_search_lines() {
        let raw = r#"{"id":"BV1xx411c7mD","title":"爱我还是他","uploader":"陶喆官方","duration":292.0}
{"title":"无链接跳过"}
not json
{"url":"https://www.bilibili.com/video/BV1yy411c7mE","title":"翻唱版","channel":"某UP","duration":210}"#;
        let items = parse_search_output(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "爱我还是他");
        assert_eq!(items[0].uploader, "陶喆官方");
        assert_eq!(items[0].duration, Some(292.0));
        assert_eq!(items[0].url, "https://www.bilibili.com/video/BV1xx411c7mD");
        assert_eq!(items[1].uploader, "某UP");
        assert_eq!(items[1].url, "https://www.bilibili.com/video/BV1yy411c7mE");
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
