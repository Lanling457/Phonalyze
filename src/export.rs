//! Stream desktop exports to temporary files and publish without replacing existing files.
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::PathBuf,
};

pub struct ExportFile {
    pub id: u64,
    roots: std::vec::IntoIter<PathBuf>,
    temp: PathBuf,
    file: Option<File>,
    stem: String,
    ext: String,
    pub reserve: usize,
    pub written: usize,
    sequence: usize,
}

impl Drop for ExportFile {
    fn drop(&mut self) {
        if self.file.take().is_some() {
            let _ = fs::remove_file(&self.temp);
        }
    }
}

impl ExportFile {
    pub fn begin(
        id: u64,
        roots: Vec<PathBuf>,
        stem: &str,
        ext: &str,
        reserve: usize,
    ) -> Result<Self, String> {
        let stem: String = stem
            .chars()
            .filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c))
            .take(90)
            .collect();
        let mut job = Self {
            id,
            roots: roots.into_iter(),
            temp: PathBuf::new(),
            file: None,
            stem: stem.trim_matches([' ', '.']).to_owned(),
            ext: ext.to_owned(),
            reserve,
            written: 0,
            sequence: 0,
        };
        job.open_next(None)?;
        Ok(job)
    }

    // Copy only acknowledged packets. A failed write can leave part of the next
    // packet on disk, and MP4 writes its reserved header again at finish.
    fn open_next(&mut self, cause: Option<io::Error>) -> Result<(), String> {
        let mut errors = Vec::new();
        if let Some(err) = cause {
            errors.push(format!(
                "{}（{}）",
                self.temp.parent().unwrap().display(),
                err
            ));
        }
        for root in self.roots.by_ref().filter(|p| p.is_absolute()) {
            let temp = root.join(format!(
                ".phonalyze-{}-{}-{}.part",
                std::process::id(),
                self.id,
                self.ext
            ));
            let mut file = match fs::create_dir_all(&root).and_then(|_| File::create_new(&temp)) {
                Ok(file) => file,
                Err(e) => {
                    errors.push(format!("{}（{}）", root.display(), e));
                    continue;
                }
            };
            let prepare = (|| -> io::Result<()> {
                let start = SeekFrom::Start(self.reserve as u64);
                file.seek(start)?;
                if let Some(src) = &mut self.file {
                    src.seek(start)?;
                    let len = self.written as u64;
                    if io::copy(&mut src.take(len), &mut file)? != len {
                        return Err(io::Error::new(
                            io::ErrorKind::UnexpectedEof,
                            "临时文件不完整",
                        ));
                    }
                }
                Ok(())
            })();
            if let Err(e) = prepare {
                drop(file);
                let _ = fs::remove_file(&temp);
                errors.push(format!("{}（{}）", root.display(), e));
                continue;
            }
            if self.file.replace(file).is_some() {
                let _ = fs::remove_file(&self.temp);
            }
            self.temp = temp;
            return Ok(());
        }
        Err(format!("没有可写的导出目录。{}", errors.join("、")))
    }

    pub fn append(&mut self, sequence: usize, data: &[u8]) -> Result<(), String> {
        let limit = if self.ext == "mp4" {
            u32::MAX as usize
        } else {
            2 * 1024 * 1024 * 1024
        };
        if sequence != self.sequence
            || data.is_empty()
            || data.len() > crate::MAX_CHUNK
            || self.reserve + self.written + data.len() > limit
        {
            return Err("导出数据包不完整或超出大小限制".into());
        }
        while let Err(e) = self.file.as_mut().unwrap().write_all(data) {
            self.open_next(Some(e))?;
        }
        self.written += data.len();
        self.sequence += 1;
        Ok(())
    }

    pub fn finish(mut self, sequence: usize, header: &[u8]) -> Result<PathBuf, String> {
        if sequence != self.sequence || self.written == 0 || header.len() != self.reserve {
            return Err("导出数据不完整".into());
        }
        loop {
            match self.publish(header) {
                Ok(path) => return Ok(path),
                Err(e) => self.open_next(Some(e))?,
            }
        }
    }

    fn publish(&mut self, header: &[u8]) -> io::Result<PathBuf> {
        let file = self.file.as_mut().unwrap();
        if !header.is_empty() {
            file.rewind()?;
            file.write_all(header)?;
        }
        file.sync_all()?;
        for i in 0..10000 {
            let suffix = if i == 0 {
                String::new()
            } else {
                format!(" ({i})")
            };
            let path = self
                .temp
                .with_file_name(format!("Phonalyze - {}{suffix}.{}", self.stem, self.ext));
            // Hard linking is atomic. Use exclusive creation on file systems without hard links.
            match fs::hard_link(&self.temp, &path) {
                Ok(()) => (),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(_) => {
                    let mut dst = match File::create_new(&path) {
                        Ok(f) => f,
                        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                        Err(e) => return Err(e),
                    };
                    let copied = File::open(&self.temp)
                        .and_then(|mut src| io::copy(&mut src, &mut dst))
                        .and_then(|_| dst.sync_all());
                    if let Err(e) = copied {
                        drop(dst);
                        let _ = fs::remove_file(&path);
                        return Err(e);
                    }
                }
            }
            return Ok(path);
        }
        Err(io::Error::other("同名文件过多"))
    }
}

