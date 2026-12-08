pub(crate) mod process;
pub(crate) mod toolchain;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum EditorLanguage {
    Cpp,
    Python,
}
