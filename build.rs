fn main() {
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
