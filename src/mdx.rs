//! Local inference for UVR MDX-Net Voc_FT. Only the explicit install action
//! downloads a model. Analysis uses the verified local file and bundled DLL.
use ort::{session::Session, value::Tensor};
use rustfft::{num_complex::Complex32, FftPlanner};
use sha2::{Digest, Sha256};
use std::{
    f32::consts::TAU,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Mutex, OnceLock,
    },
    thread,
};

static GPU_ENABLED: AtomicBool = AtomicBool::new(true);
static LAST_BACKEND: AtomicU8 = AtomicU8::new(0);
static ORT_INIT: OnceLock<Result<(), String>> = OnceLock::new();
static SESSION_CACHE: OnceLock<Mutex<Option<CachedSession>>> = OnceLock::new();

struct CachedSession {
    path: PathBuf,
    len: u64,
    use_gpu: bool,
    backend: &'static str,
    session: Session,
}

pub fn set_gpu_enabled(on: bool) {
    GPU_ENABLED.store(on, Ordering::Relaxed);
}

pub fn last_backend() -> &'static str {
    match LAST_BACKEND.load(Ordering::Relaxed) {
        1 => "DirectML GPU",
        2 => "CPU",
        _ => "",
    }
}

fn ensure_ort_init(dll: &Path) -> Result<(), String> {
    let key = dll.to_string_lossy().into_owned();
    ORT_INIT
        .get_or_init(|| ort::init_from(key).commit().map(|_| ()).map_err(ort_error))
        .clone()
}

fn build_session(path: &Path, use_gpu: bool) -> Result<(Session, &'static str), String> {
    #[cfg(windows)]
    if use_gpu {
        let ep = ort::execution_providers::DirectMLExecutionProvider::default()
            .build()
            .error_on_failure();
        if let Ok(builder) = Session::builder() {
            if let Ok(session) = builder
                .with_execution_providers([ep])
                .and_then(|b| b.with_memory_pattern(false))
                .and_then(|b| b.with_parallel_execution(false))
                .and_then(|b| b.with_intra_threads(1))
                .and_then(|b| b.commit_from_file(path))
            {
                return Ok((session, "DirectML GPU"));
            }
        }
    }
    let threads = thread::available_parallelism()
        .map_or(2, usize::from)
        .saturating_sub(1)
        .clamp(1, 12);
    let session = Session::builder()
        .map_err(ort_error)?
        .with_intra_threads(threads)
        .map_err(ort_error)?
        .commit_from_file(path)
        .map_err(ort_error)?;
    Ok((session, "CPU"))
}

const FFT: usize = 7680;
const HOP: usize = 1024;
const BINS: usize = 3072;
const STEPS: usize = 256;
const PLANE: usize = BINS * STEPS;
const SEGMENT: usize = HOP * (STEPS - 1);
const GUARD: usize = 8 * HOP;
const FADE: usize = 15 * HOP;
const STRIDE: usize = SEGMENT - 2 * GUARD - FADE;
const MODEL: &str = "UVR-MDX-NET-Voc_FT.onnx";
const MODEL_HASH: &str = "534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111";
const MODEL_EXPECTED_BYTES: u64 = 66_731_884;
const MODEL_URLS: [&str; 2] = [
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx",
    "https://github.com/lululu0515/Phonalyze/releases/download/v1.0.0/UVR-MDX-NET-Voc_FT.onnx",
];

#[cfg(windows)]
fn parse_windows_proxy(reg_output: &str) -> Option<String> {
    let mut enabled = false;
    let mut server: Option<String> = None;
    for line in reg_output.lines() {
        let trimmed = line.trim();
        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("ProxyEnable") {
            let val = parts[2];
            enabled = val == "0x1" || val == "1";
        } else if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("ProxyServer") {
            server = Some(parts[2..].join(" "));
        }
    }
    if !enabled {
        return None;
    }
    let raw = server?.trim().to_owned();
    if raw.is_empty() {
        return None;
    }
    let picked = if raw.contains('=') {
        raw.split(';')
            .filter_map(|pair| pair.split_once('='))
            .find(|(k, _)| k.trim().eq_ignore_ascii_case("https"))
            .or_else(|| {
                raw.split(';')
                    .filter_map(|pair| pair.split_once('='))
                    .find(|(k, _)| k.trim().eq_ignore_ascii_case("http"))
            })
            .map(|(_, v)| v.trim().to_owned())?
    } else {
        raw
    };
    if picked.is_empty() {
        return None;
    }
    if picked.contains("://") {
        Some(picked)
    } else {
        Some(format!("http://{picked}"))
    }
}

