use std::{fs, path::Path, time::Instant};

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use crate::editor::toolchain::find_python;

use super::{
    ActiveDebug, DebugAction, DebugError, DebugFrameVariables, DebugLocation, DebugPhase,
    DebugVariable, Result, Transport, DEBUG_TIMEOUT,
};

pub(super) struct Debugger(Transport);

impl Debugger {
    pub(super) fn start(
        root: &Path,
        cwd: &Path,
        breakpoints: &[u32],
        active: &ActiveDebug,
    ) -> Result<(Self, DebugLocation)> {
        let python = find_python().ok_or_else(|| {
            DebugError::new("tool_unavailable", "Install Python 3 and add it to PATH.")
        })?;
        fs::write(root.join("debugger.py"), include_str!("python_driver.py"))?;
        let mut command = crate::editor::python_command(&python, root);
        command.arg("debugger.py");
        let mut debugger = Self(Transport::spawn(command, Some(root))?);
        let location = debugger.request(
            json!({ "breakpoints": breakpoints, "interactive": active.interactive(), "cwd": cwd }),
            active,
            DebugPhase::ProgramStop,
        )?;
        Ok((debugger, location))
    }

    pub(super) fn step(
        &mut self,
        action: DebugAction,
        breakpoints: &[u32],
        active: &ActiveDebug,
    ) -> Result<DebugLocation> {
        self.request(
            json!({ "action": action, "breakpoints": breakpoints }),
            active,
            DebugPhase::ProgramStop,
        )
    }

    pub(super) fn watch(
        &mut self,
        frame: u32,
        expressions: &[String],
        active: &ActiveDebug,
    ) -> Result<Vec<Option<String>>> {
        self.request(
            json!({ "frame": frame, "watch": expressions }),
            active,
            DebugPhase::Inspection,
        )
    }

    pub(super) fn inspect(
        &mut self,
        frame: u32,
        active: &ActiveDebug,
    ) -> Result<DebugFrameVariables> {
        self.request(json!({ "frame": frame }), active, DebugPhase::Inspection)
    }

    pub(super) fn children(
        &mut self,
        reference: u32,
        active: &ActiveDebug,
    ) -> Result<Vec<DebugVariable>> {
        self.request(
            json!({ "reference": reference }),
            active,
            DebugPhase::Inspection,
        )
    }

    fn request<T: DeserializeOwned>(
        &mut self,
        message: Value,
        active: &ActiveDebug,
        phase: DebugPhase,
    ) -> Result<T> {
        self.0.send(&message.to_string(), active)?;
        let mut deadline = Instant::now() + DEBUG_TIMEOUT;
        let json = loop {
            let response = self.0.receive(deadline, active, phase)?;
            let reply: Value = serde_json::from_str(&response)
                .map_err(|error| DebugError::failed(error.to_string()))?;
            if reply.get("input") != Some(&Value::Bool(true)) {
                break reply;
            }
            let root =
                self.0.directory.as_deref().ok_or_else(|| {
                    DebugError::failed("The Python debug directory is unavailable.")
                })?;
            let started = Instant::now();
            let input = active.request_input(root)?;
            deadline += started.elapsed();
            self.0
                .send(&json!({ "input": input }).to_string(), active)?;
        };
        if let Some(message) = json.get("compileError").and_then(Value::as_str) {
            return Err(DebugError::new("compile_failed", message));
        }
        if let Some(message) = json.get("invalidReference").and_then(Value::as_str) {
            return Err(DebugError::invalid(message));
        }
        serde_json::from_value(json).map_err(|error| DebugError::failed(error.to_string()))
    }
}
