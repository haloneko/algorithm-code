use std::{collections::BTreeSet, time::Instant};

use super::{
    is_draft_file, mi, variables::MAX_CHILDREN, ActiveDebug, DebugError, DebugVariable, Debugger,
    Result,
};

const MAX_SYMBOL_LINE_BYTES: usize = 4096;
const MAX_GLOBALS: usize = 65_536;

#[derive(Default)]
pub(super) struct DraftGlobals {
    symbols: Vec<GlobalSymbol>,
    overflow: bool,
}

#[derive(Clone)]
struct GlobalSymbol {
    name: String,
    kind: String,
}

impl Debugger {
    pub(super) fn global_variables(
        &mut self,
        frame: u32,
        offset: usize,
        deadline: Instant,
        active: &ActiveDebug,
    ) -> Result<(Vec<DebugVariable>, bool)> {
        if self.globals.is_none() {
            let mut scan = GlobalScan::default();
            // The console command also works on GDB versions predating
            // -symbol-info-variables. Its output is consumed incrementally.
            let result = self.exchange_with_console(
                r#"-interpreter-exec console "info variables""#,
                deadline,
                active,
                |chunk| scan.push(chunk),
            )?;
            if result.class != "done" {
                return Err(DebugError::invalid("Global symbols are unavailable."));
            }
            self.globals = Some(scan.globals);
        }
        let globals = self.globals.as_ref().unwrap();
        if offset >= globals.symbols.len() && globals.overflow {
            return Err(DebugError::invalid("Too many global variables to inspect."));
        }
        let end = (offset + MAX_CHILDREN).min(globals.symbols.len());
        let more = end < globals.symbols.len() || globals.overflow;
        let symbols = globals.symbols[offset..end].to_vec();
        let mut variables = Vec::with_capacity(symbols.len());
        for symbol in symbols {
            // The leading :: resolves the global even if a local has the same name.
            let expression = format!("::{}", symbol.name);
            let result = self.exchange(
                &format!("-data-evaluate-expression {}", mi::argument(&expression)),
                deadline,
                active,
            )?;
            variables.push(self.expression_variable(
                frame,
                &symbol.name,
                &expression,
                &symbol.kind,
                result.values.string("value").unwrap_or("…"),
            )?);
        }
        Ok((variables, more))
    }
}

#[derive(Default)]
struct GlobalScan {
    pending: String,
    in_draft: bool,
    seen: BTreeSet<String>,
    globals: DraftGlobals,
}

impl GlobalScan {
    fn push(&mut self, mut text: &str) {
        // One console line may span several separate MI stream records.
        while let Some((line, rest)) = text.split_once('\n') {
            if self.pending.len() + line.len() <= MAX_SYMBOL_LINE_BYTES {
                self.pending.push_str(line);
                let line = std::mem::take(&mut self.pending);
                self.observe(line.trim());
            } else {
                self.pending.clear();
            }
            text = rest;
        }
        if self.pending.len() + text.len() <= MAX_SYMBOL_LINE_BYTES {
            self.pending.push_str(text);
        } else {
            self.pending.clear();
        }
    }

    fn observe(&mut self, line: &str) {
        if let Some(header) = line.strip_suffix(':') {
            self.in_draft = header.strip_prefix("File ").is_some_and(is_draft_file);
            return;
        }
        if !self.in_draft {
            return;
        }
        let Some(symbol) = declaration(line) else {
            return;
        };
        if self.globals.overflow || !self.seen.insert(symbol.name.clone()) {
            return;
        }
        if self.globals.symbols.len() < MAX_GLOBALS {
            self.globals.symbols.push(symbol);
        } else {
            self.globals.overflow = true;
        }
    }
}

fn declaration(line: &str) -> Option<GlobalSymbol> {
    let line = line.strip_suffix(';')?.trim();
    let line = match line.split_once(':') {
        Some((digits, rest))
            if !digits.is_empty() && digits.bytes().all(|digit| digit.is_ascii_digit()) =>
        {
            rest.trim()
        }
        _ => line,
    };
    let (base, dimensions) = match line.split_once('[') {
        Some((base, dimensions)) if line.ends_with(']') => {
            (base.trim_end(), format!(" [{dimensions}"))
        }
        _ => (line, String::new()),
    };
    let split = base
        .char_indices()
        .rev()
        .find(|(_, character)| !character.is_alphanumeric() && !matches!(character, '_' | ':'))
        .map(|(index, character)| index + character.len_utf8())?;
    let name = &base[split..];
    if !name.split("::").all(identifier) {
        return None;
    }
    let kind = base[..split].trim().trim_start_matches("static ");
    Some(GlobalSymbol {
        name: name.into(),
        kind: format!("{kind}{dimensions}"),
    })
}

fn identifier(name: &str) -> bool {
    let mut characters = name.chars();
    characters
        .next()
        .is_some_and(|first| first == '_' || first.is_alphabetic())
        && characters.all(|character| character == '_' || character.is_alphanumeric())
}
