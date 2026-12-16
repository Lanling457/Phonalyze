fn main() {
    println!("cargo:rustc-check-cfg=cfg(local_demo)");
    println!("cargo:rerun-if-env-changed=PHONALYZE_DEMO_DIR");
    if let Some(path) = std::env::var_os("PHONALYZE_DEMO_DIR") {
        let dir = std::path::PathBuf::from(path);
        assert!(
            dir.is_absolute(),
            "Use an absolute path for the demo directory"
        );
        for file in ["song.mp3", "analysis.bin"] {
            println!("cargo:rerun-if-changed={}", dir.join(file).display());
        }
        println!("cargo:rustc-cfg=local_demo");
    }
    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=assets/Phonalyze.ico");
        winresource::WindowsResource::new()
            .set("FileDescription", "Phonalyze")
            .set("ProductName", "Phonalyze")
            .set("OriginalFilename", "Phonalyze.exe")
            .set("LegalCopyright", "Phonalyze contributors")
            .set_icon("assets/Phonalyze.ico")
            .compile()
            .expect("Windows resource compiler");
    }
}
