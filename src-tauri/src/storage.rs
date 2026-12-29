use std::{fs, io, path::PathBuf, sync::Mutex};

use serde::{de::DeserializeOwned, Serialize};
use tauri::{App, Manager};

pub struct Storage {
    directory: PathBuf,
    writes: Mutex<()>,
}

impl Storage {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            writes: Mutex::new(()),
        }
    }

    pub fn read<T: DeserializeOwned>(&self, file: &str) -> io::Result<Option<T>> {
        match fs::read(self.directory.join(file)) {
            Ok(contents) => serde_json::from_slice(&contents)
                .map(Some)
                .map_err(io::Error::other),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn with_write_lock<T>(&self, write: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
        let _guard = self
            .writes
            .lock()
            .map_err(|_| io::Error::other("Storage lock is poisoned"))?;
        write()
    }

    pub fn write(&self, file: &str, value: &impl Serialize) -> io::Result<()> {
        let path = self.directory.join(file);
        let parent = path.parent().ok_or_else(|| io::Error::other("Invalid storage path"))?;
        fs::create_dir_all(parent)?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(temporary.as_file_mut(), value).map_err(io::Error::other)?;
        temporary.as_file().sync_all()?;
        temporary.persist(path)?;
        Ok(())
    }

    pub fn remove(&self, file: &str) -> io::Result<()> {
        match fs::remove_file(self.directory.join(file)) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
}

pub fn setup(app: &App) -> tauri::Result<()> {
    app.manage(Storage::new(app.path().app_data_dir()?));
    Ok(())
}
