//! Bounded MP4 output for the desktop WebView. Append encoded packets as they
//! arrive. Publish a file only after the complete index has been written.
use crate::export::ExportFile;
use std::{path::PathBuf, sync::Mutex};

static ACTIVE: Mutex<Option<ExportFile>> = Mutex::new(None);
static LAST_EXPORT: Mutex<Option<PathBuf>> = Mutex::new(None);
#[cfg(target_os = "macos")]
static AAC: Mutex<Option<(u64, crate::aac::MacAacEncoder)>> = Mutex::new(None);

fn finish_movie(job: ExportFile, sequence: usize, header: &[u8]) -> Result<String, String> {
    if header.len() != job.reserve
        || header.get(4..8) != Some(b"ftyp")
        || !header.ends_with(b"mdat")
        || header[job.reserve - 8..job.reserve - 4] != ((job.written + 8) as u32).to_be_bytes()
    {
        return Err("视频索引与音视频数据不匹配".into());
    }
    let path = job.finish(sequence, header)?;
    let saved = path.to_string_lossy().into_owned();
    *LAST_EXPORT.lock().unwrap() = Some(path);
    Ok(saved)
}

pub fn shutdown() {
    ACTIVE.lock().unwrap().take();
    #[cfg(target_os = "macos")]
    AAC.lock().unwrap().take();
}

#[cfg(target_os = "macos")]
fn clear_aac(id: u64) {
    let mut slot = AAC.lock().unwrap();
    if slot.as_ref().map(|(job_id, _)| *job_id) == Some(id) {
        slot.take();
    }
}

#[cfg(target_os = "macos")]
pub fn aac_request(
    id: u64,
    command: &str,
    n: usize,
    data: &[u8],
) -> Result<(&'static str, Vec<u8>), String> {
    if id == 0 {
        return Err("无效的视频任务".into());
    }
    let mut slot = AAC.lock().unwrap();
    match command {
        "aac-begin" => {
            if slot.is_some() {
                return Err("已有音频编码任务运行中".into());
            }
            let rate = u32::try_from(n).map_err(|_| "采样率无效")?;
            let enc = crate::aac::MacAacEncoder::new(rate)?;
            let meta = serde_json::json!({
                "description": enc.description(),
                "priming": enc.priming(),
            });
            let body = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
            *slot = Some((id, enc));
            Ok(("application/json", body))
        }
        "aac-chunk" => {
            let Some((job_id, mut enc)) = slot.take() else {
                return Err("AAC 编码任务已结束".into());
            };
            if job_id != id {
                *slot = Some((job_id, enc));
                return Err("AAC 编码任务不匹配".into());
            }
            let bytes = enc.encode_chunk(n, data)?;
            *slot = Some((job_id, enc));
            Ok(("application/octet-stream", bytes))
        }
        "aac-flush" => {
            let Some((job_id, mut enc)) = slot.take() else {
                return Err("AAC 编码任务已结束".into());
            };
            if job_id != id {
                *slot = Some((job_id, enc));
                return Err("AAC 编码任务不匹配".into());
            }
            let bytes = enc.flush(n)?;
            Ok(("application/octet-stream", bytes))
        }
        "aac-cancel" => {
            if slot.as_ref().map(|(job_id, _)| *job_id) == Some(id) {
                slot.take();
            }
            Ok(("text/plain; charset=utf-8", b"ok".to_vec()))
        }
        _ => Err("无效的音频编码操作".into()),
    }
}

// Only open the folder selected on the Rust side by a completed export.
// No executable, command-line options or path come from the WebView.
pub fn show_folder() -> Result<(), String> {
    let path = LAST_EXPORT
        .lock()
        .unwrap()
        .clone()
        .ok_or("还没有生成视频")?;
    let folder = path
        .parent()
        .filter(|p| p.is_dir())
        .ok_or("视频目录已移走")?;
    if cfg!(feature = "smoke") {
        return Ok(());
    }
    crate::platform::reveal_export(&path, folder)
}

pub fn request(
    id: u64,
    command: &str,
    n: usize,
    data: &[u8],
    roots: Vec<PathBuf>,
) -> Result<String, String> {
    let mut active = ACTIVE.lock().unwrap();
    if id == 0 {
        return Err("无效的视频任务".into());
    }
    if command == "begin" {
        if active.is_some() {
            return Err("已有视频正在生成".into());
        }
        if !(4096..=32 * 1024 * 1024).contains(&n) || data.len() > 1024 {
            return Err("视频参数无效".into());
        }
        let name = std::str::from_utf8(data).map_err(|_| "无效的文件名")?;
        *active = Some(ExportFile::begin(id, roots, name, "mp4", n)?);
        return Ok(String::new());
    }
    if active.as_ref().map(|job| job.id) != Some(id) {
        #[cfg(target_os = "macos")]
        if command == "cancel" {
            clear_aac(id);
        }
        return Err("视频任务已结束".into());
    }
    let mut job = active.take().unwrap();
    match command {
        "append" => {
            job.append(n, data)?;
            *active = Some(job);
            Ok(String::new())
        }
        "finish" => {
            #[cfg(target_os = "macos")]
            clear_aac(id);
            finish_movie(job, n, data)
        }
        "cancel" => {
            #[cfg(target_os = "macos")]
            clear_aac(id);
            Ok(String::new())
        }
        _ => Err("无效的视频操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    #[ignore = "opens native file manager for a local exported video"]
    fn reveal_existing_video() {
        let path = PathBuf::from(std::env::var_os("PHONALYZE_TEST_VIDEO").unwrap());
        assert!(path.is_file());
        crate::platform::reveal_export(&path, path.parent().unwrap()).unwrap();
    }
    #[test]
    fn interrupted_and_duplicate_video_exports() {
        let root = std::env::temp_dir().join(format!("phonalyze-mux-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let run = |id, cmd, n, body: &[u8]| request(id, cmd, n, body, vec![root.clone()]);
        let begin = |id| run(id, "begin", 4096, b"../test").unwrap();
        begin(1);
        assert!(run(2, "cancel", 0, &[]).is_err());
        assert!(run(2, "begin", 4096, b"other").is_err());
        assert!(run(1, "append", 2, b"order").is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        begin(3);
        run(3, "append", 0, b"test").unwrap();
        run(3, "cancel", 0, &[]).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let mut header = [0u8; 4096];
        header[4..8].copy_from_slice(b"ftyp");
        header[4092..].copy_from_slice(b"mdat");
        begin(4);
        run(4, "append", 0, b"test").unwrap();
        assert!(run(4, "finish", 1, &header).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        header[4088..4092].copy_from_slice(&12u32.to_be_bytes());
        for id in 5..7 {
            begin(id);
            run(id, "append", 0, b"te").unwrap();
            run(id, "append", 1, b"st").unwrap();
            let path = PathBuf::from(run(id, "finish", 2, &header).unwrap());
            assert_eq!(path.parent().unwrap(), root);
            let bytes = fs::read(path).unwrap();
            assert_eq!(&bytes[..4096], &header);
            assert_eq!(&bytes[4096..], b"test");
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        for entry in fs::read_dir(&root).unwrap() {
            fs::remove_file(entry.unwrap().path()).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }
}