#[cfg(windows)]
pub fn detect_windows_proxy() -> Option<String> {
    use std::{env, os::windows::process::CommandExt, process::Command};
    if ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|k| env::var_os(k).is_some_and(|v| !v.is_empty()))
    {
        return None;
    }
    let output = Command::new("reg.exe")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(0x0800_0000)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_windows_proxy(&text)
}

#[cfg(windows)]
pub fn install(home: &Path) -> Result<(), String> {
    install_with_progress(home, |_, _, _| {})
}

#[cfg(windows)]
pub fn install_with_progress(
    home: &Path,
    mut on_progress: impl FnMut(u64, u64, u8),
) -> Result<(), String> {
    use std::{
        env,
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        time::Duration,
    };
    runtime_path(home)?;
    let dir = home.join("models");
    fs::create_dir_all(&dir).map_err(|_| "无法写入模型目录")?;
    let dest = dir.join(MODEL);
    if dest.exists() {
        on_progress(MODEL_EXPECTED_BYTES, MODEL_EXPECTED_BYTES, 2);
        return checked_model(home).map(|_| ());
    }
    let tmp = dir.join(format!("voc-{}.part", std::process::id()));
    let curl = PathBuf::from(env::var_os("SystemRoot").ok_or("Windows 系统目录不可用")?)
        .join("System32/curl.exe");
    let proxy = detect_windows_proxy();
    let result = (|| {
        let mut last_err = String::new();
        for url in MODEL_URLS {
            let _ = fs::remove_file(&tmp);
            on_progress(0, MODEL_EXPECTED_BYTES, 1);
            let mut cmd = Command::new(&curl);
            cmd.creation_flags(0x0800_0000)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .args([
                    "-q",
                    "--fail",
                    "--silent",
                    "--location",
                    "--proto",
                    "=https",
                    "--proto-redir",
                    "=https",
                    "--connect-timeout",
                    "15",
                    "--max-time",
                    "360",
                    "--max-filesize",
                    "70000000",
                ]);
            if let Some(ref p) = proxy {
                cmd.args(["--proxy", p]);
            }
            cmd.arg("-o").arg(&tmp).arg(url);
            let mut child = cmd
                .spawn()
                .map_err(|_| "未找到 Windows curl，请手动安装模型".to_string())?;
            let status = loop {
                let done = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
                on_progress(done, MODEL_EXPECTED_BYTES, 1);
                match child.try_wait() {
                    Ok(Some(s)) => break s,
                    Ok(None) => thread::sleep(Duration::from_millis(200)),
                    Err(_) => {
                        let _ = child.kill();
                        break child.wait().map_err(|_| "下载进程异常终止".to_string())?;
                    }
                }
            };
            if status.success() {
                let done = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(MODEL_EXPECTED_BYTES);
                on_progress(done.max(MODEL_EXPECTED_BYTES), done.max(MODEL_EXPECTED_BYTES), 2);
                let bytes = fs::read(&tmp).map_err(|_| "无法读取下载文件")?;
                if format!("{:x}", Sha256::digest(&bytes)) != MODEL_HASH {
                    last_err = "下载文件校验失败，请检查网络后重新下载模型".into();
                    continue;
                }
                return fs::rename(&tmp, &dest).map_err(|_| "无法保存模型文件".to_string());
            }
            last_err = if proxy.is_some() {
                "下载未完成（已尝试系统代理），请检查代理或 GitHub 连接".to_string()
            } else {
                "下载未完成，请检查 GitHub 连接或手动安装模型".to_string()
            };
        }
        Err(last_err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub fn available(home: &Path) -> bool {
    home.join("models").join(MODEL).is_file() && home.join("onnxruntime.dll").is_file()
}

fn runtime_path(home: &Path) -> Result<PathBuf, String> {
    let dll = home.join("onnxruntime.dll");
    if !dll.is_file() {
        return Err("程序目录缺少 onnxruntime.dll。请重新解压完整便携包或重新安装 Phonalyze。仍可使用快速分离。".into());
    }
    Ok(dll)
}

fn checked_model(home: &Path) -> Result<PathBuf, String> {
    let path = home.join("models").join(MODEL);
    let bytes = fs::read(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            "找不到人声模型。请重启后选择「AI 人声分离」下载模型，或使用快速分离。".to_owned()
        }
        _ => format!("无法读取 models\\{MODEL}，请检查文件权限。"),
    })?;
    if format!("{:x}", Sha256::digest(&bytes)) != MODEL_HASH {
        return Err(format!("模型校验失败。请手动移除程序目录中的 models\\{MODEL}，重启后选择「AI 人声分离」重新下载。"));
    }
    Ok(path)
}
fn ort_error(e: ort::Error) -> String {
    format!("ONNX Runtime 错误：{e}")
}

fn run_separation(
    session: &mut Session,
    left: &[f32],
    right: &[f32],
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<f32>, String> {
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(FFT);
    let inv = planner.plan_fft_inverse(FFT);
    let mut scratch = vec![
        Complex32::default();
        fft.get_inplace_scratch_len()
            .max(inv.get_inplace_scratch_len())
    ];
    let mut frame = vec![Complex32::default(); FFT];
    let win: Vec<f32> = (0..FFT)
        .map(|i| 0.5 - 0.5 * (TAU * i as f32 / FFT as f32).cos())
        .collect();
    let mut norm = vec![0.0; SEGMENT + FFT];
    for t in 0..STEPS {
        for (j, w) in win.iter().enumerate() {
            norm[t * HOP + j] += w * w;
        }
    }
    let mut voice = vec![0.0; left.len()];
    let mut output = vec![0.0; SEGMENT + FFT];
    for base in (0..left.len()).step_by(STRIDE) {
        if !progress(base as f32 / left.len() as f32) {
            return Err("已取消".into());
        }
        let mut input = vec![0.0f32; 4 * PLANE];
        for (channel, signal) in [left, right].into_iter().enumerate() {
            for t in 0..STEPS {
                let idx = base as isize + (t * HOP) as isize - (GUARD + FFT / 2) as isize;
                for (j, z) in frame.iter_mut().enumerate() {
                    let v = signal
                        .get((idx + j as isize) as usize)
                        .copied()
                        .unwrap_or(0.0);
                    *z = Complex32::new(v * win[j], 0.0);
                }
                fft.process_with_scratch(&mut frame, &mut scratch);
                for (bin, z) in frame.iter().enumerate().take(BINS).skip(3) {
                    let k = 2 * channel * PLANE + bin * STEPS + t;
                    input[k] = z.re;
                    input[k + PLANE] = z.im;
                }
            }
        }
        let tensor = Tensor::from_array(([1, 4, BINS, STEPS], input)).map_err(ort_error)?;
        let outputs = session.run(ort::inputs![tensor]).map_err(ort_error)?;
        let (_, pred) = outputs[0].try_extract_tensor::<f32>().map_err(ort_error)?;
        if pred.len() != 4 * PLANE {
            return Err("模型输出与预期尺寸不符".into());
        }
        output.fill(0.0);
        for t in 0..STEPS {
            frame.fill(Complex32::default());
            for bin in 1..BINS {
                let k = bin * STEPS + t;
                let z = Complex32::new(
                    pred[k] + pred[k + 2 * PLANE],
                    pred[k + PLANE] + pred[k + 3 * PLANE],
                ) * 0.5;
                frame[bin] = z;
                frame[FFT - bin] = z.conj();
            }
            inv.process_with_scratch(&mut frame, &mut scratch);
            for (j, z) in frame.iter().enumerate() {
                output[t * HOP + j] += z.re * win[j];
            }
        }
        let len = (left.len() - base).min(STRIDE + FADE);
        for i in 0..len {
            let pos = i + GUARD + FFT / 2;
            let value = output[pos] * (1.021 / FFT as f32) / norm[pos];
            let mix = if base == 0 {
                1.0
            } else {
                (i as f32 / FADE as f32).min(1.0)
            };
            voice[base + i] += mix * (value - voice[base + i]);
        }
    }
    if !progress(1.0) {
        return Err("已取消".into());
    }
    if voice.iter().any(|v| !v.is_finite()) {
        return Err("人声模型返回异常数值".into());
    }
    Ok(voice)
}

/// Fixed guard bands avoid using the most context-starved network predictions.
/// Within each overlapping zone, complementary linear weights sum to one.
/// Uses DirectML GPU acceleration on Windows when available and falls back to CPU.
pub fn separate(
    home: &Path,
    left: &[f32],
    right: &[f32],
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<f32>, String> {
    let dll = runtime_path(home)?;
    let path = home.join("models").join(MODEL);
    let len = fs::metadata(&path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => {
                "找不到人声模型。请重启后选择「AI 人声分离」下载模型，或使用快速分离。".to_owned()
            }
            _ => format!("无法读取 models\\{MODEL}，请检查文件权限。"),
        })?
        .len();
    ensure_ort_init(&dll)?;
    let want_gpu = GPU_ENABLED.load(Ordering::Relaxed);
    let cache = SESSION_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    let reuse = guard
        .as_ref()
        .is_some_and(|c| c.path == path && c.len == len && c.use_gpu == want_gpu);
    if !reuse {
        let verified = checked_model(home)?;
        let (session, backend) = build_session(&verified, want_gpu)?;
        *guard = Some(CachedSession {
            path: verified,
            len,
            use_gpu: want_gpu,
            backend,
            session,
        });
    }
    let cached = guard.as_mut().unwrap();
    let active_backend = cached.backend;
    let first = run_separation(&mut cached.session, left, right, progress);
    match first {
        Ok(voice) => {
            LAST_BACKEND.store(if active_backend == "DirectML GPU" { 1 } else { 2 }, Ordering::Relaxed);
            Ok(voice)
        }
        Err(err) if active_backend == "DirectML GPU" && err != "已取消" => {
            // DirectML execution failed at runtime; rebuild on CPU and retry cleanly.
            let verified = guard.take().map(|c| c.path).unwrap_or(path);
            let (session, _) = build_session(&verified, false)?;
            *guard = Some(CachedSession {
                path: verified,
                len,
                use_gpu: false,
                backend: "CPU",
                session,
            });
            let cached = guard.as_mut().unwrap();
            let voice = run_separation(&mut cached.session, left, right, progress)?;
            LAST_BACKEND.store(2, Ordering::Relaxed);
            Ok(voice)
        }
        Err(err) => Err(err),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_system_proxy() {
        let simple = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\n    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7897\n";
        assert_eq!(parse_windows_proxy(simple).as_deref(), Some("http://127.0.0.1:7897"));

        let disabled = "    ProxyEnable    REG_DWORD    0x0\n    ProxyServer    REG_SZ    127.0.0.1:7897\n";
        assert_eq!(parse_windows_proxy(disabled), None);

        let split = "    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443\n";
        assert_eq!(parse_windows_proxy(split).as_deref(), Some("http://127.0.0.1:8443"));
    }

    #[test]
    #[ignore = "requires local UVR-MDX-NET-Voc_FT.onnx and DirectML onnxruntime.dll"]
    fn bench_mdx_gpu_vs_cpu() {
        let home = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/release");
        if !available(&home) {
            panic!("model or dll missing at {}", home.display());
        }
        // 30 seconds of stereo 44.1 kHz test audio (same ~6-8 chunk cost shape).
        let n = 44100 * 30;
        let left: Vec<f32> = (0..n).map(|i| (i as f32 * 440.0 * TAU / 44100.0).sin() * 0.2).collect();
        let right = left.clone();

        set_gpu_enabled(true);
        let t0 = std::time::Instant::now();
        let out_gpu = separate(&home, &left, &right, &mut |_| true).expect("gpu first run");
        let gpu_cold = t0.elapsed();
        let backend_gpu = last_backend();
        let t1 = std::time::Instant::now();
        let _ = separate(&home, &left, &right, &mut |_| true).expect("gpu cached run");
        let gpu_warm = t1.elapsed();

        set_gpu_enabled(false);
        let t2 = std::time::Instant::now();
        let out_cpu = separate(&home, &left, &right, &mut |_| true).expect("cpu run");
        let cpu_time = t2.elapsed();
        let backend_cpu = last_backend();

        assert_eq!(out_gpu.len(), n);
        assert_eq!(out_cpu.len(), n);
        assert!(out_gpu.iter().all(|v| v.is_finite()));
        println!(
            "BENCH_30S: gpu_backend={backend_gpu} cold={:.2}s warm={:.2}s | cpu_backend={backend_cpu} time={:.2}s",
            gpu_cold.as_secs_f64(),
            gpu_warm.as_secs_f64(),
            cpu_time.as_secs_f64()
        );
    }
}