pub fn request(
    jobs: &mut HashMap<u64, ExportFile>,
    id: u64,
    command: &str,
    n: usize,
    data: &[u8],
    roots: Vec<PathBuf>,
) -> Result<String, String> {
    if id == 0 {
        return Err("无效的导出任务".into());
    }
    match command {
        "begin" => {
            if jobs.contains_key(&id) || data.len() > 1024 {
                return Err("导出任务重复或文件名过长".into());
            }
            let name = std::str::from_utf8(data).map_err(|_| "文件名无效")?;
            let (stem, ext) = name.rsplit_once('.').ok_or("缺少文件格式")?;
            if !matches!(ext, "csv" | "wav" | "zip" | "png" | "mid" | "lrc") {
                return Err("无效的导出格式".into());
            }
            jobs.insert(id, ExportFile::begin(id, roots, stem, ext, 0)?);
        }
        "append" => {
            let mut job = jobs.remove(&id).ok_or("导出任务已结束")?;
            job.append(n, data)?;
            jobs.insert(id, job);
        }
        "finish" => {
            let job = jobs.remove(&id).ok_or("导出任务已结束")?;
            return Ok(job.finish(n, &[])?.to_string_lossy().into_owned());
        }
        "cancel" => {
            jobs.remove(&id);
        }
        _ => return Err("无效的导出操作".into()),
    }
    Ok(String::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_skips_partial_packet_and_preserves_video_header() {
        let dir = std::env::temp_dir().join(format!("phonalyze-retry-{}", std::process::id()));
        let roots = vec![dir.join("first"), dir.join("second"), dir.join("last")];
        let mut job = ExportFile::begin(1, roots.clone(), "clip", "mp4", 4).unwrap();
        job.append(0, b"abc").unwrap();
        // Simulate a short write followed by an I/O error on the same packet.
        job.file.as_mut().unwrap().write_all(b"d").unwrap();
        job.file = Some(File::open(&job.temp).unwrap());
        job.append(1, b"def").unwrap();
        assert_eq!(job.temp.parent().unwrap(), roots[1]);
        // The second directory fails while writing the header.
        job.file = Some(File::open(&job.temp).unwrap());
        let path = job.finish(2, b"head").unwrap();
        assert_eq!(path.parent().unwrap(), roots[2]);
        assert_eq!(fs::read(&path).unwrap(), b"headabcdef");
        fs::remove_file(path).unwrap();
        for root in roots {
            fs::remove_dir(root).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }

    #[cfg(unix)] // Unix can unlink a file while the export still holds it open.
    #[test]
    fn retry_when_original_directory_disappears_before_publish() {
        let dir = std::env::temp_dir().join(format!("phonalyze-moved-{}", std::process::id()));
        let primary = dir.join("primary");
        let backup = dir.join("backup");
        let mut job =
            ExportFile::begin(2, vec![primary.clone(), backup.clone()], "song", "wav", 0).unwrap();
        job.append(0, b"audio").unwrap();
        fs::remove_file(&job.temp).unwrap();
        fs::remove_dir(primary).unwrap();
        let path = job.finish(1, &[]).unwrap();
        assert_eq!(path.parent().unwrap(), backup);
        assert_eq!(fs::read(&path).unwrap(), b"audio");
        fs::remove_file(path).unwrap();
        fs::remove_dir(backup).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn overlapping_exports_keep_their_own_chunks() {
        let root = std::env::temp_dir().join(format!("phonalyze-exports-{}", std::process::id()));
        let mut jobs = HashMap::new();
        let mut send = |id, cmd, n, data: &[u8]| {
            request(&mut jobs, id, cmd, n, data, vec![root.clone()]).unwrap()
        };
        send(1, "begin", 0, b"track.wav");
        send(1, "append", 0, b"voice");
        send(2, "begin", 0, b"track.wav");
        send(2, "append", 0, b"backing");
        send(1, "append", 1, b" track");
        let second = send(2, "finish", 1, &[]);
        let first = send(1, "finish", 2, &[]);
        assert_eq!(fs::read(&first).unwrap(), b"voice track");
        assert_eq!(fs::read(&second).unwrap(), b"backing");
        fs::remove_file(first).unwrap();
        fs::remove_file(second).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
