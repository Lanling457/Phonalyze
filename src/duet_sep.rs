#![cfg(windows)]

use serde::Serialize;
use std::{
    fs,
    io::{BufRead, BufReader},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const WORKER_PY: &str = include_str!("duet_worker.py");
pub const MAX_DUET_BYTES: usize = 256 * 1024 * 1024;

#[derive(Serialize, Clone)]
pub struct DuetEnvStatus {
    pub ready: bool,
    pub dir: String,
    pub python: Option<String>,
    pub model: Option<String>,
    pub config: Option<String>,
    pub dereverb_model: Option<String>,
    pub dereverb_config: Option<String>,
    pub duet_model: Option<String>,
    pub duet_config: Option<String>,
    pub model_name: Option<String>,
    pub message: String,
}

#[derive(Serialize, Clone)]
pub struct DuetProgress {
    pub stage: String,
    pub progress: f32,
    pub message: String,
}

pub struct DuetJob {
    pub id: u64,
    pub stage: Mutex<String>,
    pub message: Mutex<String>,
    pub progress_milli: AtomicU32,
    pub cancelled: AtomicBool,
    pub child_pid: AtomicU32,
}

impl DuetJob {
    pub fn new(id: u64) -> Self {
        Self {
            id,
            stage: Mutex::new("load".to_string()),
            message: Mutex::new("正在启动男女声分离引擎…".to_string()),
            progress_milli: AtomicU32::new(0),
            cancelled: AtomicBool::new(false),
            child_pid: AtomicU32::new(0),
        }
    }

    pub fn set_progress(&self, stage: &str, progress: f32, message: &str) {
        *self.stage.lock().unwrap() = stage.to_string();
        *self.message.lock().unwrap() = message.to_string();
        let clamped = progress.clamp(0.0, 1.0);
        self.progress_milli
            .store((clamped * 1000.0) as u32, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> DuetProgress {
        DuetProgress {
            stage: self.stage.lock().unwrap().clone(),
            progress: self.progress_milli.load(Ordering::Relaxed) as f32 / 1000.0,
            message: self.message.lock().unwrap().clone(),
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        let pid = self.child_pid.load(Ordering::Relaxed);
        if pid != 0 {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

pub struct DuetUpload {
    pub id: u64,
    pub rate: u32,
    pub expected: usize,
    pub sequence: usize,
    pub bytes: Vec<u8>,
}

fn candidate_dirs(home: &Path, custom_dir: Option<&str>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(custom) = custom_dir.map(str::trim).filter(|s| !s.is_empty()) {
        dirs.push(PathBuf::from(custom));
    }
    dirs.push(home.join("duet-sep"));
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            dirs.push(PathBuf::from(local).join("Phonalyze").join("duet-sep"));
        }
    }
    dirs.push(PathBuf::from(r"G:\Tools\phonalyze-duet-sep"));
    dirs
}

struct FoundEnv {
    python: PathBuf,
    model: PathBuf,
    config: PathBuf,
    dereverb_model: Option<PathBuf>,
    dereverb_config: Option<PathBuf>,
    duet_model: Option<PathBuf>,
    duet_config: Option<PathBuf>,
    model_name: String,
}

fn find_optional_pair(
    models_dir: &Path,
    ckpt: &str,
    cfg: &str,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let m = models_dir.join(ckpt);
    let c = models_dir.join(cfg);
    if m.is_file() && c.is_file() {
        (Some(m), Some(c))
    } else {
        (None, None)
    }
}

fn find_in_dir(root: &Path) -> Option<FoundEnv> {
    if !root.is_dir() {
        return None;
    }
    let python = [
        root.join(".venv").join("Scripts").join("python.exe"),
        root.join("venv").join("Scripts").join("python.exe"),
        root.join("python.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())?;

    let models_dir = root.join("models");
    if !models_dir.is_dir() {
        return None;
    }

    let preferred_models = [
        (
            "bs_roformer_male_female_by_aufr33_sdr_7.2889.ckpt",
            "aufr33 BS-RoFormer (通用男女声)",
        ),
        (
            "model_chorus_bs_roformer_ep_267_sdr_24.1275.ckpt",
            "Sucial BS-RoFormer (中文合唱男女声)",
        ),
    ];

    let mut chosen_model: Option<(PathBuf, String)> = None;
    for (file, label) in preferred_models {
        let p = models_dir.join(file);
        if p.is_file() {
            chosen_model = Some((p, label.to_string()));
            break;
        }
    }
    if chosen_model.is_none() {
        if let Ok(entries) = fs::read_dir(&models_dir) {
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) == Some("ckpt") && p.is_file() {
                    let name = p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("custom.ckpt")
                        .to_string();
                    chosen_model = Some((p, name));
                    break;
                }
            }
        }
    }
    let (model, base_name) = chosen_model?;

    let mut config = models_dir.join("config_chorus_male_female_bs_roformer.yaml");
    if !config.is_file() {
        config = fs::read_dir(&models_dir)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .find(|p| {
                p.is_file()
                    && matches!(p.extension().and_then(|s| s.to_str()), Some("yaml" | "yml"))
            })?;
    }

    let (dereverb_model, dereverb_config) = find_optional_pair(
        &models_dir,
        "dereverb_echo_mbr_v2_sdr_dry_13.4843.ckpt",
        "config_dereverb_echo_mbr_v2.yaml",
    );
    let (duet_model, duet_config) = find_optional_pair(
        &models_dir,
        "model_mel_band_roformer_ep_0_sdr_7.9319_fixed.ckpt",
        "config_mel_band_roformer_duet_dual-mlp2.yaml",
    );

    let model_name = match (dereverb_model.is_some(), duet_model.is_some()) {
        (true, true) => "G1 合唱增强（去混响 + aufr33 + MelBand-Duet）".to_string(),
        (false, true) => format!("{base_name} + MelBand-Duet"),
        (true, false) => format!("去混响 + {base_name}"),
        (false, false) => base_name,
    };

    Some(FoundEnv {
        python,
        model,
        config,
        dereverb_model,
        dereverb_config,
        duet_model,
        duet_config,
        model_name,
    })
}

pub fn check_env(home: &Path, custom_dir: Option<&str>) -> DuetEnvStatus {
    for dir in candidate_dirs(home, custom_dir) {
        if let Some(found) = find_in_dir(&dir) {
            return DuetEnvStatus {
                ready: true,
                dir: dir.to_string_lossy().into_owned(),
                python: Some(found.python.to_string_lossy().into_owned()),
                model: Some(found.model.to_string_lossy().into_owned()),
                config: Some(found.config.to_string_lossy().into_owned()),
                dereverb_model: found
                    .dereverb_model
                    .map(|p| p.to_string_lossy().into_owned()),
                dereverb_config: found
                    .dereverb_config
                    .map(|p| p.to_string_lossy().into_owned()),
                duet_model: found.duet_model.map(|p| p.to_string_lossy().into_owned()),
                duet_config: found.duet_config.map(|p| p.to_string_lossy().into_owned()),
                model_name: Some(found.model_name),
                message: "男女声分离引擎已就绪".to_string(),
            };
        }
    }
    let fallback = custom_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(r"G:\Tools\phonalyze-duet-sep");
    DuetEnvStatus {
        ready: false,
        dir: fallback.to_string(),
        python: None,
        model: None,
        config: None,
        dereverb_model: None,
        dereverb_config: None,
        duet_model: None,
        duet_config: None,
        model_name: None,
        message: "未检测到男女声分离环境（需包含 .venv\\Scripts\\python.exe 与 models 下的 BS-RoFormer 模型）".to_string(),
    }
}

#[derive(Serialize)]
struct DuetResponseHeader {
    status: String,
    is_duet: bool,
    reason: String,
    elapsed_ms: u128,
    device: String,
    model_name: String,
    hop: f64,
    sample_rate: u32,
    length: usize,
    male_frames: Vec<phonalyze::pitch::Frame>,
    female_frames: Vec<phonalyze::pitch::Frame>,
}

fn pack_response(
    header: &DuetResponseHeader,
    male_bytes: &[u8],
    female_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    let mut out = vec![0u8; 4];
    serde_json::to_writer(&mut out, header).map_err(|e| e.to_string())?;
    while !out.len().is_multiple_of(4) {
        out.push(b' ');
    }
    let header_len = (out.len() - 4) as u32;
    out[..4].copy_from_slice(&header_len.to_le_bytes());
    out.reserve(male_bytes.len() + female_bytes.len());
    out.extend_from_slice(male_bytes);
    out.extend_from_slice(female_bytes);
    Ok(out)
}

pub fn run_separation(
    home: &Path,
    upload: DuetUpload,
    auto_check: bool,
    custom_dir: Option<&str>,
    overlap: u32,
    job: Arc<DuetJob>,
) -> Result<Vec<u8>, String> {
    let start = Instant::now();
    if !(8000..=96000).contains(&upload.rate)
        || upload.bytes.is_empty()
        || !upload.bytes.len().is_multiple_of(4)
        || upload.bytes.len() > MAX_DUET_BYTES
    {
        return Err("纯人声数据无效或超出大小限制".into());
    }

    let env = check_env(home, custom_dir);
    if !env.ready {
        return Err(env.message);
    }
    let python = env.python.unwrap();
    let model = env.model.unwrap();
    let config = env.config.unwrap();
    let model_name = env.model_name.unwrap_or_default();

    let temp_dir = std::env::temp_dir().join(format!("phonalyze-duet-{}", upload.id));
    let _ = fs::remove_dir_all(&temp_dir);
    fs::create_dir_all(&temp_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;

    struct TempGuard(PathBuf);
    impl Drop for TempGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _guard = TempGuard(temp_dir.clone());

    let worker_path = temp_dir.join("duet_worker.py");
    let input_path = temp_dir.join("vocals.f32");
    fs::write(&worker_path, WORKER_PY).map_err(|e| format!("无法写入分离脚本：{e}"))?;
    fs::write(&input_path, &upload.bytes).map_err(|e| format!("无法写入人声临时文件：{e}"))?;
    let expected_len = upload.bytes.len() / 4;
    drop(upload.bytes);

    job.set_progress(
        "load",
        0.01,
        if auto_check {
            "正在加载模型并检测是否为男女合唱…"
        } else {
            "正在加载男女声分离模型…"
        },
    );

    let mut cmd = Command::new(&python);
    cmd.arg(&worker_path)
        .arg("--input")
        .arg(&input_path)
        .arg("--rate")
        .arg(upload.rate.to_string())
        .arg("--out-dir")
        .arg(&temp_dir)
        .arg("--model")
        .arg(&model)
        .arg("--config")
        .arg(&config)
        .arg("--overlap")
        .arg(overlap.clamp(1, 4).to_string())
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if auto_check {
        cmd.arg("--auto-check");
    }
    if let (Some(dm), Some(dc)) = (&env.dereverb_model, &env.dereverb_config) {
        cmd.arg("--dereverb-model")
            .arg(dm)
            .arg("--dereverb-config")
            .arg(dc);
    }
    if let (Some(pm), Some(pc)) = (&env.duet_model, &env.duet_config) {
        cmd.arg("--duet-model")
            .arg(pm)
            .arg("--duet-config")
            .arg(pc)
            .arg("--duet-overlap")
            .arg("4");
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 Python 推理环境：{e}"))?;
    job.child_pid.store(child.id(), Ordering::Relaxed);

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取分离引擎输出".to_string())?;
    let stderr = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                if buf.len() < 4096 {
                    buf.push_str(&line);
                }
                line.clear();
            }
        }
        buf
    });

    let mut skipped_reason: Option<String> = None;
    let mut worker_error: Option<String> = None;
    let mut device = String::new();

    let reader = BufReader::new(stdout);
    for line in reader.lines().map_while(Result::ok) {
        if job.cancelled.load(Ordering::Relaxed) {
            break;
        }
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let stage = val.get("stage").and_then(|v| v.as_str()).unwrap_or("");
        let prog = val.get("progress").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
        match stage {
            "load" => {
                let msg = val
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or("正在加载男女声模型…");
                job.set_progress("load", prog, msg);
            }
            "probe" => {
                let msg = val
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .unwrap_or("正在预检是否为男女合唱…");
                job.set_progress("probe", prog, msg);
            }
            "running" => {
                let done = val.get("done").and_then(|v| v.as_u64()).unwrap_or(0);
                let total = val.get("total").and_then(|v| v.as_u64()).unwrap_or(0);
                let label = val
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or("男女声 AI 分离中");
                let msg = if total > 0 {
                    format!("{label}（{done}/{total} 段）…")
                } else {
                    format!("{label}…")
                };
                job.set_progress("running", prog, &msg);
            }
            "skipped" => {
                let reason = val
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .unwrap_or("检测到单人演唱，已自动跳过男女声分离")
                    .to_string();
                job.set_progress("skipped", 1.0, &reason);
                skipped_reason = Some(reason);
            }
            "done" => {
                device = val
                    .get("device")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                job.set_progress("pitch", 0.94, "正在提取男声与女声音高曲线…");
            }
            "error" => {
                worker_error = val
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
            }
            _ => {}
        }
    }

    let status = child.wait().map_err(|e| format!("等待分离进程失败：{e}"))?;
    job.child_pid.store(0, Ordering::Relaxed);
    let err_log = stderr_handle.join().unwrap_or_default();

    if job.cancelled.load(Ordering::Relaxed) {
        return Err("已取消男女声分离".into());
    }
    if let Some(err) = worker_error {
        return Err(err);
    }
    if !status.success() {
        let hint = err_log
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("推理进程异常退出");
        return Err(format!("男女声分离失败：{hint}"));
    }

    if let Some(reason) = skipped_reason {
        let header = DuetResponseHeader {
            status: "skipped".to_string(),
            is_duet: false,
            reason,
            elapsed_ms: start.elapsed().as_millis(),
            device,
            model_name,
            hop: phonalyze::pitch::HOP,
            sample_rate: upload.rate,
            length: expected_len,
            male_frames: Vec::new(),
            female_frames: Vec::new(),
        };
        return pack_response(&header, &[], &[]);
    }

    let male_bytes =
        fs::read(temp_dir.join("male.f32")).map_err(|e| format!("读取男声结果失败：{e}"))?;
    let female_bytes =
        fs::read(temp_dir.join("female.f32")).map_err(|e| format!("读取女声结果失败：{e}"))?;
    if male_bytes.len() != expected_len * 4 || female_bytes.len() != expected_len * 4 {
        return Err("男女声分离结果长度与原人声不一致".into());
    }

    let to_f32 = |raw: &[u8]| -> Vec<f32> {
        raw.as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect()
    };
    let male_pcm = to_f32(&male_bytes);
    let female_pcm = to_f32(&female_bytes);

    job.set_progress("pitch", 0.95, "正在提取男声音高曲线…");
    let male_frames = phonalyze::pitch::analyze(&male_pcm, upload.rate, &mut |v| {
        job.set_progress("pitch", 0.94 + v * 0.03, "正在提取男声音高曲线…");
        !job.cancelled.load(Ordering::Relaxed)
    })?;

    job.set_progress("pitch", 0.97, "正在提取女声音高曲线…");
    let female_frames = phonalyze::pitch::analyze(&female_pcm, upload.rate, &mut |v| {
        job.set_progress("pitch", 0.97 + v * 0.03, "正在提取女声音高曲线…");
        !job.cancelled.load(Ordering::Relaxed)
    })?;

    job.set_progress("done", 1.0, "男女声分离完成");
    let header = DuetResponseHeader {
        status: "ok".to_string(),
        is_duet: true,
        reason: "男女声分离完成".to_string(),
        elapsed_ms: start.elapsed().as_millis(),
        device,
        model_name,
        hop: phonalyze::pitch::HOP,
        sample_rate: upload.rate,
        length: expected_len,
        male_frames,
        female_frames,
    };
    pack_response(&header, &male_bytes, &female_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pack_response_aligns_header_and_stems() {
        let header = DuetResponseHeader {
            status: "ok".into(),
            is_duet: true,
            reason: "ok".into(),
            elapsed_ms: 12,
            device: "cuda".into(),
            model_name: "aufr33".into(),
            hop: phonalyze::pitch::HOP,
            sample_rate: 44100,
            length: 2,
            male_frames: vec![],
            female_frames: vec![],
        };
        let male: Vec<u8> = [0.25f32, -0.5f32]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect();
        let female: Vec<u8> = [0.1f32, 0.2f32]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect();
        let packed = pack_response(&header, &male, &female).unwrap();
        let hlen = u32::from_le_bytes(packed[..4].try_into().unwrap()) as usize;
        assert_eq!(hlen % 4, 0);
        assert_eq!(packed.len() - 4 - hlen, male.len() + female.len());
        let parsed: serde_json::Value = serde_json::from_slice(&packed[4..4 + hlen]).unwrap();
        assert_eq!(parsed["status"], "ok");
        assert_eq!(parsed["length"], 2);
    }

    #[test]
    fn find_in_dir_detects_preferred_aufr33_model() {
        let tmp = std::env::temp_dir().join("phonalyze-duet-test-env");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join(".venv").join("Scripts")).unwrap();
        fs::create_dir_all(tmp.join("models")).unwrap();
        fs::write(tmp.join(".venv").join("Scripts").join("python.exe"), b"").unwrap();
        fs::write(
            tmp.join("models")
                .join("bs_roformer_male_female_by_aufr33_sdr_7.2889.ckpt"),
            b"ckpt",
        )
        .unwrap();
        fs::write(
            tmp.join("models")
                .join("config_chorus_male_female_bs_roformer.yaml"),
            b"yaml",
        )
        .unwrap();
        let status = check_env(Path::new("."), Some(tmp.to_str().unwrap()));
        assert!(status.ready);
        assert!(status.model_name.unwrap().contains("aufr33"));

        // Adding dereverb + MelBand-Duet models activates G1 enhanced pipeline
        fs::write(
            tmp.join("models")
                .join("dereverb_echo_mbr_v2_sdr_dry_13.4843.ckpt"),
            b"ckpt",
        )
        .unwrap();
        fs::write(
            tmp.join("models").join("config_dereverb_echo_mbr_v2.yaml"),
            b"yaml",
        )
        .unwrap();
        fs::write(
            tmp.join("models")
                .join("model_mel_band_roformer_ep_0_sdr_7.9319_fixed.ckpt"),
            b"ckpt",
        )
        .unwrap();
        fs::write(
            tmp.join("models")
                .join("config_mel_band_roformer_duet_dual-mlp2.yaml"),
            b"yaml",
        )
        .unwrap();
        let enhanced = check_env(Path::new("."), Some(tmp.to_str().unwrap()));
        assert!(enhanced.ready);
        assert!(enhanced.dereverb_model.is_some());
        assert!(enhanced.duet_model.is_some());
        assert!(enhanced.model_name.unwrap().contains("G1"));
        let _ = fs::remove_dir_all(&tmp);
    }
}
